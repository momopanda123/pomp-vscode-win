import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import { localPath, samePath, workspacePath } from '../workspace/paths';
import { checkWorkTargets } from '../adapters/workTargets';
import { userAdvisor } from '../adapters/editorPaths';
import { envelopeChars, MAX_DROP_BYTES, MAX_ENVELOPE_CHARS } from '../../../src/Pomp.WebUI/src/uiEnvelope';

const allowed = [
  'ui/ready', 'ui/reload', 'ui/log', 'ui/pong', 'ui/pastePlain', 'ui/focusState', 'ui/editorFollow', 'ui/toggleFocus', 'ui/status', 'ui/openExternal', 'ui/pasteFiles', 'ui/dropFiles',
  'composer/predict', 'feedback/image', 'feedback/command', 'workspace/problems', 'workspace/codeReview', 'workspace/goal',
  'workspace/interactive', 'workspace/terminal', 'workspace/hooks', 'workspace/background', 'workspace/isolation', 'workspace/trust',
  'workspace/agentPlan', 'workspace/agentPlanPage', 'workspace/agentPlanEdit', 'workspace/agentPlanAction', 'workspace/countDraftTokens',
  'workspace/findFiles', 'workspace/countBasketTokens', 'workspace/pickFiles', 'chat/send', 'chat/stop', 'chat/relayApproval',
  'chat/steer', 'chat/questions', 'chat/messageAction', 'chat/loadOlder', 'chat/queue', 'btw/ask', 'btw/cancel', 'conversation/tab',
  'session/history', 'session/new', 'session/recover', 'session/fast', 'session/mode', 'bridge/restart', 'log/open', 'settings/open',
  'setup/command', 'permission/respond', 'permission/mode', 'dialog/respond', 'agents/command', 'agents/history', 'advisors/command',
  'computer/set', 'dictation/set', 'knowledge/command', 'agentHooks/command', 'tools/command', 'skills/command', 'mcp/command',
  'catalog/command', 'rules/command', 'hooks/command', 'remote/command', 'preview/open', 'ui/themeColors', 'ui/composerIme', 'ui/chatArea'
];

export interface UiFrame { type: string; id?: string; payload?: Record<string, unknown> }
/** A dropped file the page has no path for; without `data` it is only looked up in the workspace. */
export interface DropContent { name: string; size: number; lastModified: number; data?: ArrayBuffer }
function dropPath(value: unknown) {
  return typeof value === 'string' && isAbsolute(value) && value.length <= 1024 && !/^[\\/]{2}[.?]|[\x00-\x1f]/.test(value);
}
function dropContent(value: unknown): value is DropContent {
  return record(value) && typeof value.name === 'string' && value.name.length <= 255 && Number.isSafeInteger(value.size) &&
    Number.isSafeInteger(value.lastModified) && (value.data === undefined || value.data instanceof ArrayBuffer);
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function validId(id: unknown): id is string {
  return typeof id === 'string' && !!id && id.length <= 512 && !/[\x00-\x1f]/.test(id);
}

export function validateFrame(raw: unknown, root: string, picked: ReadonlySet<string>, storage: string): UiFrame | undefined {
  if (!record(raw) || typeof raw.type !== 'string' || raw.type.length > 64 || !allowed.includes(raw.type) ||
      (raw.id !== undefined && !validId(raw.id)) || (raw.payload !== undefined && !record(raw.payload)) ||
      envelopeChars(raw) > MAX_ENVELOPE_CHARS) return;
  const payload = raw.payload ?? {};
  if (raw.type === 'ui/themeColors' && (!validId(payload.requestId) || !record(payload.colors) ||
      !Object.values(payload.colors).every(color => typeof color === 'string' && /^#[0-9a-f]{6}$/.test(color)))) return;
  if (raw.type === 'chat/send' || raw.type === 'chat/steer') {
    if (!validId(payload.clientMessageId) || !validId(payload.sessionId)) return;
    if (payload.readOnly !== undefined && typeof payload.readOnly !== 'boolean') return;
    if (payload.editorSnapshot !== undefined && (typeof payload.editorSnapshot !== 'string' || payload.editorSnapshot.length > 200000 ||
        payload.requestFiles !== undefined || payload.includeEditorContext !== true)) return;
  }
  const validFile = (value: unknown) => {
    if (typeof value !== 'string') return false;
    if (picked.has(value)) return true;
    if (!localPath(value) || !isAbsolute(value)) return false;
    workspacePath(root, value, true);
    return true;
  };
  if (payload.root !== undefined && (typeof payload.root !== 'string' || (payload.root && !samePath(root, payload.root)))) return;
  if (raw.type === 'advisors/command' && payload.action === 'open' && payload.scope === 'user') {
    if (typeof payload.path !== 'string' || !userAdvisor(storage, payload.path)) return;
  } else if (payload.path !== undefined || raw.type === 'preview/open') {
    if (typeof payload.path !== 'string') return;
    workspacePath(root, payload.path);
  }
  if (raw.type === 'ui/pasteFiles' && payload.paths !== undefined) return;
  // The host decides which dropped files exist. Only what it returns becomes a path the page may send later.
  if (raw.type === 'ui/dropFiles' && (payload.files === undefined ? !Array.isArray(payload.paths) || !payload.paths.every(dropPath)
    : payload.paths !== undefined || !Array.isArray(payload.files) || !payload.files.every(dropContent) ||
      payload.files.reduce((sum, file) => sum + (file.data?.byteLength ?? 0), 0) > MAX_DROP_BYTES)) return;
  if (raw.type === 'ui/pasteFiles' || (raw.type === 'ui/dropFiles' && (payload.requestId !== undefined || payload.sessionId !== undefined))) {
    if (!validId(payload.requestId) || !validId(payload.sessionId)) return;
  }
  if (payload.requestFiles !== undefined) checkWorkTargets(root, payload.requestFiles, path => picked.has(path));
  const items = payload.attachments;
  if (items !== undefined && (!Array.isArray(items) || !items.every(item => record(item) && validFile(item.path)))) return;
  return { type: raw.type, id: raw.id, payload };
}

export function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function chatHtml(webview: vscode.Webview, root: string) {
  const html = await readFile(workspacePath(root, 'index.html'), 'utf8');
  const nonce = randomBytes(24).toString('base64');
  const source = webview.cspSource;
  const policy = `default-src 'none'; img-src ${source} data: blob:; style-src ${source} 'unsafe-inline'; script-src 'nonce-${nonce}' ${source}; font-src ${source} data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`;
  if (!/<head\b[^>]*>/i.test(html)) throw new Error('Missing WebUI document head.');
  return html.replace(/<meta\b[^>]*http-equiv\s*=\s*['"]Content-Security-Policy['"][^>]*>/gi, '')
    .replace(/\s(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (_attribute, attr: string, a: string, b: string, c: string) => {
        const ref = (a ?? b ?? c).trim();
        if (/^(?:[a-z]+:|\/\/)/i.test(ref)) throw new Error('External WebUI asset.');
        const asset = decodeURIComponent(ref.split(/[?#]/)[0].replace(/^\//, ''));
        const file = workspacePath(root, asset);
        if (!statSync(file).isFile()) throw new Error('Invalid WebUI asset.');
        const uri = webview.asWebviewUri(vscode.Uri.file(file));
        return ` ${attr}="${escapeHtml(uri.toString())}"`;
      })
    .replace(/<script\b/gi, `<script nonce="${nonce}"`)
    .replace(/<head\b[^>]*>/i, head => `${head}<meta http-equiv="Content-Security-Policy" content="${policy}">`);
}
