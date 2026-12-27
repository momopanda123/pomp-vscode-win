// node --test tests/host-engine-e2e.mjs (Windows x64, after build/build.ps1)
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { findOmpEngine } from './lib/omp-engine.mjs';

const bundle = fileURLToPath(new URL('../extension/bundled', import.meta.url));
const executable = join(bundle, 'host', 'Pomp.VSCode.Host.exe');
const {version: extensionVersion} = JSON.parse(await readFile(new URL('../extension/package.json', import.meta.url), 'utf8'));
// The user's own omp, handed to the host through pomp.ompExecutablePath. enginesOf() matches omp.exe, not a .cmd shim.
const engine = findOmpEngine();
const hash = text => createHash('sha256').update(text.replace(/\r\n?/g, '\n')).digest('hex');

// Query only this host's children. PowerShell startup and WMI enumeration have their own deadline;
// stop() measures the actual host exit before this probe, with a separate five-second limit.
async function enginesOf(pid) {
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Property ProcessId -Filter "Name='omp.exe' AND ParentProcessId=${pid}" | Select-Object -ExpandProperty ProcessId`],
  { windowsHide: true, timeout: 60_000 });
  return stdout.trim() ? stdout.trim().split(/\s+/).map(Number).sort((a, b) => a - b) : [];
}

// Real OpenAI streaming transport; the test decides when a pending stream ends, not a sleep.
function loopback(script, fail) {
  let serial = 0;
  return createServer(async (req, res) => {
    try {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'test-model', context_length: 65536, max_output_tokens: 4096 }] }));
      }
      if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
      req.setEncoding('utf8');
      let body = '';
      for await (const part of req) body += part;
      const { messages, tools, model } = JSON.parse(body);
      const id = `proof-${++serial}`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
        id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }]
      })}\n\n`);
      const finish = reason => { chunk({}, reason); res.end('data: [DONE]\n\n'); };
      const text = content => { chunk({ role: 'assistant', content }); finish('stop'); };
      if (!tools?.length) return text('Local test'); // Auxiliary title generation, not a chat turn.
      assert.equal(model, 'test-model');
      const step = script.shift();
      assert.ok(step, 'Unexpected inference request');
      const call = (name, args) => {
        assert.ok(tools.some(tool => tool.function?.name === name), `Missing model tool: ${name}`);
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `tool-${serial}`, type: 'function',
          function: { name, arguments: JSON.stringify(args) } }] });
        finish('tool_calls');
      };
      step({ messages, chunk, text, finish, call, res });
    } catch (error) { fail(error); res.destroy(); }
  });
}

