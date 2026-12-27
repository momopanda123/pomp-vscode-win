// node --test tests/preview-panel.mjs — the preview tab's page in Edge, with the host's drawing as a fixture.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants, inflateSync } from 'node:zlib';
import puppeteer from './lib/puppeteer.mjs';

const { build } = createRequire(new URL('../extension/package.json', import.meta.url))('esbuild');
let temp, browser, previewHtml, preferTheme;
before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'pomp-preview-'));
  const { outputFiles } = await build({
    stdin: { contents: `export { previewHtml, preferTheme } from './previewPanel';`, resolveDir: fileURLToPath(new URL('../extension/src/features', import.meta.url)), loader: 'ts' },
    bundle: true, write: false, logLevel: 'error', platform: 'node', format: 'esm',
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)});` },
    plugins: [{ name: 'vscode', setup(context) {
      context.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'stub' }));
      context.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ loader: 'js',
        contents: `export const env = { language: 'en' }, workspace = { getConfiguration: () => ({ get: () => 'en' }) }; export class CancellationError extends Error {}; export const window = {}, commands = {}, TaskGroup = {};` }));
    } }],
  });
  ({ previewHtml, preferTheme } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')));
  browser = await puppeteer.launch({ executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, userDataDir: join(temp, 'edge') });
});
after(async () => {
  try { await browser?.close(); } finally { await rm(temp, { recursive: true, force: true, maxRetries: 5 }); }
});

async function open(t, theme = 'dark') {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setViewport({ width: 800, height: 400 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme === 'dark' ? 'light' : 'dark' }]); // The system has the other one.
  await page.evaluateOnNewDocument(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: message => window.sent.push(message) });
  });
  const requests = [];
  page.on('request', request => { if (!/^(?:data|blob|about):/.test(request.url())) requests.push(request.url()); });
  await page.setRequestInterception(true);
  const html = previewHtml('docs/a&b.html', 'C:\\repo\\docs\\a&b.html', theme);
  page.on('request', request => request.url() === 'http://preview.test/' ? request.respond({ contentType: 'text/html', body: html })
    : /^(?:data|blob|about):/.test(request.url()) ? request.continue() : request.abort());
  await page.goto('http://preview.test/');
  requests.length = 0;
  // The colors VS Code gives a page.
  await page.evaluate(dark => {
    document.documentElement.style.setProperty('--vscode-sideBar-background', dark ? '#181818' : '#f8f8f8');
    document.body.className = dark ? 'vscode-dark' : 'vscode-light';
  }, theme === 'dark');
  const draw = async drawing => {
    await page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), drawing);
    await new Promise(done => setTimeout(done, 250));
  };
  const pixel = async (x, y) => {
    const png = Buffer.from(await page.screenshot({ clip: { x, y, width: 1, height: 1 } })), at = png.indexOf('IDAT');
    return [...inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)), { finishFlush: constants.Z_SYNC_FLUSH })].slice(1, 4); // One row: its filter byte, then the color.
  };
  return { page, draw, pixel, requests, sent: () => page.evaluate(() => window.sent) };
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><style>rect{fill:#00ff00}@media (prefers-color-scheme: dark){rect{fill:#ff0000}}</style><rect width="50" height="50"/></svg>`;
// Below the bar.
const top = page => page.$eval('main', el => Math.ceil(el.getBoundingClientRect().top));

test('the file is drawn on the window background in the theme of the bar, whatever the system prefers', async t => {
  for (const theme of ['dark', 'light']) {
    const { page, draw, pixel } = await open(t, theme);
    await draw({ theme, type: 'svg', text: preferTheme(svg, theme) });
    const y = await top(page);
    assert.deepEqual(await pixel(20, y + 20), theme === 'dark' ? [255, 0, 0] : [0, 255, 0], theme);
    assert.deepEqual(await pixel(300, y + 20), theme === 'dark' ? [24, 24, 24] : [248, 248, 248], `${theme} background`);
  }
  assert.equal(preferTheme('<meta name="color-scheme" content="light dark">:root{color-scheme: dark light}', 'dark'), '<meta name="color-scheme" content="dark">:root{color-scheme: dark}');
});

test('width and zoom change the frame, the theme box and Redraw ask for a new drawing, and an error replaces the file', async t => {
  const { page, draw, pixel, sent } = await open(t);
  assert.deepEqual(await sent(), [{ action: 'draw', theme: 'dark' }]);
  assert.deepEqual(await page.$$eval('nav > *', els => els.map(el => el.getAttribute('aria-label') ?? el.textContent)),
    ['docs/a&b.html', 'Theme', 'Width', 'Zoom', 'Redraw', 'Open in VS Code']);
  await draw({ theme: 'dark', type: 'svg', text: preferTheme(svg, 'dark') });
  const y = await top(page);
  assert.deepEqual(await pixel(70, y + 70), [24, 24, 24]);
  await page.select('#zoom', '200'); await new Promise(done => setTimeout(done, 200));
  assert.deepEqual(await pixel(70, y + 70), [255, 0, 0], 'a 50 px square is 100 px at 200%');
  assert.equal(await page.$eval('iframe', el => Math.round(el.getBoundingClientRect().width)), 800);
  await page.select('#width', '390');
  assert.deepEqual(await page.$eval('main', el => { const box = el.getBoundingClientRect(); return [box.width, box.left]; }), [390, 205]);
  await page.select('#theme', 'light');
  await page.click('#redraw');
  await page.click('#open');
  assert.deepEqual((await sent()).slice(1), [{ action: 'draw', theme: 'light' }, { action: 'draw', theme: 'light' }, { action: 'open' }]);
  await draw({ theme: 'light', error: 'The file is too large.' });
  assert.equal(await page.$eval('#error', el => el.textContent), 'The file is too large.');
  assert.equal(await page.$('iframe'), null);
});

test('the file runs no script, loads nothing and cannot navigate away', async t => {
  const { page, draw, requests } = await open(t);
  await draw({ theme: 'dark', type: 'html', text: `<!doctype html><html><head><link rel="stylesheet" href="https://example.org/a.css"></head><body style="margin:0">
    <a href="https://example.org/" style="display:block;width:100px;height:40px">out</a><img src="https://example.org/i.png">
    <iframe src="https://example.org/f"></iframe><p id="state">quiet</p><script>state.textContent='script ran'</script><img src="data:," onerror="state.textContent='handler ran'"></body></html>` });
  const file = () => page.frames().find(frame => frame.url().startsWith('blob:'));
  const state = () => file().$eval('#state', el => el.textContent);
  assert.equal(await state(), 'quiet');
  await page.mouse.click(50, await top(page) + 20);
  await new Promise(done => setTimeout(done, 500));
  assert.equal(await state(), 'quiet', 'the drawing is back after a link was clicked');
  assert.deepEqual(requests, []);
});
