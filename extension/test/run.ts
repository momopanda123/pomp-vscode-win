import { runTests } from '@vscode/test-electron';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function main() {
  const area = await mkdtemp(join(tmpdir(), 'pomp-vscode-'));
  const folder = join(area, 'project');
  try {
    await mkdir(folder);
    await runTests({ extensionDevelopmentPath: resolve(__dirname, '../..'), extensionTestsPath: join(__dirname, 'suite/index.js'),
      launchArgs: ['--user-data-dir', join(area,'user'), '--extensions-dir', join(area,'extensions'), '--disable-extensions',
        '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', folder] });
  } finally { await rm(area, { recursive: true, force: true, maxRetries: 3 }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