async function fixture(t) {
  assert.ok((await stat(bundle)).isDirectory());
  assert.ok((await stat(executable)).isFile());
  assert.match(engine, /[\\/]omp\.exe$/i, 'Set POMP_TEST_ENGINE to an omp.exe');
  const temp = await mkdtemp(join(tmpdir(), 'pomp-host-'));
  const root = join(temp, 'workspace');
  const dataDirectory = join(temp, 'globalStorage', 'data');
  const profileDirectory = join(temp, 'globalStorage', 'profile');
  const env = { OMP_SKIP_SETUP: '1', PI_AUTO_QA: '0', PI_AUTO_QA_PUSH: '0' };
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, { HOME: profileDirectory, USERPROFILE: profileDirectory, APPDATA: join(temp, 'roaming'),
    LOCALAPPDATA: join(temp, 'local'), TEMP: temp, TMP: temp });
  const script = [], hosts = [];
  const server = loopback(script, error => hosts.at(-1).fail(error));
  t.after(async () => {
    for (const host of hosts) {
      if (!host.closed) { host.child.kill(); await host.exit; }
      if (host.parent?.exitCode === null) host.parent.kill();
    }
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  await Promise.all([root, profileDirectory, env.APPDATA, env.LOCALAPPDATA, join(dataDirectory, 'credentials')]
    .map(dir => mkdir(dir, { recursive: true })));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await writeFile(join(dataDirectory, 'credentials', 'local-models.json'), JSON.stringify({ version: 1, servers: [
    { id: 'local-proof', name: 'Loopback', address: `http://127.0.0.1:${server.address().port}/v1`, savedUtc: new Date().toISOString() }
  ] }));
  // Disable only the optional plan questionnaire. Host file-write permission must still be requested.
  await writeFile(join(dataDirectory, 'questions.enabled'), 'false');
  return { temp, root, script, env, start({ monitorParent = false, extensionDirectory = bundle, isTrusted = true, buffer } = {}) {
    const host = new Host(root, env, monitorParent, buffer);
    hosts.push(host);
    host.initialized = host.call('host/initialize', {
      protocolVersion: 1, extensionVersion, vscodeVersion: '1.100.0', extensionDirectory, dataDirectory, profileDirectory,
      workspaceRoot: root, workspaceRoots: [root], isTrusted, capabilities: ['editor', 'buffers', 'diagnostics', 'workTargets', 'inline'],
      settings: { ompExecutablePath: engine, model: 'local-proof/test-model', approvalMode: 'alwaysAsk', verifyAfterEdits: false, includeEditorContextByDefault: false }
    });
    return host;
  } };
}

class Host {
  frames = [];
  changed = new EventEmitter();
  sequence = 0;
  generation = 1;
  stderr = '';
  engineStarts = [];

  constructor(root, env, monitorParent, buffer) {
    this.root = root;
    this.buffer = buffer;
    // Keep stdin open on the host while this independent liveness handle disappears.
    if (monitorParent) this.parent = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    this.started = performance.now();
    const child = this.child = spawn(executable, ['--parent-pid', String(this.parent?.pid ?? process.pid)],
      { cwd: dirname(executable), env, windowsHide: true, stdio: 'pipe' });
    child.stderr.setEncoding('utf8').on('data', part => { this.stderr = (this.stderr + part).slice(-3000); });
    child.once('error', error => this.fail(error));
    child.stdin.once('error', error => this.fail(error));
    this.exit = new Promise(resolve => child.once('close', (code, signal) => {
      this.closed = { code, signal };
      this.changed.emit('data');
      resolve(this.closed);
    }));
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      try { this.receive(JSON.parse(line)); } catch (error) { this.fail(error); }
    });
  }

  fail(error) { this.failure ??= error; this.changed.emit('data'); }
  write(packet) { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n'); }
  receive({ jsonrpc, method, params, id, result, error }) {
    assert.equal(jsonrpc, '2.0');
    if (!method) this.frames.push({ type: 'rpc', payload: { id, result, error } });
    else if (id !== undefined) {
      if (params.rootGeneration !== this.generation) return this.write({ id, error: { code: -32801, message: 'Stale workspace.' } });
      return this.write({ id, result: this.reverse(method, params) });
    } else if (method === 'ui/postMessage') this.frames.push(params.message);
    else if (method === 'ui/postReplay') {
      for (const frame of params.frames) this.frames.push({ ...frame, replay: true });
    } else if (method === 'host/status') this.frames.push({ type: method, payload: params });
    else if (method === 'host/log') {
      // Ignore one-shot `omp --version` probes from host/engineVersion and background version checks.
      const launch = /^Started omp: .* --mode rpc-ui .* \(pid (\d+)\)$/.exec(params.message);
      if (launch) this.engineStarts.push(Number(launch[1]));
    }
    this.changed.emit('data');
  }

  reverse(method, params) {
    const doc = this.buffer;
    switch (method) {
      case 'vscode/solution.getInfo': return { name: 'workspace', rootDirectory: this.root, projects: [] };
      case 'vscode/languages.sources': return { files: [], limited: false };
      case 'vscode/solution.query': case 'vscode/diagnostics.read': return [];
      case 'vscode/editor.getOpenDocuments': return doc ? [{ path: doc.path, uri: doc.uri, documentVersion: doc.version, isActive: true, isDirty: true }] : [];
      case 'vscode/editor.getActiveDocument': return doc ? { path: doc.path, uri: doc.uri, documentVersion: doc.version,
        language: 'plaintext', lineCount: 2, caretLine: 1, caretColumn: 1, isDirty: true } : null;
      case 'vscode/buffers.read':
        assert.equal(params.path, doc.path);
        doc.reads++;
        return { path: doc.path, uri: doc.uri, documentId: doc.id, editorEpoch: doc.epoch, documentVersion: doc.version,
          rootGeneration: this.generation, text: doc.text, contentHash: hash(doc.text), languageId: 'plaintext', isOpenInEditor: true, isDirty: true, lineEnding: '\r\n' };
      case 'vscode/buffers.applyEdits': {
        doc.applies++;
        assert.equal(params.path, doc.path);
        assert.equal(params.uri, doc.uri);
        assert.equal(params.expectedDocumentId, doc.id);
        assert.equal(params.expectedEditorEpoch, doc.epoch);
        assert.equal(params.expectedDocumentVersion, doc.version);
        assert.equal(params.expectedRootGeneration, this.generation);
        assert.equal(params.expectedWorkspaceRoot, this.root);
        assert.equal(params.expectedContentHash, hash(doc.text));
        assert.deepEqual(params.edits, [{ startLine: 1, endLine: 1, newLines: [doc.proposal] }]);
        const text = doc.text.replace(/^[^\r\n]*/, params.edits[0].newLines[0]);
        assert.equal(params.expectedResultContentHash, hash(text));
        doc.text = text;
        return { applied: true, stale: false, newDocumentVersion: ++doc.version, newContentHash: hash(text) };
      }
      default: assert.fail(`Unexpected reverse RPC: ${method}`);
    }
  }

  async wait(from, type, match = () => true) {
    const signal = AbortSignal.timeout(100_000); // The host gives an engine 90 s to start.
    for (;;) {
      if (this.failure) throw this.failure;
      while (from < this.frames.length) {
        const frame = this.frames[from++];
        if (frame.type === type && match(frame.payload)) return frame.payload;
        if (frame.type === 'error' || frame.type === 'bridge/state' && frame.payload.state === 'failed' ||
            frame.type === 'chat/turnEnd' && frame.payload.status === 'error') assert.fail(JSON.stringify(frame));
      }
      const diagnostic = () => `Waiting for ${type}: ${this.frames.slice(-14).map(f => f.type).join(', ')}\n${this.stderr}`;
      if (this.closed) assert.fail(`Host exited ${JSON.stringify(this.closed)}. ${diagnostic()}`);
      try { await once(this.changed, 'data', { signal }); }
      catch (error) { if (!signal.aborted) throw error; assert.fail(diagnostic()); }
    }
  }

  async call(method, params = {}) {
    const id = ++this.sequence, from = this.frames.length;
    this.write({ id, method, params: { rootGeneration: this.generation, ...params } });
    const { result, error } = await this.wait(from, 'rpc', reply => reply.id === id);
    if (error) throw Object.assign(new Error(`${method}: ${error.message}`), { code: error.code });
    return result;
  }
  async workspace(isTrusted) {
    this.generation++;
    return this.call('host/setWorkspace', { workspaceRoot: this.root, workspaceRoots: [this.root], isTrusted });
  }
  async ui(type, payload = {}) {
    const result = await this.call('host/uiMessage', { message: { type, payload } });
    assert.equal(result.accepted, true, `Rejected ${type}`);
  }
  async attach() {
    const from = this.frames.length;
    assert.equal((await this.call('host/uiAttached', { attached: true })).ok, true);
    await this.ui('ui/ready');
    await this.wait(from, 'host/hello');
    const info = await this.wait(from, 'session/info', p => p.sessionId && p.recoveryStatus === 'ready');
    if (this.sessionId) assert.equal(info.sessionId, this.sessionId);
    this.sessionId = info.sessionId;
    return from;
  }
  async detach() {
    assert.equal((await this.call('host/uiAttached', { attached: false })).ok, true);
    assert.equal((await this.call('host/uiMessage', { message: { type: 'ui/ready' } })).accepted, false);
  }
  async begin(text) {
    const from = this.frames.length, clientMessageId = `client-${from}`;
    await this.ui('chat/send', { sessionId: this.sessionId, text, clientMessageId, includeEditorContext: false });
    const started = await this.wait(from, 'chat/turnStarted', p => p.clientMessageId === clientMessageId || p.text === text);
    assert.equal(started.text, text);
    return { from, promptId: started.promptId };
  }
  async end({ from, promptId }, status = 'completed') {
    const ended = await this.wait(from, 'chat/turnEnd', p => p.promptId === promptId);
    assert.equal(ended.status, status, JSON.stringify(ended));
    return this.frames.slice(from).filter(f => f.type === 'chat/assistantDelta' && f.payload.kind === 'text').map(f => f.payload.delta).join('');
  }
  async running() {
    await this.wait(0, 'host/status', p => p.engineState === 'running' && p.rootGeneration === this.generation);
    const pids = await enginesOf(this.child.pid);
    assert.ok(pids.length && this.engineStarts.some(pid => pids.includes(pid)), `No live engine: ${this.stderr}`);
    return pids;
  }
  async refused() {
    await assert.rejects(this.call('host/command', { command: 'restartEngine' }), { code: -32002 });
    assert.equal((await this.call('host/uiMessage', { message: { type: 'chat/send', payload: { text: 'blocked' } } })).accepted, false);
    assert.deepEqual(this.engineStarts, []);
    assert.deepEqual(await enginesOf(this.child.pid), []);
  }
  async stop(mode = 'shutdown') {
    const start = performance.now();
    if (mode === 'stdin') this.child.stdin.end();
    else if (mode === 'parent') this.parent.stdin.end();
    else assert.equal((await this.call('host/shutdown')).ok, true);
    let deadline;
    try {
      const exit = await Promise.race([this.exit, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`Host did not exit on ${mode}: ${this.stderr}`)), 5000);
      })]);
      assert.deepEqual(exit, { code: 0, signal: null }, this.stderr);
      if (mode !== 'shutdown') assert.ok(performance.now() - start < 5000, `Slow ${mode} teardown`);
    } finally { clearTimeout(deadline); }
    if (this.failure) throw this.failure;
    assert.deepEqual(await enginesOf(this.child.pid), [], `Orphaned omp.exe after ${mode}`);
  }
}

