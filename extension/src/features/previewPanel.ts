import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { basename, dirname, relative } from 'node:path';
import { HostClient } from '../rpc/hostClient';
import { escapeHtml } from '../webview/security';
import { samePath } from '../workspace/paths';
import { showFailure } from '../status';
import { t } from '../language';

type Theme = 'light' | 'dark';
type Request = { action: 'draw'; theme: Theme } | { action: 'open' };
/** What the page draws: the file as the host returned it for this theme, or why it cannot. */
type Drawing = { theme: Theme; type: 'svg' | 'html'; text: string } | { theme: Theme; error: string };

const ZOOMS = [50, 75, 100, 125, 150, 200];

function editorTheme(): Theme {
  const { kind } = vscode.window.activeColorTheme;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? 'light' : 'dark';
}

/** One tab per previewed .svg/.html file. */
export class PreviewPanels {
  private readonly tabs = new Map<string, PreviewTab>();

  constructor(context: vscode.ExtensionContext, private readonly host: HostClient) {
    context.subscriptions.push(
      vscode.window.onDidChangeActiveColorTheme(() => { for (const tab of this.tabs.values()) void tab.draw(editorTheme()); }),
      { dispose: () => { for (const tab of [...this.tabs.values()]) tab.panel.dispose(); } });
  }
  show(file: string) {
    const key = file.toLowerCase();
    const open = this.tabs.get(key);
    if (open) {
      open.panel.reveal();
      return void open.draw();
    }
    const tab = new PreviewTab(this.host, file);
    this.tabs.set(key, tab);
    tab.panel.onDidDispose(() => this.tabs.delete(key));
  }
}

/** The script-free preview of one file, with the bar of the original's preview window. */
class PreviewTab {
  readonly panel: vscode.WebviewPanel;
  private theme = editorTheme();
  private version = 0;

  constructor(private readonly host: HostClient, private readonly file: string) {
    this.panel = vscode.window.createWebviewPanel('pomp.preview', t('Preview: ', '미리보기: ') + basename(file), vscode.ViewColumn.Active,
      { enableScripts: true, enableCommandUris: false, localResourceRoots: [], retainContextWhenHidden: true });
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(file)), '*'));
    let redraw: NodeJS.Timeout | undefined;
    const changed = (uri: vscode.Uri) => {
      if (!samePath(uri.fsPath, file)) return;
      clearTimeout(redraw);
      redraw = setTimeout(() => void this.draw(), 300);
    };
    const subscriptions = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed),
      this.panel.webview.onDidReceiveMessage((request: Request) => {
        if (request.action === 'draw') void this.draw(request.theme);
        else if (request.action === 'open') vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false }).then(undefined, showFailure);
      })];
    this.panel.onDidDispose(() => {
      clearTimeout(redraw);
      for (const subscription of subscriptions) subscription.dispose();
    });
    this.panel.webview.html = previewHtml(relative(host.workspace.root, file).replaceAll('\\', '/'), file, this.theme);
  }
  async draw(theme = this.theme) {
    this.theme = theme;
    const version = ++this.version;
    let drawing: Drawing;
    try {
      // The host checks the file again on every draw and sets its size limit and theme attribute.
      const { type, text } = await this.host.call<{ type: 'svg' | 'html'; text: string }>('host/previewFile', { path: this.file, theme });
      drawing = { theme, type, text: preferTheme(text, theme) };
    } catch (error) {
      drawing = { theme, error: error instanceof vscode.CancellationError ? t('The file could not be drawn.', '파일을 그리지 못했어요.')
        : error instanceof Error ? error.message : String(error) };
    }
    if (version === this.version) void this.panel.webview.postMessage(drawing);
  }
}

