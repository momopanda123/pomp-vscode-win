import { randomBytes } from 'node:crypto';
import { escapeHtml } from './security';

/** What the view shows instead of the chat page, in the layout of the original's fallback panel. */
export interface Panel {
  title: string;
  message: string;
  details?: string;
  actions: { label: string; run: () => unknown }[];
}

/** The page posts the index of the chosen action. */
export function panelHtml({ title, message, details, actions }: Panel) {
  const nonce = randomBytes(24).toString('base64');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
body { box-sizing: border-box; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); display: grid; place-content: center; min-height: 100vh; margin: 0; padding: 16px; color: var(--vscode-sideBar-foreground, var(--vscode-foreground)); }
main { max-width: 480px; overflow-wrap: anywhere; }
h1 { margin: 0; font-size: 15px; font-weight: 600; }
p { margin: 8px 0 0; }
.details { opacity: .7; white-space: pre-wrap; }
nav { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 12px; }
button { padding: 0; border: 0; background: none; color: var(--vscode-textLink-foreground); font: inherit; text-decoration: underline; cursor: pointer; }
button:hover { color: var(--vscode-textLink-activeForeground); }
</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${details ? `<p class="details">${escapeHtml(details)}</p>` : ''}
<nav>${actions.map(({ label }) => `<button type="button">${escapeHtml(label)}</button>`).join('')}</nav></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
document.querySelectorAll('button').forEach((button, index) => button.addEventListener('click', () => vscode.postMessage(index)));
</script></body></html>`;
}