test('History exchange refuses an active writer without changing either conversation', async t => {
  const f = await fixture(t);
  const host = f.start();
  assert.equal((await host.initialized).singleWriterLockAcquired, true);
  const local = join(f.root, '.pomp', 'local');
  const before = await readdir(local);
  await assert.rejects(promisify(execFile)(executable, ['--sync-history', f.root, join(f.temp, 'globalStorage', 'data')],
    { windowsHide: true, timeout: 10000 }), error => error.code === 2 && /Another POMP window|다른 창의 POMP/.test(error.stderr));
  assert.deepEqual(await readdir(local), before);
});

test('Stage 0: external omp, telemetry and zero orphans on shutdown, EOF or parent loss', async t => {
  const f = await fixture(t);
  const host = f.start();
  const init = await host.initialized;
  const startupMs = performance.now() - host.started;
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.hostVersion, extensionVersion);
  assert.equal(init.pid, host.child.pid);
  assert.equal(init.singleWriterLockAcquired, true, init.lockWarning);
  const sent = performance.now();
  const ping = await host.call('host/ping', { echo: 'stage-0' });
  const pingMs = performance.now() - sent;
  assert.equal(ping.echo, 'stage-0');
  assert.equal(ping.pid, host.child.pid);
  assert.ok(Number.isSafeInteger(ping.workingSetBytes) && ping.workingSetBytes > 0);
  t.diagnostic(`startup-to-initialize ${startupMs.toFixed(1)} ms; ping RTT ${pingMs.toFixed(1)} ms; workingSetBytes ${ping.workingSetBytes}`);
  const version = await host.call('host/engineVersion');
  assert.equal(version.found, true, version.error);
  assert.equal(version.path.toLowerCase(), engine.toLowerCase());
  assert.equal(version.source, 'settings');
  assert.deepEqual(host.engineStarts, [], 'The engine starts with the chat page, not with the window.');
  await host.attach();
  await host.running();
  const starts = host.engineStarts.length;
  for (const verifyAfterEdits of [false, true]) {
    assert.equal((await host.call('host/updateSettings', { settings: { verifyAfterEdits } })).restarted, true);
  }
  assert.equal(host.engineStarts.length, starts, 'A launch setting waits for further changes.');
  while (host.engineStarts.length === starts) await once(host.changed, 'data', { signal: AbortSignal.timeout(30_000) });
  await new Promise(done => setTimeout(done, 1500));
  assert.equal(host.engineStarts.length, starts + 1, 'Changes in quick succession restart once.');
  await host.stop();

  for (const mode of ['stdin', 'parent']) {
    const abrupt = f.start({ monitorParent: mode === 'parent' });
    assert.equal((await abrupt.initialized).singleWriterLockAcquired, true);
    await abrupt.attach();
    await abrupt.running();
    await abrupt.stop(mode);
  }
});

