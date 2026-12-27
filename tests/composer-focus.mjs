// node --test tests/composer-focus.mjs — focus and Korean input of the composer, and the theme colors, in the real WebUI.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from './lib/puppeteer.mjs';

let temp, vite, browser, base;
const composer = '[data-testid="composer-input"]';
const settled = { timeout: 5000 };
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'pomp-composer-focus-'));
  const web = resolve('src/Pomp.WebUI');
  const { createServer } = await import(pathToFileURL(join(web, 'node_modules/vite/dist/node/index.js')));
  vite = await createServer({ root: web, cacheDir: join(temp, 'vite'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  base = `http://127.0.0.1:${vite.httpServer.address().port}/`;
  browser = await puppeteer.launch({ executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, userDataDir: join(temp, 'edge') });
});

after(async () => {
  try { await browser?.close(); } finally { await vite?.close(); if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3 }); }
});

async function open(t, { locale = 'en', theme = 'dark' } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.setViewport({ width: 270, height: 550 });
  await page.goto(`${base}?scenario=chat&locale=${locale}&theme=${theme}&autosend=0`);
  // The first visit also transforms the WebUI in an empty Vite cache. Keep the shorter timeout for user actions.
  await page.waitForFunction(selector => document.activeElement?.matches(selector), {}, composer);
  await page.keyboard.sendCharacter('Existing chat draft');
  const emit = (type, payload) => page.evaluate(message => window.pompMockHost.emit(message), { type, payload });
  return { page, emit };
}

// Dispatch both keys in the browser, without a Puppeteer round trip that could outlast the 100 ms guard.
async function koreanCommit(page, insert = '') {
  return page.$eval(composer, async (el, insert) => {
    const compose = (type, data) => el.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
    const keydown = () => el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true,
    }));
    compose('compositionstart', '');
    compose('compositionupdate', '한');
    el.setRangeText('한', 0, el.value.length, 'end');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '한', isComposing: true }));
    await Promise.resolve();
    // The composer's React commit can itself take longer than the grace period on a slow runner.
    // Deliver the trailing key synchronously, before yielding to that render.
    compose('compositionend', '한');
    if (insert) {
      el.setRangeText(insert, el.selectionEnd, el.selectionEnd, 'end');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: insert }));
      await Promise.resolve();
    }
    const prevented = !keydown();
    const first = {
      prevented, value: el.value,
      sent: window.pompMockHost.sent.filter(m => m.type === 'chat/send').length,
    };
    if (!insert) {
      await Promise.resolve();
      keydown();
    }
    return first;
  }, insert);
}

test('Windows Korean commit Enter does not send the composer draft until the next Enter', async t => {
  const ui = await open(t, { locale: 'ko' });
  assert.deepEqual(await koreanCommit(ui.page), { prevented: true, value: '한', sent: 0 });
  assert.deepEqual(await ui.page.evaluate(() => window.pompMockHost.sent.filter(m => m.type === 'chat/send').map(m => m.payload.text)), ['한']);
});

test('a space or punctuation inserted after Korean composition makes Enter actionable immediately', async t => {
  const ui = await open(t, { locale: 'ko' });
  await koreanCommit(ui.page, '!');
  assert.deepEqual(await ui.page.evaluate(() => window.pompMockHost.sent.filter(m => m.type === 'chat/send').map(m => m.payload.text)), ['한!']);
});

test('host/focus returns to the visible composer', async t => {
  const ui = await open(t);
  const { page } = ui;
  await page.$eval(composer, el => el.blur());
  assert.equal(await page.$eval(composer, el => el === document.activeElement), false);
  await ui.emit('host/focus', {});
  await page.waitForFunction(selector => document.activeElement?.matches(selector), settled, composer);
  // A visible webview may not accept focus until the next animation frame.
  await page.$eval(composer, el => {
    el.blur();
    el.inert = true;
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'host/focus', payload: {} } }));
    el.inert = false;
  });
  await page.waitForFunction(selector => document.activeElement?.matches(selector), settled, composer);
});

test('host/focus delivered before the webview window receives focus completes when the window gains focus', async t => {
  const ui = await open(t);
  const { page } = ui;
  await page.$eval(composer, el => {
    el.blur();
    el.inert = true;
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'host/focus', payload: {} } }));
  });
  // Animation-frame retries run while the element still refuses focus; the window focus arrives later.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  assert.equal(await page.$eval(composer, el => el === document.activeElement), false);
  await page.$eval(composer, el => { el.inert = false; });
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));
  await page.waitForFunction(selector => document.activeElement?.matches(selector), settled, composer);
});

test('host/focus restores the composer after the webview window loses its focused element and regains focus', async t => {
  const ui = await open(t);
  const { page } = ui;
  await page.$eval(composer, el => {
    el.blur();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'host/focus', payload: {} } }));
    // VS Code can move focus out to the workbench and back, leaving the webview on document.body.
    el.blur();
    window.dispatchEvent(new FocusEvent('focus'));
  });
  await page.waitForFunction(selector => document.activeElement?.matches(selector), settled, composer);
});

test('a user-selected control cancels pending host focus even if the window later regains focus', async t => {
  const ui = await open(t);
  const result = await ui.page.$eval(composer, async el => {
    el.inert = true;
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'host/focus', payload: {} } }));
    const button = document.querySelector('.composer button:enabled');
    button.focus();
    const moved = button === document.activeElement;
    el.inert = false;
    button.blur();
    window.dispatchEvent(new FocusEvent('focus'));
    await new Promise(done => setTimeout(done, 120));
    return { moved, stolen: document.activeElement === el };
  });
  assert.deepEqual(result, { moved: true, stolen: false });
});

