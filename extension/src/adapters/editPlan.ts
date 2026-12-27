import { contentHash, lineBreak } from './contentHash';
import { samePath } from '../workspace/paths';

export interface TextLineEdit { startLine: number; endLine: number; newLines: string[] }
interface TextReplacement { start: number; end: number; text: string }

export interface EditRequest {
  path: string;
  uri: string;
  expectedDocumentVersion: number;
  expectedDocumentId?: string;
  expectedEditorEpoch?: number;
  expectedRootGeneration: number;
  expectedWorkspaceRoot: string;
  expectedContentHash: string;
  expectedResultContentHash?: string;
  edits: TextLineEdit[];
  undoDescription?: string;
}
export interface LiveDocument {
  path: string;
  uri: string;
  documentVersion: number;
  documentId: string;
  editorEpoch: number;
  rootGeneration: number;
  workspaceRoot: string;
  text: string;
  lineEnding: string;
}

/** Mirror HashlineFilePlan.PredictText in offsets of the original document, including CRLF pairs. */
export function planLineEdits(text: string, edits: TextLineEdit[], eol: string) {
  if (!Array.isArray(edits) || !edits.length) throw new Error('No edits.');
  const offsets: number[] = [];
  const breaks = new RegExp(lineBreak, 'g');
  for (let start = 0; start < text.length; start = breaks.lastIndex) {
    offsets.push(start);
    if (!breaks.test(text)) break;
  }
  const replacements: TextReplacement[] = [];
  let cursor = 0, proposedText = '', lastInsertion = -1;
  for (const { startLine, endLine, newLines } of edits) {
    const insert = endLine === startLine - 1;
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 ||
        endLine < startLine - 1 || endLine > offsets.length || (insert && startLine === lastInsertion) ||
        !Array.isArray(newLines) || newLines.some(line => typeof line !== 'string' || lineBreak.test(line))) {
      throw new Error('Invalid line edit.');
    }
    let start = offsets[startLine - 1] ?? text.length;
    const end = offsets[endLine] ?? text.length;
    let replacement = newLines.join(eol);
    const terminated = end > 0 && lineBreak.test(text[end - 1]);
    if (insert) {
      lastInsertion = startLine;
      replacement = start < text.length || terminated || !text ? replacement + eol : eol + replacement;
    } else if (newLines.length && terminated) {
      replacement += eol;
    } else if (!newLines.length && !terminated && start > cursor) {
      start -= text.endsWith('\r\n', start) ? 2 : 1;
    }
    if (start < cursor) throw new Error('Overlapping or unordered line edits.');
    proposedText += text.slice(cursor, start) + replacement;
    const previous = replacements.at(-1);
    if (previous && previous.end === start) {
      // A pure insertion and a replacement can legally share an original line boundary.
      previous.end = end;
      previous.text += replacement;
    } else replacements.push({ start, end, text: replacement });
    cursor = end;
  }
  proposedText += text.slice(cursor);
  if (proposedText === text) throw new Error('The edit would not change the document.');
  return { proposedText, replacements };
}

export function validateEdit(request: EditRequest, doc: LiveDocument) {
  if (request.expectedRootGeneration !== doc.rootGeneration || !samePath(request.expectedWorkspaceRoot, doc.workspaceRoot)) {
    throw new Error('The approved workspace changed.');
  }
  if (request.uri !== doc.uri || !samePath(request.path, doc.path) || request.expectedDocumentVersion !== doc.documentVersion ||
      (request.expectedDocumentId != null && request.expectedDocumentId !== doc.documentId) ||
      (request.expectedEditorEpoch != null && request.expectedEditorEpoch !== doc.editorEpoch) ||
      request.expectedContentHash !== contentHash(doc.text)) {
    throw new Error('The document or its content changed.');
  }
  const plan = planLineEdits(doc.text, request.edits, doc.lineEnding);
  const newContentHash = contentHash(plan.proposedText);
  if (request.expectedResultContentHash != null && newContentHash !== request.expectedResultContentHash) {
    throw new Error('The result differs from the approved preview.');
  }
  return { ...plan, newContentHash };
}
