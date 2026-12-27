export interface Declaration {
  readonly name: string;
  readonly kind: number;
  readonly exact: boolean;
  readonly parent?: Declaration;
}

export function findDeclarationNameSpan(declarationText: string, symbolName: string): { start: number; end: number } | undefined {
  // Consume only the leading modifiers and identifier. Never search parameters, type arguments or the body.
  const token = /\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\*|([$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*))/uy;
  let match, end;
  while ((match = token.exec(declarationText))) {
    if (match[1]) end = match[1] === symbolName ? token.lastIndex : undefined;
  }
  if (end !== undefined && symbolName.length < declarationText.length) return { start: end - symbolName.length, end };
}

export function declarationIdentity<T extends Declaration>(declarations: readonly T[], declaration: T,
  fingerprint: (value: T) => string | undefined): string | undefined {
  // A stable ID stays within its document. Owner ordinals would silently swap on reorder.
  if (!declaration.exact) return;
  const text = fingerprint(declaration);
  if (!text) return;
  const owners: [number, string][] = [];
  for (let node: Declaration | undefined = declaration; node; node = node.parent) {
    if (!node.exact || !node.name) return;
    for (const peer of declarations) {
      if (peer === node || peer.parent !== node.parent || peer.kind !== node.kind || peer.name !== node.name) continue;
      if (node !== declaration || !peer.exact || fingerprint(peer) === text) return;
    }
    owners.push([node.kind, node.name]);
  }
  return JSON.stringify([owners.reverse(), text]);
}

export function innermostMember<T>(declarations: Iterable<T>, member: (value: T) => boolean,
  atCaret: (value: T) => boolean, contains: (outer: T, inner: T) => boolean): T | undefined {
  const matches: T[] = [];
  let best: T | undefined;
  for (const item of declarations) {
    if (!member(item) || !atCaret(item)) continue;
    matches.push(item);
    if (best === undefined || contains(best, item)) best = item;
  }
  if (best === undefined) return;
  for (const item of matches) {
    if (item !== best && (!contains(item, best) || contains(best, item))) return;
  }
  return best;
}