test('editor prefill, knowledge draft and scoped target stay with the current conversation', async t => {
  const f = await fixture(t);
  const filePath = join(f.root, 'worker.py');
  await writeFile(filePath, 'previous\n');
  const buffer = { path: filePath, uri: pathToFileURL(filePath).href, id: 'doc', epoch: 1, version: 2, reads: 0, text: '한글𠀀\r\nsecond' };
  const host = f.start({ buffer });
  await host.initialized;
  await host.attach();
  const { sessionId } = host;
  const command = (command, args = {}) => host.call('host/command', { command, args: { sessionId, ...args } });
  const snapshot = { filePath, selectedText: 'def work():\n    return 2', startLine: 1, endLine: 2 };
  const from = host.frames.length;
  assert.equal((await command('addToKnowledge', snapshot)).ok, true);
  const draft = await host.wait(from, 'knowledge/draft');
  assert.equal(draft.text, snapshot.selectedText);
  assert.equal(draft.path, 'worker.py');
  const range = { startLine: 0, startColumn: 0, endLine: 1, endColumn: 0, label: 'selection',
    fingerprint: createHash('sha256').update('한글𠀀\r\n').digest('hex') };
  const target = { path: filePath, kind: 'range', range, strict: true };
  const args = { text: 'Explain', send: true, readOnly: true, requestFiles: [target] };
  assert.equal((await command('editorRequest', args)).ok, true);
  const editor = await host.wait(from, 'composer/prefill', p => p.text === 'Explain');
  assert.deepEqual(editor.requestFiles?.[0]?.range, range, 'editor request must not expand to live editor context');
  assert.ok(editor.send && editor.readOnly && editor.requestFiles[0].strict && !editor.includeEditorContext && editor.sessionId === sessionId);
  const invalid = [
    { sessionId: 'old' }, { sessionId: null }, { requestFiles: [] }, { requestFiles: [{ path: filePath, kind: 'range' }] },
    { requestFiles: [{ ...target, range: { ...range, endColumn: '0' } }] },
    { requestFiles: [{ ...target, range: { ...range, endLine: 0, endColumn: 3 } }] },
    { requestFiles: [{ ...target, range: { ...range, fingerprint: hash('한글𠀀\r\n') } }] },
    { requestFiles: [target, { path: join(f.temp, 'outside.cs') }] },
    { requestFiles: [{ ...target, projectPath: join(f.temp, 'outside.csproj') }] },
    { requestFiles: [{ path: filePath, kind: 'project' }] }, { requestFiles: [{ path: filePath, unknownRange: range }] },
    { requestFiles: Array(501).fill(target) }, { readOnly: 'false' }, { text: '한'.repeat(360000) },
    { editorSnapshot: { filePath, line: 1, column: 1, excerpt: 'other' } }, { text: '/plan scoped' }
  ];
  const hello = await host.wait(0, 'host/hello');
  assert.equal(hello.workTargets, true);
  assert.notEqual(hello.defaultStrictWorkScope, true);
  await assert.rejects(host.call('host/command', { command: 'editorRequest', rootGeneration: host.generation + 1, args: { ...args, sessionId } }), { code: -32001 });
  for (const patch of [{sessionId:'old'}, {requestFiles:[{path:filePath,kind:'symbol'}]},
      {requestFiles:[{...target,projectPath:join(f.temp,'outside.csproj')}]}, {requestFiles:Array(501).fill(target)}, {readOnly:1}]) {
    const payload = { ...args, sessionId, clientMessageId:'rejected', ...patch };
    assert.equal((await host.call('host/uiMessage', { message: { type:'chat/send', payload } })).accepted, false);
  }
  const rejectedFrom = host.frames.length;
  for (const patch of invalid) assert.equal((await command('editorRequest', { ...args, ...patch })).ok, false, Object.keys(patch).join());
  assert.ok(!host.frames.slice(rejectedFrom).some(f => f.type === 'composer/prefill'));
  assert.equal((await command('requestFiles', { requestFiles: [{ path: filePath }], pickTarget: true, text: 'Review', send: true })).ok, true);
  const scoped = await host.wait(from, 'composer/prefill', p => p.text === 'Review');
  assert.ok(scoped.pickTarget && !scoped.send && !scoped.includeEditorContext);
  assert.equal((await command('addContextFiles', { requestFiles: [target] })).ok, true);
  const appended = await host.wait(from, 'composer/prefill', p => p.appendRequestFiles);
  assert.ok(!appended.files && !appended.send && appended.requestFiles[0].strict);
  assert.equal((await command('addReferences', { requestFiles: [target, { path: filePath }] })).ok, true);
  const references = await host.wait(from, 'composer/prefill', p => p.referenceOrder === 'cf');
  assert.equal(references.codeReferences[0].text, '한글𠀀\r\n');
  assert.equal(references.codeReferences[0].endLine, 1);
  assert.ok(!references.requestFiles && references.files[0].fullPath === filePath);
  assert.equal((await command('editorRequest', { editorSnapshot: { filePath, line: 2, column: 1, excerpt: '2: second' }, text: 'Caret' })).ok, true);
  assert.match((await host.wait(from, 'composer/prefill', p => p.text === 'Caret')).editorSnapshot, /2: second/);
  const catalog = await command('promptCatalog');
  assert.ok(catalog.ok && Array.isArray(catalog.catalog.agents));
  assert.equal((await command('editorRequest', { ...args, partner: { kind: 'agent', id: 'missing', sessionId: 'other' } })).ok, false);
  assert.equal((await command('promptCatalog')).catalog.activeSessionId, catalog.catalog.activeSessionId);
  assert.equal(catalog.catalog.activeSessionId, sessionId);
  const active = catalog.catalog.agents.find(a => `${a.kind}\n${a.id}` === catalog.catalog.activeAgentKey);
  assert.ok(active, 'The current recipient must be selectable.');
  const destination = {kind: active.kind, id: active.id, sessionId};
  const result = await command('editorRequest', { ...args, send: false, text: 'Explicit destination', partner: destination });
  assert.equal(result.ok, true, result.error);
  assert.equal((await host.wait(from, 'composer/prefill', p => p.text === 'Explicit destination')).sessionId, sessionId);
  const settings = { model: 'local-proof/test-model', approvalMode: 'alwaysAsk', verifyAfterEdits: false,
    includeEditorContextByDefault: false };
  await host.call('host/updateSettings', { settings: { ...settings, defaultStrictWorkScope: true } });
  const afterSettings = host.frames.length;
  assert.equal((await command('requestFiles', { requestFiles: [{ path: filePath }, { ...target, strict: false }] })).ok, true);
  const strict = await host.wait(afterSettings, 'composer/prefill');
  assert.equal(strict.requestFiles[0].strict, true);
  assert.notEqual(strict.requestFiles[1].strict, true);
  assert.notEqual(scoped.requestFiles[0].strict, true);
  await host.stop();
});

