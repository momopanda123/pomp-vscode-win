import * as vscode from 'vscode';
import { t } from './language';

let shown: vscode.Disposable | undefined;
let log: ((line: string) => void) | undefined;

/** One line in the status bar, like the Visual Studio status text: it stays until the next one replaces it. */
export function showStatus(text: string) {
  shown?.dispose();
  shown = vscode.window.setStatusBarMessage(text);
}

/** A request that no longer applies because the conversation, document or host changed. A plain CancellationError is the user's own cancel. */
export class ConversationChanged extends vscode.CancellationError {}

/** A refusal or failure is a status line and a log entry, never a pop-up. */
export function showFailure(error: unknown) {
  if (error instanceof ConversationChanged) {
    return showStatus(t('POMP: the conversation changed; the request was not applied.', 'POMP: 대화가 바뀌어 요청을 적용하지 않았어요.'));
  }
  if (error instanceof vscode.CancellationError) return;
  const message = error instanceof Error ? error.message : String(error);
  log?.(error instanceof Error && error.stack || message);
  showStatus('POMP: ' + message.replace(/^(POMP|Error): /, '').split(/\r?\n/, 1)[0].slice(0, 300));
}

export function logFailuresTo(output: vscode.OutputChannel) {
  log = line => output.appendLine(line);
}

/** `vscode.commands.registerCommand` whose failures go to the status bar. */
export function registerCommand<A extends unknown[]>(id: string, run: (...args: A) => unknown) {
  return vscode.commands.registerCommand(id, async (...args: A) => {
    try { return await run(...args); }
    catch (error) { showFailure(error); }
  });
}
