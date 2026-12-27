import * as vscode from 'vscode';
import manifest from '../package.json';
import { languageOf } from './language';
import type { EditorContextLimits } from './features/editorExcerpt';

interface Schema { type: string; default: unknown; enum?: unknown[]; minimum?: number; maximum?: number }
const schemas = Object.assign({}, ...manifest.contributes.configuration.map(group => group.properties)) as Record<string, Schema>;

/** The settings as the host expects them, plus what the extension itself reads. */
export interface Settings {
  language: string;
  rpcTimeoutSeconds: number;
  inlineCompletions: boolean;
  inlineCompletionTimeoutSeconds: number;
  codeLensCaptions: boolean;
  nativeCodeLensCaptions: boolean;
  knowledgeLineColors: boolean;
  liveFollow: boolean;
  liveBookmarks: boolean;
  liveChangesVisible: boolean;
  liveChangeBackground: boolean;
  liveChangeSymbols: boolean;
  liveChangeMarkPosition: 'left' | 'right';
  liveCompareLayout: 'vertical' | 'horizontal';
  liveChangeRetention: 'lastRequest' | 'untilSaved' | 'conversation';
  liveHistoryLimit: number;
  editorContextLimits: EditorContextLimits;
  [key: string]: unknown;
}

/** Blank text means "not set" to the host for these. */
const optional = new Set(['model', 'thinkingLevel', 'defaultAgent', 'inlineModel', 'dictation.language', 'ompExecutablePath', 'extraArguments']);

export async function setApprovalMode(mode: unknown): Promise<void> {
  if (typeof mode !== 'string' || !schemas['pomp.approvalMode'].enum!.includes(mode)) throw new Error('Invalid approval mode.');
  await vscode.workspace.getConfiguration('pomp').update('approvalMode', mode, vscode.ConfigurationTarget.Global);
}

/** A model chosen in the chat. Blank clears the choice. */
export async function setModel(key: unknown, value: unknown): Promise<void> {
  if (typeof key !== 'string' || key !== 'inlineModel' && !key.startsWith('modelRoles.') || !schemas['pomp.' + key] || typeof value !== 'string') throw new Error('Invalid model setting.');
  await vscode.workspace.getConfiguration('pomp').update(key, value || undefined, vscode.ConfigurationTarget.Global);
}

function valueOf(schema: Schema, value: unknown) {
  if (schema.type === 'integer' && typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(schema.maximum ?? 2 ** 31 - 1, Math.max(schema.minimum ?? 0, Math.trunc(value)));
  }
  const valid = schema.type === 'object' ? !!value && typeof value === 'object' && !Array.isArray(value)
    : typeof value === schema.type && (!schema.enum || schema.enum.includes(value));
  return valid ? value : schema.default;
}

/** Only contributed settings can enter the host. Never merge workspace or language overrides. */
export function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration('pomp');
  const settings: Record<string, unknown> = {};
  for (const [id, schema] of Object.entries(schemas)) {
    if (schema.type === 'null') continue; // A row that only shows a link.
    const key = id.slice('pomp.'.length), [group, name] = key.split('.');
    let value = valueOf(schema, config.inspect(key)?.globalValue);
    if (optional.has(key)) value = (value as string).trim() || null;
    if (name) (settings[group] ??= {} as Record<string, unknown>)[name as never] = value as never;
    else settings[key] = value;
  }
  settings.showRemainingQuota = settings.usageGraphBasis === 'remaining';
  settings.defaultStrictWorkScope = settings.defaultWorkScopeMode === 'strict';
  if (settings.language === 'auto') settings.language = languageOf(vscode.env.language);
  return settings as Settings;
}