test('code captions read the declarations of the sent text and explain an excerpt of the open document', async t => {
  const f = await fixture(t), filePath = join(f.root, 'caption.kt');
  const text = 'class A {\r\n  fun run() {\r\n  }\r\n}\r\n';
  await writeFile(filePath, text);
  const buffer = {path:filePath, uri:pathToFileURL(filePath).href, id:'caption-doc', epoch:1, version:1, text, reads:0};
  const host = f.start({buffer});
  await host.initialized;
  await host.attach();
  const scan = path => host.call('host/declarations', {filePath:join(f.root, path), languageId:'plaintext', text});
  const { declarations } = await scan('caption.kt');
  assert.deepEqual(declarations.map(d => [text.slice(d.start, d.start + 5), d.isType]), [['class', true], ['fun r', false]]);
  assert.equal(declarations[0].length, text.trimEnd().length);
  assert.equal((await scan('notes.txt')).declarations, undefined);
  const caption = () => host.call('host/inlineCaption', {sessionId:host.sessionId, filePath, uri:buffer.uri, documentId:buffer.id,
    documentVersion:1, languageId:'plaintext', exactText:'fun run() {\r\n  }', position:text.indexOf('fun')});
  assert.equal((await caption()).summary, 'Local test');
  buffer.version++;
  assert.ok((await caption()).error, 'A changed document must not be sent.');
  await host.stop();
});

