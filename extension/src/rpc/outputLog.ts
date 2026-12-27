import * as vscode from 'vscode';
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_BYTES = 2 * 1024 * 1024;

/**
 * The POMP output channel in the line format of the Visual Studio extension, and the same lines in a file that rolls over at 2 MB.
 * `append` is for build output: it goes to the channel as it is.
 */
export class OutputLog implements vscode.OutputChannel {
  readonly name: string;
  private pending = '';
  private writing = false;

  constructor(private readonly channel: vscode.OutputChannel, private readonly file: string) {
    this.name = channel.name;
  }
  write(level: string, text: string) {
    const now = new Date();
    const line = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')} [${level}] ${text}`;
    this.channel.appendLine(line);
    this.pending += line + '\r\n';
    if (!this.writing) void this.flush();
  }
  private async flush() {
    this.writing = true;
    while (this.pending) {
      const text = this.pending;
      this.pending = '';
      try {
        await mkdir(dirname(this.file), { recursive: true });
        const size = await stat(this.file).then(info => info.size, () => 0);
        // Another window can have the file open: keep appending then.
        if (size > MAX_BYTES) await rename(this.file, this.file.replace(/(\.\w+)$/, '.1$1')).catch(() => {});
        await appendFile(this.file, text);
      } catch { /* A full or locked disk must not disturb the work that is being logged. */ }
    }
    this.writing = false;
  }
  appendLine(text: string) { this.write('INFO', text); }
  append(text: string) { this.channel.append(text); }
  replace(text: string) { this.channel.replace(text); }
  clear() { this.channel.clear(); }
  show(column?: vscode.ViewColumn | boolean, preserveFocus?: boolean) {
    this.channel.show(typeof column === 'boolean' ? column : preserveFocus);
  }
  hide() { this.channel.hide(); }
  dispose() { this.channel.dispose(); }
}
