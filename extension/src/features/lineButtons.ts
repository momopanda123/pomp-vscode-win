import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';

/**
 * One drawn box after the end of a line, in CSS pixels: the space before it and its full width, and the decoration type that draws it.
 * Without `run` it is only passed over.
 */
export interface LineButton { type: vscode.TextEditorDecorationType; margin: number; width: number; run?: () => unknown }
type Provider = (editor: vscode.TextEditor, line: number) => LineButton[];
type Types = () => readonly vscode.TextEditorDecorationType[];
interface Pointer { offset: number; scale: number }

/** VS Code draws decorations at the same place in the order of their CSS class names, so of the keys compared as text ("10" before "9"). */
const drawnBefore = (a: vscode.TextEditorDecorationType, b: vscode.TextEditorDecorationType) => a.key + '-' < b.key + '-';

/** A type whose boxes are drawn to the right of those of `left`. Keys are numbered, so unsuitable ones are used up first. */
export function createTypeAfter(left: readonly vscode.TextEditorDecorationType[], options: vscode.DecorationRenderOptions) {
  const fits = (type: vscode.TextEditorDecorationType) => left.every(other => drawnBefore(other, type));
  for (let i = 0; i < 1000; i++) {
    const probe = vscode.window.createTextEditorDecorationType({});
    probe.dispose();
    if (fits(probe)) break;
  }
  return vscode.window.createTextEditorDecorationType(options);
}

/**
 * Clicks on what decorations draw after a line. VS Code reports such a click only as a caret move to the end of the line, so the host
 * compares the mouse position with the caret.
 */
export class LineButtons {
  private readonly providers: Provider[] = [];
  private readonly types: Types[] = [];
  private readonly previous = new WeakMap<vscode.TextEditor, readonly vscode.Selection[]>();

  constructor(context: vscode.ExtensionContext, private readonly host: HostClient) {
    // The first click in an editor has no earlier selection event.
    const remember = (editors: readonly vscode.TextEditor[]) => {
      for (const editor of editors) if (!this.previous.has(editor)) this.previous.set(editor, editor.selections);
    };
    remember(vscode.window.visibleTextEditors);
    context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(remember), vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections, kind }) => {
      const before = this.previous.get(textEditor);
      this.previous.set(textEditor, selections);
      if (kind !== vscode.TextEditorSelectionChangeKind.Mouse || selections.length !== 1 || !selections[0].isEmpty) return;
      const { line, character } = selections[0].active;
      if (character !== textEditor.document.lineAt(line).text.length) return;
      const buttons = this.providers.flatMap(provider => provider(textEditor, line));
      if (buttons.some(button => button.run)) {
        void this.click(textEditor, buttons, before).catch(error => host.output.appendLine(String(error)));
      }
    }));
  }

  /** `types`: the decoration types this feature draws after a line now; features added later stay to the right of them. */
  add(provider: Provider, types?: Types) {
    this.providers.push(provider);
    if (types) this.types.push(types);
  }

  get drawnTypes() { return this.types.flatMap(types => types()); }

  private async click(editor: vscode.TextEditor, buttons: LineButton[], before?: readonly vscode.Selection[]) {
    const [caret] = editor.selections;
    const pointer = await this.host.call<Pointer | null>('host/editorPointer', { processId: process.ppid });
    if (!pointer) return;
    const zoom = 1.2 ** (vscode.workspace.getConfiguration('window').get<number>('zoomLevel') ?? 0);
    let x = pointer.offset / (pointer.scale * zoom);
    buttons.sort((a, b) => a.type === b.type ? 0 : drawnBefore(a.type, b.type) ? -1 : 1);
    const hit = buttons.find(({ margin, width }) => {
      x -= margin;
      if (x >= 0 && x < width) return true;
      x -= width;
      return false;
    });
    if (!hit?.run) return;
    // A button does not move the caret. Putting it back also makes a second click on the same button arrive here.
    if (before?.length && editor.selections.length === 1 && editor.selection.isEqual(caret)) editor.selections = before;
    await hit.run();
  }
}
