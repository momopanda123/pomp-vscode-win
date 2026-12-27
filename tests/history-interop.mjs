// Windows x64: POMP_UPSTREAM_ROOT=<path-to-pomp> node --test tests/history-interop.mjs
// Only the optional interop run needs the original git checkout. No VS install or IDE process required.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findOmpEngine } from './lib/omp-engine.mjs';

const run = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url));
const { commit: revision, version: release } = JSON.parse(await readFile(join(repo, 'build/upstream.json'), 'utf8'));
const upstream = process.env.POMP_UPSTREAM_ROOT;
const probe = 'tests/history-interop';

// Export committed files only. Even obj, NuGet and MSBuild output for VS go to the disposable tree.
async function exportUpstream(temp) {
  const source = join(temp, 'upstream');
  await mkdir(source);
  const archive = join(temp, 'source.tar');
  await run('git', ['-C', resolve(upstream), 'archive', '-o', archive, revision, 'Directory.Build.props',
    'src/Pomp.Core', 'src/Pomp.Contracts', 'src/Pomp.WebUI/src/rpc-slash-fallbacks.json', 'src/Pomp.OmpExtension']);
  await run('tar', ['-xf', archive, '-C', source]);
  await mkdir(join(source, probe), { recursive: true });
  for (const file of ['HistoryInterop.csproj', 'Program.cs']) await copyFile(join(repo, probe, file), join(source, probe, file));
  return source;
}

async function build(source, artifacts) {
  try {
    await run('dotnet', ['build', join(source, probe, 'HistoryInterop.csproj'), '--artifacts-path', artifacts,
      '-p:NuGetAudit=false', `-p:Upstream=${source !== repo}`, '-v:q'], { windowsHide: true });
  } catch (error) { throw new Error(error.stdout || error.message, { cause: error }); }
  return join(artifacts, 'bin', 'HistoryInterop', 'debug', 'AgentRoles.dll');
}

// Only inference is synthetic. Capture the actual requests to verify the model gets the restored context.
function model(requests) {
  return createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'test-model', context_length: 65536, max_output_tokens: 4096 }] }));
    }
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    let body = '';
    req.setEncoding('utf8');
    for await (const part of req) body += part;
    const { messages, tools, model } = JSON.parse(body);
    const text = tools?.length ? `answer-${requests.push(messages)}` : 'Auxiliary title';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: 'proof', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }]
    })}\n\n`);
    chunk({ role: 'assistant', content: text }); chunk({}, 'stop'); res.end('data: [DONE]\n\n');
  });
}

async function host(source, temp, workspace, port, engine) {
  const code = source === repo;
  const profile = join(temp, code ? 'vscode' : 'vs');
  const data = join(profile, 'data');
  const dll = await build(source, join(profile, 'artifacts'));
  const env = { OMP_SKIP_SETUP: '1', PI_AUTO_QA: '0', PI_AUTO_QA_PUSH: '0', POMP_HOST: '1', POMP_DATA_DIR: data,
    POMP_LOCAL_MODELS: JSON.stringify([{ id: 'local-proof', name: 'Loopback', address: `http://127.0.0.1:${port}/v1` }]) };
  if (code) Object.assign(env, { POMP_HOST_KIND: 'vscode', POMP_LOCAL_SUBDIR: 'vscode' });
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'])
    if (process.env[key]) env[key] = process.env[key];
  for (const [key, dir] of Object.entries({ HOME: 'home', USERPROFILE: 'home', APPDATA: 'app', LOCALAPPDATA: 'local',
    OMP_AGENT_DIR: 'agent', PI_CODING_AGENT_DIR: 'agent', PI_NATIVE_CACHE_DIR: 'native', TMP: 'temp', TEMP: 'temp' })) {
    env[key] = join(profile, dir); await mkdir(env[key], { recursive: true });
  }
  await mkdir(data);
  await writeFile(join(data, 'config.yml'), 'tools:\n  commands: false\n');
  let serial = 0;
  const invoke = async (...args) => {
    const { stdout } = await run('dotnet', [dll, ...args], { cwd: workspace, windowsHide: true, timeout: 35000,
      env: { ...env, OMP_DAEMON_DIR: join(profile, `daemon-${++serial}`) } });
    return stdout.trim();
  };
  return { data, invoke,
    read: async () => JSON.parse(await invoke('read')),
    turn: async (action, ...args) => JSON.parse(await invoke(action, engine,
      join(source, 'src/Pomp.OmpExtension/extensions/local-models.ts'), ...args)) };
}

