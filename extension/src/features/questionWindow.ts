import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { EditorQuestionCatalog, EditorQuestionPartner } from '../../../src/Pomp.WebUI/src/workTargets';
import { showFailure } from '../status';
import { t } from '../language';

export interface QuestionResult {
  action: 'send' | 'draft'; text: string;
  partnerKind?: EditorQuestionPartner['kind'] | null; partnerId?: string | null; sessionId?: string | null; startNew: boolean;
}
/** Takes the question or throws; the window stays open with the error. `check` throws once the window is gone. */
type Answer = (result: QuestionResult, check: () => void) => Promise<void>;

/** The question at the caret. An extension cannot draw over the editor, so this is a window of its own (Pomp.VSCode.Prompt). */
export class QuestionWindow {
  private answer?: Answer;
  private closed = false;

  private constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly onClose: () => void) {
    let stderr = '';
    child.stdin.on('error', () => undefined); // The window can close while a line is on its way; 'exit' follows.
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', error => this.end(error.message));
    child.once('exit', code => this.end(code ? stderr.trim() || `exit ${code}` : undefined));
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => void this.receive(JSON.parse(line)));
  }

  /** Call before anything moves the focus: the process reads the caret or pointer position as it starts. */
  static open(executable: string, anchor: 'caret' | 'pointer', onClose: () => void) {
    // The extension host is a child of the VS Code process that owns the windows.
    return new QuestionWindow(spawn(executable, [String(process.ppid), anchor], { stdio: 'pipe' }), onClose);
  }
  show(catalog: EditorQuestionCatalog, colors: Record<string, string>, answer: Answer) {
    this.check();
    this.answer = answer;
    this.send({
      labels: {
        title: t('Ask POMP', 'POMP에게 질문'), agent: t('Agent', '에이전트'), session: t('Chat session', '채팅 세션'),
        ask: t('Ask in chat', '채팅으로 질문'), draft: t('Move to chat input', '채팅 입력창으로'), cancel: t('Cancel', '취소'),
      },
      colors, catalog,
    });
  }
  /** The command ran again while the question is open. */
  activate() {
    if (this.answer) this.send({ type: 'activate' });
  }
  /** Final at once: the next question does not wait for this process to end. */
  close() {
    this.child.stdin.end();
    this.end();
  }
  readonly check = () => {
    if (this.closed) throw new vscode.CancellationError();
  };
  private send(message: object) {
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  private async receive(result: QuestionResult) {
    try {
      await this.answer!(result, this.check);
      this.close();
    } catch (error) {
      if (this.closed) return;
      this.send({ type: 'error', message: error instanceof vscode.CancellationError
        ? t('The document or conversation changed. Select it again.', '문서나 대화가 바뀌었습니다. 다시 선택하세요.')
        : error instanceof Error ? error.message : String(error) });
    }
  }
  private end(failure?: string) {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
    if (failure) showFailure(new Error(`${t('The question window could not open.', '질문 창을 열지 못했습니다.')} ${failure}`));
  }
}
