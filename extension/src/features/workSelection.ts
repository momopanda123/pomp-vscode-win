import * as vscode from 'vscode';
import { basename } from 'node:path';
import { t } from '../language';
import type { HostClient } from '../rpc/hostClient';
import type { WorkTarget } from '../adapters/workTargets';
import { ownsWorkUri } from '../adapters/symbolAdapter';

export type WorkAction = 'set' | 'append' | 'reference' | 'impact' | 'ask';
export type WorkDispatch = (action: WorkAction, targets: WorkTarget[], check?: () => void) => Promise<void>;

export const requestScopeLabel = () => t('Set Request Scope', '요청 범위 지정');
export const partialResults = () => t('Partial results', '일부 결과');

export function scopeLines(range: vscode.Range, file?: string) {
  const first = range.start.line + 1, last = range.end.line + (range.end.character ? 1 : 0);
  const span = last > first ? `${first}~${last}` : String(first);
  return file ? `${basename(file)}:${span}` : t('L{0}', '{0}행', span);
}

const revisions = new WeakMap<HostClient, number>();

export function invalidateWorkSelections(host: HostClient) {
  revisions.set(host, (revisions.get(host) ?? 0) + 1);
}

export interface WorkGuard {
  readonly current: () => boolean;
  readonly check: () => void;
  watch(doc: vscode.TextDocument, version?: number, languageId?: string): void;
  path(uri: vscode.Uri): string;
}

export function captureWorkGuard(host: HostClient, getSession?: () => string): WorkGuard {
  const { workspace } = host;
  const generation = workspace.generation, connection = host.generation, session = getSession?.(), revision = revisions.get(host);
  const documents = new Map<vscode.TextDocument, { version: number; languageId: string }>();
  const current = () => {
    if (!workspace.available || workspace.generation !== generation || host.generation !== connection ||
        getSession?.() !== session || revisions.get(host) !== revision) return false;
    for (const [doc, state] of documents) {
      if (doc.isClosed || doc.version !== state.version || doc.languageId !== state.languageId) return false;
    }
    return true;
  };
  const check = () => {
    if (!current()) throw new vscode.CancellationError();
  };
  return { current, check,
    watch(doc, version = doc.version, languageId = doc.languageId) {
      if (!documents.has(doc)) documents.set(doc, { version, languageId });
      check();
    },
    path(uri) {
      check();
      if (!ownsWorkUri(workspace, uri)) throw new vscode.CancellationError();
      return uri.fsPath;
    }
  };
}
