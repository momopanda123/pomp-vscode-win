// node extension/test/runTest.mjs (after packaging the host and compiling the extension)
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setupTasks } from './suite/tasks.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const area = await mkdtemp(join(tmpdir(), 'pomp-multi-root-'));
let unexpectedCall;
const server = createServer((request, response) => {
  if (request.url === '/v1/models') {
    response.writeHead(200, { 'content-type': 'application/json' });
    return response.end(JSON.stringify({ data: [{ id: 'test-model', context_length: 65536, max_output_tokens: 4096 }] }));
  }
  if (request.method === 'POST') unexpectedCall = request.url;
  response.writeHead(404).end();
});
try {
  const folders = ['first', 'second'].map(path => ({ path }));
  await Promise.all(folders.map(({ path }) => mkdir(join(area, path))));
  await Promise.all([setupTasks(area), mkdir(join(area, 'first', 'src'))]);
  await writeFile(join(area, 'first', 'src', 'bundle.spec'), 'project\n');
  const workspace = join(area, 'pomp.code-workspace');
  await writeFile(workspace, JSON.stringify({ folders, settings: { 'files.autoSave': 'off', 'workbench.startupEditor': 'none',
    'files.associations': { '**/src/BUILD': 'python', '*.unit': 'rust' }, 'pomp.projectFiles': { '**/bundle.spec': 'acme' }
  } }));
  const restricted = process.env.POMP_TEST_RESTRICTED === '1';
  const profile = join(area, 'user', 'User');
  await mkdir(profile, { recursive: true });
  if (restricted) {
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ 'security.workspace.trust.startupPrompt': 'never' }));
  } else if (process.env.POMP_TEST_SETUP !== '1') {
    // Isolated profiles have no account. Supply only model discovery, never a completion.
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const store = join(profile, 'globalStorage', 'momopanda123.pomp-vscode-win', 'data', 'credentials');
    await mkdir(store, { recursive: true });
    await writeFile(join(store, 'local-models.json'), JSON.stringify({ version: 1, servers: [
      { id: 'local-proof', name: 'Loopback', address: `http://127.0.0.1:${server.address().port}/v1`, savedUtc: new Date().toISOString() }
    ] }));
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ 'pomp.model': 'local-proof/test-model' }));
  }
  // VS Code 1.95 requires the runner with CommonJS even when the suites are ES modules.
  const extensionTestsPath = join(area, 'runner.cjs');
  const suite = new URL('./suite/index.mjs', import.meta.url).href;
  await writeFile(extensionTestsPath, `exports.run = async () => (await import(${JSON.stringify(suite)})).run();\n`);
  // Point at an isolated CLI installation to exercise its packaged files with the same test-only API.
  const extensionDevelopmentPath = process.env.POMP_TEST_EXTENSION_PATH ?? fileURLToPath(new URL('../', import.meta.url));
  const launchArgs = [workspace, '--user-data-dir', join(area, 'user'), '--extensions-dir', join(area, 'extensions'),
    '--disable-extensions', '--disable-telemetry', '--new-window'];
  const extensionTestsEnv = { OMP_SKIP_SETUP: '1', PI_AUTO_QA: '0', PI_AUTO_QA_PUSH: '0' };
  const version = process.env.VSCODE_TEST_VERSION;
  const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE_PATH ?? await downloadAndUnzipVSCode(version);
  if (restricted) {
    // runTests unconditionally adds --disable-workspace-trust, so invoke the same test entry point without it.
    const child = spawn(vscodeExecutablePath, [...launchArgs, '--disable-updates', '--skip-welcome', '--skip-release-notes',
      `--extensionDevelopmentPath=${extensionDevelopmentPath}`, `--extensionTestsPath=${extensionTestsPath}`],
      { stdio: 'inherit', env: { ...process.env, ...extensionTestsEnv } });
    const [code, signal] = await once(child, 'close');
    if (code !== 0) throw new Error(`Restricted Mode tests exited: ${code ?? signal}`);
  } else {
    await runTests({ vscodeExecutablePath, extensionDevelopmentPath, extensionTestsPath, launchArgs, extensionTestsEnv });
  }
  if (unexpectedCall) throw new Error(`Draft or navigation unexpectedly invoked the model: ${unexpectedCall}`);
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(area, { recursive: true, force: true, maxRetries: 5 });
}