test('Ultra can be selected as soon as the initial session becomes ready', async t => {
  const f = await fixture(t);
  const host = f.start();
  await host.initialized;
  const from = await host.attach();
  const requestId = 'select-initial-ultra';
  const worker = 'model:local-proof/test-model';
  await host.ui('session/mode', { requestId, sessionId: host.sessionId, mode: 'ultra', ultraWorkers: [{ worker }] });
  const result = await host.wait(from, 'session/modeResult', p => p.requestId === requestId);
  assert.ok(result.ok, result.error);
  await host.wait(from, 'session/info', p => p.sessionId === host.sessionId && p.mode?.mode === 'ultra' && p.mode.ultraWorker === worker);
  await host.wait(from, 'advisors/state', p => p.sessionId === host.sessionId && p.supported);
  await host.stop();
});

test('Stage 1: two streaming turns, mid-stream abort, retry and webview replay on the same engine', async t => {
  const f = await fixture(t);
  const host = f.start();
  await host.initialized;
  await host.attach();
  const original = await host.running();
  const prompts = ['First question', 'Follow-up question', 'Stop this reply', 'Retry the stopped request'];
  const answers = [];
  for (const [i, prompt] of prompts.entries()) {
    let stream;
    const prefix = `Answer ${i + 1} begins. `;
    f.script.push(reply => {
      const { messages } = reply;
      assert.ok(
        messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(prompt)),
        `Expected user prompt "${prompt}" in messages: ${JSON.stringify(messages.filter(m => m.role === 'user'))}`
      );
      if (i === 1) {
        assert.ok(messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes(prompts[0])));
        assert.ok(messages.some(m => m.role === 'assistant' && JSON.stringify(m.content).includes(answers[0])));
      }
      stream = reply;
      reply.chunk({ role: 'assistant', content: prefix });
    });
    const turn = await host.begin(prompt);
    await host.wait(turn.from, 'chat/assistantDelta', p => p.kind === 'text' && p.delta.length > 0);
    assert.ok(stream && !stream.res.writableEnded, 'Expected a delta while the model stream was still open');
    if (i === 2) {
      const requestId = 'cannot-switch-during-stream';
      await host.ui('session/mode', { requestId, sessionId: host.sessionId, mode: 'ultra' });
      const refusal = await host.wait(turn.from, 'session/modeResult', p => p.requestId === requestId);
      assert.equal(refusal.ok, false);
      assert.ok(refusal.error);
      // The webview's abort action is chat/stop; the host sends abort to omp.
      await host.ui('chat/stop', { sessionId: host.sessionId });
      await host.end(turn, 'aborted');
      if (!stream.res.destroyed) await once(stream.res, 'close', { signal: AbortSignal.timeout(5000) });
    } else {
      const suffix = '한글 complete.';
      stream.chunk({ content: suffix });
      stream.finish('stop');
      const answer = await host.end(turn);
      assert.equal(answer, prefix + suffix);
      answers.push(answer);
    }
  }
  await host.detach();
  const from = await host.attach();
  await host.wait(from, 'chat/replayEnd');
  const frames = host.frames.slice(from);
  assert.ok(frames.some(f => f.type === 'chat/replayBegin'));
  const replay = frames.filter(f => f.replay);
  assert.deepEqual(replay.filter(f => f.type === 'chat/turnStarted').map(f => f.payload.text), prompts);
  assert.deepEqual(replay.filter(f => f.type === 'chat/turnEnd').map(f => f.payload.status), ['completed', 'completed', 'aborted', 'completed']);
  const text = replay.filter(f => f.type === 'chat/assistantDelta').map(f => f.payload.delta).join('');
  for (const answer of answers) assert.ok(text.includes(answer), `Missing replayed answer: ${answer}`);
  assert.deepEqual(await enginesOf(host.child.pid), original);
  assert.deepEqual(host.engineStarts, original);
  await host.stop();
});

