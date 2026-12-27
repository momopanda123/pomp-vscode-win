import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function setupTasks(area) {
  const first = join(area, 'first', '.vscode');
  const second = join(area, 'second', '.vscode');
  await Promise.all([mkdir(first), mkdir(second)]);
  const task = (label, group, exit) => ({ label, group, type: 'process', command: process.env.ComSpec,
    args: ['/d', '/c', `exit /b ${exit}`], problemMatcher: [], presentation: { reveal: 'never', close: true } });
  await Promise.all([
    writeFile(join(first, 'tasks.json'), JSON.stringify({ version: '2.0.0', tasks: [
      task('Compile JS', undefined, 0), task('Compile native', 'build', 0), task('Compile web', 'build', 0), task('Test web', 'test', 7)
    ] })),
    writeFile(join(second, 'tasks.json'), JSON.stringify({ version: '2.0.0', tasks: [
      task('Compile JS', 'build', 9), task('Other folder', 'test', 0)
    ] })),
    writeFile(join(first, 'settings.json'), JSON.stringify({ '[javascript]': { 'pomp.buildTask': 'Compile JS' } })),
    writeFile(join(area, 'first', 'sample.js'), 'const n = 1;\n'),
    writeFile(join(area, 'first', 'sample.txt'), 'sample\n')
  ]);
}

export async function checkTasks(vscode, api, first) {
  const source = new vscode.CancellationTokenSource();
  const call = (method, params) => api.host.handlers.get(`vscode/${method}`)(params, source.token);
  const show = file => vscode.window.showTextDocument(vscode.Uri.file(join(first, file)));
  try {
    await show('sample.js');
    const catalog = await call('tasks.list', {});
    assert.equal(catalog.build.configured, 'Compile JS');
    assert.ok(catalog.build.tasks.some(task => task.project.endsWith(': Compile JS')));
    assert.equal(catalog.test.tasks.length, 1);
    const target = catalog.test.tasks[0].project;
    assert.ok(target.endsWith(': Test web'));
    await assert.rejects(call('tasks.resolve', { operation: 'test', target: 'task:Other folder' }), /No matching/);
    const build = await call('tasks.resolve', { operation: 'build' });
    assert.ok(build.task.endsWith(': Compile JS'));
    const incompatible = await call('build.run', { signature: build.signature, configuration: 'Release' });
    assert.equal(incompatible.succeeded, false);
    assert.match(incompatible.error, /configuration/i);
    const compiled = await call('build.run', { signature: build.signature });
    assert.equal(compiled.succeeded, true, JSON.stringify(compiled));
    const test = await call('tasks.resolve', { operation: 'test', target });
    const failed = await call('tests.run', { target, signature: test.signature });
    assert.equal(failed.exitCode, 7, JSON.stringify(failed));
    assert.equal(failed.succeeded, false);
    await show('sample.txt');
    await assert.rejects(call('tasks.resolve', { operation: 'build' }), /Ambiguous/);
    const stale = await call('tests.run', { target, signature: test.signature });
    assert.ok(stale.error && stale.exitCode === undefined);
    source.cancel();
    await assert.rejects(call('tasks.resolve', { operation: 'test' }), vscode.CancellationError);
  } finally {
    source.dispose();
  }
}