function transcript(messages) {
  return messages.filter(m => ['user', 'assistant'].includes(m.role)).map(m => {
    const text = m.text ?? (Array.isArray(m.content) ? m.content.map(b => b.text).join('') : m.content);
    return [m.role, text.replace(/^<system-reminder>.*?<\/system-reminder>\s*/s, '')];
  });
}

test(`POMP ${release} and VS Code continue the same native omp conversation in both directions`, {
  skip: !upstream && 'Set POMP_UPSTREAM_ROOT to the original POMP git checkout'
}, async t => {
  const engine = findOmpEngine();
  const temp = await mkdtemp(join(tmpdir(), 'pomp-interop-'));
  const workspace = join(temp, 'shared workspace');
  const requests = [], server = model(requests);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(workspace);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const attach = source => host(source, temp, workspace, server.address().port, engine);
  const hosts = await Promise.allSettled([attach(await exportUpstream(temp)), attach(repo)]);
  for (const host of hosts) if (host.status === 'rejected') throw host.reason;
  const [vs, code] = hosts.map(host => host.value);
  const exchange = () => code.invoke('exchange', vs.data);
  const title = '첫 대화 — Visual Studio';
  const first = await vs.turn('create', 'question-one', title);
  const other = join(dirname(dirname(first.path)), 'vscode', 'sessions', basename(first.path));
  const before = await readFile(first.path);
  assert.equal(before.indexOf(10), 255, 'expected the native 256-byte UTF-8 title slot');
  assert.equal(JSON.parse(before.subarray(0, 256)).title, title);
  await exchange();
  assert.deepEqual(await readFile(other), before);
  const expected = [['user', 'question-one'], ['assistant', 'answer-1']];
  async function check(host, path, expectedTitle) {
    const saved = await host.read();
    assert.equal(saved.id, first.id); assert.equal(saved.path, path); assert.equal(saved.title, expectedTitle);
    assert.deepEqual(transcript(saved.messages), expected);
  }
  await check(code, other, title);
  const second = await code.turn('resume', 'question-two', 'Continued in Code');
  assert.equal(second.id, first.id); assert.deepEqual(transcript(second.restored), expected);
  expected.push(['user', 'question-two']);
  assert.deepEqual(transcript(requests[1]), expected);
  expected.push(['assistant', 'answer-2']);
  const continued = await readFile(other);
  assert.deepEqual(continued.subarray(256, before.length), before.subarray(256), 'Continuation should only change the title and append');
  await assert.doesNotReject(exchange(), 'A one-sided native rename must not block continuation');
  await check(vs, first.path, 'Continued in Code');
  const third = await vs.turn('resume', 'question-three');
  assert.equal(third.id, first.id); assert.deepEqual(transcript(third.restored), expected);
  expected.push(['user', 'question-three']);
  assert.deepEqual(transcript(requests[2]), expected);
  expected.push(['assistant', 'answer-3']);
  await exchange();
  await check(code, other, 'Continued in Code');
  assert.equal(await exchange(), '0');
  await vs.invoke('rename', 'VS offline rename');
  assert.equal(await exchange(), '1', 'Only the renamed journal was synced to Code');
  await check(code, other, 'VS offline rename');
  await code.invoke('rename', 'Code offline rename');
  assert.equal(await exchange(), '1', 'Only the renamed journal was synced to VS');
  await check(vs, first.path, 'Code offline rename');
  const both = () => Promise.all([readFile(first.path), readFile(other)]);
  async function conflict() {
    const fork = await both();
    await assert.rejects(exchange(), error => error.code === 2 && /diverged/.test(error.stderr));
    assert.deepEqual(await both(), fork, 'Independent edits must survive a rejected exchange');
  }
  const common = await readFile(first.path);
  await vs.invoke('rename', 'Independent VS title');
  await code.invoke('rename', 'Independent Code title');
  await conflict();
  // Restore the shared journal before continuing both branches, so title differences cannot mask body conflicts.
  await Promise.all([first.path, other].map(path => writeFile(path, common)));
  await vs.turn('resume', 'independent-vs');
  await code.invoke('rename', 'Rename versus continuation');
  await conflict();
  await writeFile(other, common);
  await code.turn('resume', 'independent-code');
  await conflict();
});
