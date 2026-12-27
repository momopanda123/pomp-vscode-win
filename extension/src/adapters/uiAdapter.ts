import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';
import { PreviewPanels } from '../features/previewPanel';
import { t } from '../language';

interface Picker { initialDirectory?: string; title?: string; canSelectMany?: boolean; filters?: Record<string, string[]> }
async function pickFiles({ initialDirectory, title, canSelectMany = true, filters }: Picker) {
  const items = await vscode.window.showOpenDialog({ defaultUri: initialDirectory ? vscode.Uri.file(initialDirectory) : undefined,
    title: title ?? t('Attach files to the POMP message', 'POMP 메시지에 첨부할 파일'),
    canSelectFiles: true, canSelectFolders: false, canSelectMany, filters: filters ?? undefined });
  return (items ?? []).filter(uri => uri.scheme === 'file' && !uri.authority).map(uri => uri.fsPath);
}

export async function openExternal(url: string) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return { opened: false };
  const target = new URL(url);
  if (!target.hostname || target.username || target.password) return { opened: false };
  return { opened: await vscode.env.openExternal(vscode.Uri.parse(target.href, true)) };
}

export function registerUi(context: vscode.ExtensionContext, host: HostClient) {
  const previews = new PreviewPanels(context, host);
  host.on('vscode/ui.pickFiles', async (params: Picker) => ({ files: await pickFiles(params) }));
  host.on('vscode/ui.openExternal', ({ url }: { url: string }) => openExternal(url));
  host.on('vscode/ui.showPreview', ({ path }: { path: string }) => {
    previews.show(host.workspace.path(path));
    return { shown: true };
  });
}