test('Stage 2: trust, VS coexistence, real hashline approval, denial, document and workspace staleness', async t => {
  const f = await fixture(t);
  const local = join(f.root, '.pomp', 'local');
  await mkdir(local, { recursive: true });
  await writeFile(join(local, '.gitignore'), '*\n'); // Shared project metadata already present in the VS workspace.
  const vsTabs = join(local, 'chat-tabs.json');
  const sentinel = JSON.stringify({ version: 1, tabs: [{ id: 'vs-only', title: 'Never touch this Visual Studio conversation' }] });
  await writeFile(vsTabs, sentinel);
  const before = await stat(vsTabs);
  const path = join(f.root, 'example.txt');
  await writeFile(path, 'disk only\r\n');
  const doc = { path, uri: pathToFileURL(path).href, id: 'unsaved-1', epoch: 4, version: 7, text: 'unsaved 한글\r\ntail\r\n', reads: 0, applies: 0 };
  const host = f.start({ isTrusted: false, buffer: doc });
  const init = await host.initialized;
  assert.equal(init.singleWriterLockAcquired, false);
  assert.equal((await host.call('host/ping')).engineState, 'untrusted');
  await host.refused();
  const restricted = await host.workspace(false);
  assert.equal(restricted.engineState, 'untrusted');
  assert.equal(restricted.singleWriterLockAcquired, false);
  await host.refused();
  assert.deepEqual((await readdir(local)).sort(), ['.gitignore', 'chat-tabs.json']);
  const trusted = await host.workspace(true);
  assert.equal(trusted.singleWriterLockAcquired, true, trusted.lockWarning);
  await host.attach();
  await host.running();

  for (const mode of ['apply', 'deny', 'version', 'generation']) {
    const { text, version, applies, reads } = doc;
    doc.proposal = `reviewed ${mode}`;
    f.script.push(({ call }) => call('read_buffer', { path: 'example.txt' }), ({ messages, call }) => {
      const result = JSON.stringify(messages.findLast(m => m.role === 'tool')?.content);
      assert.ok(result.includes(`1:${text.split('\r\n')[0]}`), result);
      const header = result.match(/\[example\.txt#[a-f0-9]{4}\]/i)?.[0];
      assert.ok(header, result);
      call('edit_buffer_hashline', { input: `${header}\nPUT 1.=1:\n+${doc.proposal}` });
    });
    if (mode !== 'generation') f.script.push(({ messages, text: answer }) => {
      const result = JSON.stringify(messages.findLast(m => m.role === 'tool')?.content);
      if (mode === 'apply') assert.match(result, /Applied editor-buffer edits/);
      if (mode === 'version') assert.match(result, /document changed after approval/i);
      answer('Finished.');
    });
    const turn = await host.begin(`Edit the open buffer: ${mode}`);
    let card = await host.wait(turn.from, 'permission/request');
    assert.equal(card.toolName, 'edit_buffer_hashline');
    assert.equal(card.kind, 'fileWrite');
    assert.ok(card.diff.includes(doc.proposal) && card.diff.includes(text.split('\r\n')[0]), card.diff);
    assert.ok(doc.reads >= reads + 2, 'Both read_buffer and diff preparation must read the live editor');
    assert.equal(doc.applies, applies);
    assert.equal(doc.text, text);
    if (mode === 'apply') {
      await host.detach();
      const restored = await host.wait(await host.attach(), 'permission/request');
      assert.equal(restored.diff, card.diff);
      card = restored;
    }
    const response = { requestId: card.requestId, decision: mode === 'deny' ? 'deny' : 'allow' };
    if (mode === 'version') doc.version++; // Edit then undo: identical hash must not refresh the approved version.
    if (mode === 'generation') {
      const oldGeneration = host.generation;
      assert.equal((await host.workspace(false)).engineState, 'untrusted');
      await assert.rejects(host.call('host/uiMessage', { rootGeneration: oldGeneration,
        message: { type: 'permission/respond', payload: response } }), { code: -32001 });
      assert.deepEqual(await enginesOf(host.child.pid), []);
    } else {
      await host.ui('permission/respond', response);
      await host.end(turn);
      const edited = await host.wait(turn.from, 'chat/toolEnd', p => p.toolName === 'edit_buffer_hashline');
      assert.equal(edited.isError, mode !== 'apply', edited.resultText);
      if (mode === 'version') assert.ok(doc.reads >= reads + 3, 'Approval did not re-read the version');
    }
    assert.equal(doc.applies, applies + Number(mode === 'apply'));
    assert.equal(doc.version, version + Number(mode === 'apply' || mode === 'version'));
    assert.equal(doc.text, mode === 'apply' ? `${doc.proposal}\r\ntail\r\n` : text);
    assert.equal(await readFile(path, 'utf8'), 'disk only\r\n');
    assert.equal(await readFile(vsTabs, 'utf8'), sentinel);
  }
  await host.stop();
  assert.deepEqual((await readdir(local)).sort(), ['.gitignore', 'chat-tabs.json', 'vscode']);
  const after = await stat(vsTabs);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(await readFile(vsTabs, 'utf8'), sentinel);
  const ownTabs = await readFile(join(local, 'vscode', 'chat-tabs.json'), 'utf8');
  assert.ok(!ownTabs.includes('vs-only'));
  assert.ok((await readdir(join(local, 'vscode', 'sessions'))).length > 0);
});
