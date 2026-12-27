/** Zero-based UTF-16 coordinates, exclusive end. A work target never carries document contents. */
export interface WorkRange {
  startLine: number; startColumn: number;
  endLine: number; endColumn: number;
  label: string; fingerprint?: string;
  symbolId?: string; symbolKind?: string;
  nameLine?: number; nameColumn?: number; nameLength?: number;
}

/** No kind means the physical file, even for a project/solution descriptor. */
export type RequestFile = { path: string; projectPath?: string; strict?: boolean } & (
  | { kind?: 'solution' | 'project' | 'folder'; range?: never }
  | { kind: 'range' | 'symbol'; range: WorkRange }
);
/** In the composer, `path` is the display name and `fullPath` is the wire path. */
export type DraftRequestFile = RequestFile & { fullPath: string };

export function validRequestPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)|\/(?!\/))/iu.test(value)
    && !/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(value);
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

function protocolRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Validate a target as a unit. Dropping a bad range, kind or project can change what will be edited. */
export function validRequestFile(value: unknown, draft = false): value is RequestFile {
  const file = protocolRecord(value);
  if (typeof file.path !== 'string' || !validRequestPath(draft ? file.fullPath : file.path)
    || (file.strict != null && typeof file.strict !== 'boolean')
    || (file.projectPath != null && !validRequestPath(file.projectPath))) return false;
  if (file.kind !== 'range' && file.kind !== 'symbol') {
    return file.range == null && (file.kind == null || file.kind === 'solution' || file.kind === 'project' || file.kind === 'folder');
  }
  const { startLine, startColumn, endLine, endColumn, label, fingerprint, symbolId, symbolKind, nameLine, nameColumn, nameLength } = protocolRecord(file.range);
  return coordinate(startLine) && coordinate(startColumn) && coordinate(endLine) && coordinate(endColumn)
    && (endLine > startLine || endLine === startLine && endColumn > startColumn)
    && typeof label === 'string' && !!label.trim() && label.length <= 512 && !/[\p{Cc}\u2028\u2029]/u.test(label)
    && (symbolId === undefined || file.kind === 'symbol' && typeof symbolId === 'string' && /^[0-9a-f]{64}$/u.test(symbolId))
    && (symbolKind === undefined || typeof symbolKind === 'string' && !!symbolKind.trim() && symbolKind.length <= 128 && !/[\p{Cc}\u2028\u2029]/u.test(symbolKind))
    && (nameLine === undefined && nameColumn === undefined && nameLength === undefined ||
      coordinate(nameLine) && coordinate(nameColumn) && coordinate(nameLength) && nameLength > 0 && coordinate(nameColumn + nameLength)
      && (nameLine > startLine || nameLine === startLine && nameColumn >= startColumn)
      && (nameLine < endLine || nameLine === endLine && nameColumn + nameLength <= endColumn))
    && (fingerprint == null || typeof fingerprint === 'string' && /^[0-9a-f]{64}$/u.test(fingerprint));
}

export interface EditorQuestionPartner {
  kind: 'agent' | 'team'; id: string; title: string;
}

export interface EditorQuestionSession {
  sessionId?: string | null; title: string; isNew: boolean; isCurrent: boolean; isOpen: boolean;
}

export interface EditorQuestionCatalog {
  agents: EditorQuestionPartner[];
  /** Keyed by `${kind}\n${id}`. No agents means the current conversation without a partner override. */
  sessionsByAgentKey: Record<string, EditorQuestionSession[]>;
  activeAgentKey?: string | null;
  activeSessionId?: string | null;
}
