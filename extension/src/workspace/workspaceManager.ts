import * as vscode from 'vscode';
import { join } from 'node:path';
import { t } from '../language';
import { contains, localPath, samePath, workspacePath } from './paths';

/** Why this window cannot run POMP yet. */
export type Obstacle = 'restricted' | 'unsupported' | 'choose' | 'open';

export class WorkspaceManager {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onChange = this.changed.event;
  private readonly status = vscode.window.createStatusBarItem('pomp.root', vscode.StatusBarAlignment.Left, 10);
  private readonly storage: string;
  private selected?: vscode.WorkspaceFolder;
  /** Which of POMP's own folders a window without a folder works in. */
  private fallback: number;
  private epoch = 1;
  private state = '';
  private engine?: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.storage = join(context.globalStorageUri.fsPath, 'data');
    this.fallback = context.workspaceState.get<number>('pomp.fallback', 0);
    context.subscriptions.push(this.status, this.changed,
      vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('pomp.language')) this.stateLabel(this.engine); }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.update()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.update()));
    this.status.name = 'POMP';
    this.update();
  }

  private get folders() {
    return (vscode.workspace.workspaceFolders ?? []).filter(folder =>
      folder.uri.scheme === 'file' && !folder.uri.authority && localPath(folder.uri.fsPath));
  }
  get generation() { return this.epoch; }
  /** Undefined while the window has no folder open and POMP works in a folder of its own. */
  get folder() { return this.selected; }
  get root() {
    if (this.selected) return this.selected.uri.fsPath;
    return vscode.workspace.workspaceFolders?.length ? '' : join(this.storage, this.fallback ? `workspace-${this.fallback + 1}` : 'workspace');
  }
  get obstacle(): Obstacle | undefined {
    if (!vscode.workspace.isTrusted) return 'restricted';
    if (vscode.env.remoteName || process.platform !== 'win32' || process.arch !== 'x64') return 'unsupported';
    if (!this.root) return this.folders.length ? 'choose' : 'open';
  }
  get notice() {
    switch (this.obstacle) {
      case 'restricted': return t('Restricted Mode: trust this workspace to start POMP.', '제한 모드: POMP를 시작하려면 작업 영역을 신뢰하세요.');
      case 'unsupported': return t('POMP requires a local Windows x64 window.', 'POMP는 로컬 Windows x64 창이 필요합니다.');
      case 'choose': return t('Choose a POMP workspace folder.', 'POMP 작업 영역 폴더를 선택하세요.');
      case 'open': return t('Open a local folder to use POMP.', 'POMP를 사용하려면 로컬 폴더를 여세요.');
      default: return '';
    }
  }
  get available() { return !this.obstacle; }
  get params() {
    return { workspaceRoot: this.root || null, workspaceRoots: this.selected ? this.folders.map(f => f.uri.fsPath) : [this.root].filter(Boolean),
      rootGeneration: this.epoch, isTrusted: vscode.workspace.isTrusted };
  }
  private update(preferred?: string) {
    const folders = this.folders;
    const find = (path = '') => folders.find(f => samePath(f.uri.fsPath, path));
    this.selected = folders.length === 1 ? folders[0]
      : find(preferred) ?? find(this.selected?.uri.fsPath) ?? find(this.context.workspaceState.get<string>('pomp.root'));
    // Folders that come and go beside the selected one do not concern the running conversations.
    const next = JSON.stringify([this.root, vscode.workspace.isTrusted]);
    if (next === this.state) return this.stateLabel(this.engine);
    if (this.state) this.epoch++;
    this.state = next;
    this.stateLabel();
    this.changed.fire();
  }
  /** Another window without a folder has this one's: takes the next. False when a real folder is open. */
  nextFallback() {
    if (vscode.workspace.workspaceFolders?.length || this.fallback >= 20) return false;
    this.fallback++;
    this.epoch++;
    this.state = JSON.stringify([this.root, vscode.workspace.isTrusted]);
    void this.context.workspaceState.update('pomp.fallback', this.fallback);
    return true;
  }
  stateLabel(engine?: string) {
    this.engine = engine;
    // The view says everything else. Only a choice between folders, or a reason not to run, needs a place of its own.
    if (!this.notice && this.folders.length < 2) return this.status.hide();
    this.status.command = vscode.workspace.isTrusted ? 'pomp.selectWorkspaceRoot' : 'workbench.trust.manage';
    const label = !vscode.workspace.isTrusted ? t('Restricted Mode', '제한 모드') :
      this.selected?.name ?? t('Select Folder', '폴더 선택');
    this.status.text = `$(root-folder) POMP: ${label}`;
    this.status.tooltip = this.notice || [this.root, this.engineLabel(engine)].filter(Boolean).join('\n');
    this.status.show();
  }
  private engineLabel(engine?: string) {
    switch (engine) {
      case 'stopped': return t('Stopped', '중지됨');
      case 'starting': return t('Starting', '시작 중');
      case 'handshaking': return t('Connecting', '연결 중');
      case 'running': return t('Connected', '연결됨');
      case 'reconnecting': return t('Reconnecting', '재연결 중');
      case 'failed': return t('Failed', '연결 실패');
      case 'stopping': return t('Stopping', '종료 중');
      case 'locked': return t('Workspace locked', '작업 영역 잠김');
      default: return engine;
    }
  }
  async select() {
    if (!vscode.workspace.isTrusted) return vscode.commands.executeCommand('workbench.trust.manage');
    const folders = this.folders;
    if (!folders.length) return vscode.commands.executeCommand('workbench.action.files.openFolder');
    const pick = await vscode.window.showQuickPick(folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath })),
      { title: t('POMP: Select Workspace Folder', 'POMP: 작업 영역 폴더 선택'), matchOnDescription: true });
    if (pick) {
      this.update(pick.description);
      await this.context.workspaceState.update('pomp.root', this.root);
    }
  }
  owns(uri: vscode.Uri) {
    return this.available && uri.scheme === 'file' && !uri.authority && contains(this.root, uri.fsPath);
  }
  path(value: string, openDocument = false) {
    if (!this.available) throw new Error(this.notice);
    return workspacePath(this.root, value, openDocument);
  }
}