/** A page cannot choose the color scheme its frames prefer, so the file's own questions about it get their answer here. */
export function preferTheme(text: string, theme: Theme) {
  return text.replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, (_, asked: string) => asked.toLowerCase() === theme ? '(min-width: 0)' : '(max-width: 0)')
    .replace(/(\bcolor-scheme\s*:\s*|<meta\b[^>]*\bcontent\s*=\s*["']?\s*)(?:light\s+dark|dark\s+light)\b/gi, `$1${theme}`);
}

/**
 * The bar runs a script. The file never does: it is drawn in a frame whose sandbox allows nothing and whose policy, inherited from this
 * page, loads nothing from outside the file.
 */
export function previewHtml(path: string, fullPath: string, theme: Theme) {
  const nonce = randomBytes(24).toString('base64');
  const select = (id: string, label: string, options: [value: string | number, text: string][], selected: string | number) =>
    `<select id="${id}" aria-label="${escapeHtml(label)}">${options.map(([value, text]) =>
      `<option value="${value}"${value === selected ? ' selected' : ''}>${escapeHtml(text)}</option>`).join('')}</select>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'nonce-${nonce}'; frame-src blob:; object-src 'none'; form-action 'none'; base-uri 'none'">
<style>
body { display: flex; flex-direction: column; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); height: 100vh; margin: 0; padding: 0; background: var(--vscode-sideBar-background, var(--vscode-editor-background)); color: var(--vscode-sideBar-foreground, var(--vscode-foreground)); }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 8px; }
#path { min-width: 0; margin-right: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
select, button { min-height: 24px; padding: 2px 8px; border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border, transparent)); border-radius: 2px; font: inherit; }
select { min-width: 72px; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); }
button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
select:focus-visible, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
#error { margin: 0; padding: 4px 8px; overflow-wrap: anywhere; }
#error:empty { display: none; }
main { flex: 1; min-height: 0; }
main.narrow { width: 390px; max-width: 100%; margin: 0 auto; }
iframe { display: block; width: 100%; height: 100%; border: 0; }
</style></head><body>
<nav><span id="path" title="${escapeHtml(fullPath)}">${escapeHtml(path)}</span>
${select('theme', t('Theme', '테마'), [['light', t('Light', '라이트')], ['dark', t('Dark', '다크')]], theme)}
${select('width', t('Width', '너비'), [['full', t('Full', '전체')], ['390', '390']], 'full')}
${select('zoom', t('Zoom', '확대'), ZOOMS.map(zoom => [zoom, `${zoom}%`]), 100)}
<button type="button" id="redraw">${t('Redraw', '다시 그리기')}</button><button type="button" id="open">${t('Open in VS Code', 'VS Code에서 열기')}</button></nav>
<p id="error" role="alert"></p><main></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi(), at = id => document.getElementById(id), main = document.querySelector('main');
const draw = () => vscode.postMessage({ action: 'draw', theme: at('theme').value });
let drawing, url;
function show() {
  main.replaceChildren();
  URL.revokeObjectURL(url);
  if (!drawing || drawing.error) return;
  url = URL.createObjectURL(new Blob([drawing.text], { type: drawing.type === 'svg' ? 'image/svg+xml' : 'text/html;charset=utf-8' }));
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', '');
  frame.style.zoom = at('zoom').value / 100;
  frame.src = url;
  // A second load is a link the user followed; it leads nowhere here. Draw the file again.
  frame.addEventListener('load', () => frame.addEventListener('load', show, { once: true }), { once: true });
  main.append(frame);
}
window.addEventListener('message', ({ data }) => {
  drawing = data;
  at('theme').value = data.theme;
  at('error').textContent = data.error ?? '';
  show();
});
window.addEventListener('contextmenu', event => event.preventDefault(), true);
at('theme').addEventListener('change', draw);
at('redraw').addEventListener('click', draw);
at('open').addEventListener('click', () => vscode.postMessage({ action: 'open' }));
at('width').addEventListener('change', () => main.classList.toggle('narrow', at('width').value === '390'));
at('zoom').addEventListener('change', () => { if (main.firstChild) main.firstChild.style.zoom = at('zoom').value / 100; });
draw();
</script></body></html>`;
}