test('host/restoreFocus returns to the field that had the focus, which the page reports to the extension', async t => {
  const { page, emit } = await open(t);
  const reports = () => page.evaluate(() => window.pompMockHost.sent.filter(m => m.type === 'ui/focusState').map(m => m.payload));
  await page.keyboard.press('F5');
  assert.deepEqual((await reports()).at(-1), { launch: true });
  await page.click('[data-testid="attach"]'); // A control, not the composer.
  await page.evaluate(() => document.activeElement.blur());
  await emit('host/restoreFocus', {});
  await page.waitForFunction(() => document.activeElement?.matches('[data-testid="attach"]'), settled);
  const other = await browser.newPage(); await other.bringToFront();
  await page.waitForFunction(() => !document.hasFocus(), { polling: 20, timeout: 3000 });
  assert.equal((await reports()).at(-1).focused, false);
  await page.bringToFront(); await page.waitForFunction(() => document.hasFocus());
  await other.close();
  assert.deepEqual((await reports()).at(-1), { focused: true, clicked: false });
  await emit('host/ping', {});
  assert.ok(await page.evaluate(() => window.pompMockHost.sent.some(m => m.type === 'ui/pong')));
});

test('a text field gets the editing menu and pastes plain text; elsewhere there is no menu', async t => {
  const { page, emit } = await open(t);
  await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('KeyV');
  await page.keyboard.up('Shift'); await page.keyboard.up('Control');
  assert.equal(await page.evaluate(() => window.pompMockHost.sent.filter(m => m.type === 'ui/pastePlain').length), 1);
  await emit('host/insertText', { text: ' <b>plain</b>\nsecond' });
  await page.waitForFunction(selector => document.querySelector(selector).value === 'Existing chat draft <b>plain</b>\nsecond', settled, composer);
  // As VS Code's listener on the window sees it.
  const menu = selector => page.evaluate(selector => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.querySelector(selector).dispatchEvent(event);
    return !event.defaultPrevented && JSON.parse(document.body.dataset.vscodeContext);
  }, selector);
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.equal(await menu('#root'), false);
  assert.deepEqual(await menu(composer), { pompTextField: true, preventDefaultContextMenuItems: false });
});

test('surfaces and accents derive from the sidebar as in Visual Studio, and follow a theme change', async t => {
  const { page } = await open(t);
  const theme = (tokens, kind) => page.evaluate((tokens, kind) => {
    document.body.className = `vscode-${kind}`;
    for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(`--vscode-${name}`, value);
    return new Promise(done => requestAnimationFrame(() => {
      const probe = document.body.appendChild(document.createElement('span')), canvas = document.createElement('canvas').getContext('2d');
      const read = name => {
        probe.style.color = `var(--pomp-${name})`; canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = getComputedStyle(probe).color; canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      done(Object.fromEntries(['bg', 'panel-bg', 'muted-fg', 'button-bg', 'accent', 'error'].map(name => [name, read(name)])));
      probe.remove();
    }));
  }, tokens, kind);
  const near = (actual, expected, name) => assert.ok(actual.every((part, i) => Math.abs(part - expected[i]) <= 1), `${name}: ${actual} instead of ${expected}`);
  const dark = await theme({ 'sideBar-background': '#181818', 'sideBar-foreground': '#cccccc', 'editor-background': '#000000', focusBorder: '#0078d4' }, 'dark');
  near(dark['panel-bg'], [33, 33, 33], 'a card is lighter than the dark sidebar whatever the editor background is');
  near(dark['muted-fg'], [132, 132, 132], 'muted text');
  near(dark['button-bg'], [0, 120, 212], 'primary button');
  near(dark.error, [244, 135, 113], 'error');
  const scrollbar = await page.evaluate(() => {
    document.documentElement.style.setProperty('--vscode-scrollbarSlider-background', '#79797966');
    const probe = document.body.appendChild(document.createElement('span')); probe.style.color = 'var(--pomp-scrollbar)';
    const color = getComputedStyle(probe).color; probe.remove(); return color;
  });
  assert.match(scrollbar, /0\.7\)$/, 'the scrollbar has the original opacity whatever the theme sets');
  const gray = await theme({ focusBorder: '#808080', 'button-background': '#808080' }, 'dark');
  near(gray['button-bg'], [109, 91, 208], 'a neutral theme keeps the POMP purple');
  const light = await theme({ 'sideBar-background': '#f8f8f8', 'sideBar-foreground': '#3b3b3b', focusBorder: '#005fb8' }, 'light');
  near(light['panel-bg'], [240, 240, 240], 'light card');
  near(light['button-bg'], [0, 95, 184], 'light primary button');
  near(light.error, [229, 20, 0], 'light error');
});

test('the native question window gets the current theme as opaque colors', async t => {
  const { page, emit } = await open(t);
  const colors = async (requestId, css) => {
    await page.evaluate(css => { for (const [name, value] of Object.entries(css)) document.documentElement.style.setProperty(name, value); }, css);
    await emit('host/themeColors', { requestId });
    return page.evaluate(id => window.pompMockHost.sent.find(m => m.type === 'ui/themeColors' && m.payload.requestId === id)?.payload.colors, requestId);
  };
  const first = await colors('first', { '--vscode-editorWidget-background': '#202020', '--vscode-focusBorder': '#0078d4', '--vscode-widget-border': '#ffffff80' });
  assert.ok(Object.values(first).every(color => /^#[0-9a-f]{6}$/.test(color)), JSON.stringify(first));
  assert.equal(first.background, '#202020');
  assert.equal(first.focus, '#0078d4');
  assert.equal(first.border, '#909090', 'a translucent color is blended over the window background');
  const next = await colors('next', { '--vscode-editorWidget-background': 'rgb(250, 250, 250)' });
  assert.equal(next.background, '#fafafa', 'a theme change applies to the next question');
});
