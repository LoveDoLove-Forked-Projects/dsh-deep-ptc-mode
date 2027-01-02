import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createCliRunner, MCP_SERVER_PATH } from '../lib/group/cli-runners.mjs';
import { probeCliOptions, resolveEffectiveSettings } from '../lib/group/cli-options.mjs';
import { createGroupCatalog } from '../lib/group/group-catalog.mjs';
import { createGroupManager } from '../lib/group/group-manager.mjs';
import { blankGroup, foldGroup, GROUP_EVENT } from '../lib/group/group-state.mjs';
import { nativeDirectory } from '../lib/native/model-directory.mjs';
import { executionSettings } from '../lib/native/model-turn.mjs';

const cli = { id: 'opencode', available: true, path: 'fake-opencode.exe' };
const cwd = process.cwd();
const provider = 'deep-group-opencode';
const opts = { cli, cwd, sessionId: 'local', env: { DEEP_GROUP_TOKEN: 'stale', PATH: 'test' },
  bridge: { url: 'http://127.0.0.1:1', issue: (id, member) => id + '-' + member + '-key' } };
const model = 'local/org/model';
const settings = { model, effort: 'high', permission: 'plan' };
const choice = (id, currentValue, values) => ({
  id, currentValue, category: id === 'effort' ? 'thought_level' : id,
  options: values.map(value => ({ value, name: value })),
});

// Simulate the ACP messages exchanged with OpenCode 1.x and 2.x, not a model endpoint.
function fixture({ prompt, loadSession = true, confirm = true, hang, modes = ['build', 'plan'] } = {}) {
  const calls = [], processes = [];
  function spawn(cmd, argv, options) {
    assert.equal(cmd, cli.path);
    assert.deepEqual(argv, ['acp']);
    assert.equal(options.windowsHide, true);
    assert.equal(options.env.DEEP_GROUP_TOKEN, undefined);
    const p = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
      kill() { this.exitCode = 0; this.killed = true; this.emit('close', 0); },
    });
    processes.push({ p, options });
    p.stdin.on('end', () => p.emit('close', 0));
    const emit = message => p.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const update = (sessionUpdate, fields, sessionId = 'native') =>
      emit({ method: 'session/update', params: { sessionId, update: { sessionUpdate, ...fields } } });
    const values = { model: 'local/default', mode: modes[0], effort: 'default' };
    function config() {
      return { configOptions: [
        choice('mode', values.mode, modes),
        choice('model', values.model, ['local/default', model]),
        ...(values.model === model ? [choice('effort', values.effort, ['default', 'high'])] : []),
      ] };
    }
    p.stdin.on('data', buf => {
      const row = JSON.parse(buf);
      calls.push(row);
      const reply = result => emit({ id: row.id, result });
      const { method, params } = row;
      if (method === hang) return;
      if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession } });
      if (method === 'session/new') reply({ ...config(), sessionId: 'native' });
      if (method === 'session/load') {
        update('agent_message_chunk', { content: { type: 'text', text: 'old' } });
        reply(config());
      }
      if (method === 'session/set_config_option') {
        if (confirm) values[params.configId] = params.value;
        reply(config());
      }
      if (method === 'session/prompt') prompt?.({ values, update, reply, emit, row });
    });
    return p;
  }
  return { spawn, calls, processes };
}

test('OpenCode probes in memory without a bridge, discloses only known variants and never submits a prompt', async () => {
  const f = fixture();
  const catalog = await probeCliOptions('opencode', { ...opts, spawn: f.spawn, model });
  assert.equal(catalog.source, 'opencode-acp');
  assert.equal(f.processes[0].options.env.OPENCODE_DB, ':memory:');
  assert.deepEqual(f.calls[1].params, { cwd, mcpServers: [] });
  assert.equal(f.calls.length, 3);
  assert.equal(catalog.defaultModel, 'local/default');
  assert.deepEqual(catalog.models.map(m => m.efforts.map(e => e.id)), [[], ['default', 'high']]);
  assert.deepEqual(catalog.permissions.map(p => p.id), ['build', 'plan']);
  const route = { member: 'opencode', catalog, model, effort: 'high' };
  assert.deepEqual(executionSettings(route, false), settings);
  assert.equal(executionSettings(route, true).permission, 'build');
  assert.throws(() => resolveEffectiveSettings('opencode', { model: 'removed' }, catalog), /unavailable/);
  assert.throws(() => resolveEffectiveSettings('opencode', settings, { ...catalog, permissions: [{ id: 'build' }] }), /unavailable/);
  assert.throws(() => executionSettings({ ...route, catalog: { ...catalog, permissions: [] } }, false), /Missing/);
  assert.equal((await probeCliOptions('opencode', { ...opts, spawn: fixture({ modes: [] }).spawn })).permissionBlocked, true);
  const hung = fixture({ hang: 'initialize' });
  const failure = await probeCliOptions('opencode', { ...opts, spawn: hung.spawn, timeoutMs: 10 });
  assert.equal(failure.available, false);
  assert.equal(hung.processes[0].p.killed, true);
});

test('OpenCode uses only the catalog snapshot, rechecks the exact workspace and separates advanced chat selections', async () => {
  const f = fixture();
  const probeOptions = (member, args) => probeCliOptions(member, { ...args, spawn: f.spawn });
  const directory = nativeDirectory({
    manager: { loadClis: async () => [cli], getPathDirs: () => [] }, enabled: () => true, probeOptions,
  });
  assert.equal((await directory.list(provider)).length, 2);
  assert.equal(f.processes.length, 1);
  const [first, second] = await Promise.all([directory.resolve(provider, model), directory.resolve(provider, model)]);
  assert.deepEqual(first, second);
  assert.equal(first.reasoning, undefined);
  assert.equal(f.processes.length, 1);
  await directory.exact({ provider, model, reasoningEffort: 'high' }, undefined, cwd);
  assert.equal(f.processes[1].options.cwd, cwd);
  await assert.rejects(directory.exact({ provider, model, reasoningEffort: 'removed' }, undefined, cwd), /effort/);
  directory.dispose();
  const group = createGroupCatalog({ detect: () => [cli], customPaths: () => ({}), probeOptions,
    workspaceOf: () => cwd, onChange() {} });
  const a = { id: 'a' }, b = { id: 'b' };
  const before = await group.loadCatalog('opencode', { session: a });
  const after = await group.loadCatalog('opencode', { session: a, model });
  assert.equal(before.models[1].efforts.length, 0);
  assert.equal(after.models[1].efforts.length, 2);
  await group.loadCatalog('opencode', { session: b });
  assert.equal(group.catalogOf(a, 'opencode'), after);
});

test('OpenCode resumes by ID with scoped MCP and streams only current public assistant text and tool names', async () => {
  const f = fixture({ prompt({ values, update, reply }) {
    assert.deepEqual(values, { model, mode: 'plan', effort: 'high' });
    const content = { type: 'text', text: 'other' };
    update('agent_thought_chunk', { content });
    update('agent_message_chunk', { content }, 'another');
    update('agent_message_chunk', { content, _meta: { 'opencode/child-session': { id: 'child' } } });
    update('tool_call', { title: 'deep_group_deep_group_team' });
    for (const text of ['回', '复']) update('agent_message_chunk', { content: { type: 'text', text } });
    reply({ stopReason: 'end_turn' });
  } });
  const runner = createCliRunner('opencode', { ...opts, spawn: f.spawn, initialSettings: settings });
  const deltas = [], tools = [];
  for (const text of ['first prompt','second prompt']) {
    const result = await runner.send(text, { deltaText: 'status', onDelta: (d, all) => deltas.push(all), onTool: t => tools.push(t) });
    assert.equal(result.text, '回复');
    assert.equal(result.nativeSessionId, 'native');
    assert.equal(result.interrupted, false);
  }
  assert.deepEqual(deltas, ['回','回复','回','回复']);
  assert.deepEqual(tools, ['deep_group_deep_group_team','deep_group_deep_group_team']);
  assert.equal(f.calls.filter(r => r.method === 'session/new').length, 1);
  const load = f.calls.find(r => r.method === 'session/load').params;
  assert.equal(load.sessionId, 'native');
  assert.equal(load.cwd, cwd);
  assert.deepEqual(load.mcpServers[0].args, [MCP_SERVER_PATH]);
  assert.equal(load.mcpServers[0].env.find(e => e.name === 'DEEP_GROUP_TOKEN').value, 'local-opencode-key');
  assert.equal(f.processes[1].options.env.OPENCODE_DB, undefined);
  assert.match(f.calls.at(-1).params.prompt[0].text, /status[\s\S]+second prompt/);
  runner.stop();
});

test('OpenCode never upgrades a confirmation to permanent access or lets Plan approve', async () => {
  for (const [permission, answer, expected] of [
    ['build','once','yes'], ['plan','once',undefined], ['build','session',undefined], ['build','reject',undefined],
  ]) {
    let asked = 0;
    const f = fixture({ prompt({ emit, reply }) {
      emit({ id: 5, method: 'session/request_permission', params: {
        sessionId: 'native', toolCall: { title: 'edit file', rawInput: { path: 'example' } },
        options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'yes' }],
      } });
      setImmediate(() => reply({ stopReason: 'end_turn' }));
    } });
    const runner = createCliRunner('opencode', { ...opts, spawn: f.spawn,
      requestApproval: details => { asked++; assert.match(details.reason, /example/); return answer; } });
    await runner.send('hello', { settings: { ...settings, permission } });
    assert.equal(asked, permission === 'plan' ? 0 : 1);
    const { outcome } = f.calls.find(r => r.id === 5).result;
    assert.deepEqual(outcome, expected ? { outcome: 'selected', optionId: 'yes' } : { outcome: 'cancelled' });
  }
});

test('OpenCode rejects unavailable routes and resume failures before forwarding any input', async () => {
  for (const overrides of [{ confirm: false }, { loadSession: false }, { modes: ['build'] }]) {
    const f = fixture(overrides);
    const runner = createCliRunner('opencode', { ...opts, spawn: f.spawn, initialSessionId: 'native' });
    await assert.rejects(runner.send('hello', { settings, signal: AbortSignal.timeout(1000) }), /confirm|恢复|不可用/);
    assert.ok(!f.calls.some(r => ['session/new', 'session/prompt'].includes(r.method)));
  }
});

test('OpenCode cancels an active prompt and can interrupt before session initialization', async () => {
  for (const early of [false, true]) {
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const f = fixture({ hang: early ? 'initialize' : 'session/prompt' });
    const runner = createCliRunner('opencode', { ...opts, spawn: f.spawn });
    const result = runner.send('hello', { settings, onTurnReady: ready, signal: AbortSignal.timeout(1500) });
    if (!early) await started;
    runner.interrupt();
    assert.equal((await result).interrupted, true);
    assert.equal(f.processes[0].p.killed, true);
    assert.equal(f.calls.filter(r => r.method === 'session/cancel').length, early ? 0 : 1);
  }
});

test('a pending ACP permission receives exactly one cancellation even if the user later replies', async () => {
  const pending = Promise.withResolvers(), asking = Promise.withResolvers();
  let finish;
  const f = fixture({ prompt({ emit, reply, update }) {
    finish = reply;
    update('tool_call', { toolCallId: 'one', title: 'Edit the fixture', kind: 'edit' });
    emit({ id: 9, method: 'session/request_permission', params: {
      sessionId: 'native', toolCall: { toolCallId: 'one' }, options: [{ kind: 'allow_once', optionId: 'yes' }],
    } });
  } });
  const runner = createCliRunner('opencode', { ...opts, spawn: f.spawn, requestApproval(details) {
    asking.resolve(details);
    return pending.promise;
  } });
  const result = runner.send('test', { settings: { ...settings, permission: 'build' } });
  assert.match((await asking.promise).reason, /Edit the fixture/);
  runner.interrupt();
  finish({ stopReason: 'cancelled' });
  assert.equal((await result).interrupted, true);
  pending.resolve('once');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls.filter(c => c.id === 9).map(c => c.result.outcome), [{ outcome: 'cancelled' }]);
  assert.equal(f.processes[0].p.killed, undefined);
});

test('advanced chat expires approvals after a crash and does not carry a native thread across CLI paths', async t => {
  const session = { id: 'main', cwd };
  let state = blankGroup(), seq = 0, path = 'first.exe';
  const started = [], asking = Promise.withResolvers(), crash = Promise.withResolvers();
  const manager = createGroupManager({
    ctx: { get: name => name === 'agents' ? { get: () => ({ session }) } : undefined },
    store: {
      read: () => state,
      append: (_, data) => { state = foldGroup(state, { type: GROUP_EVENT, data, seq: ++seq }); },
    },
    detect: () => [{ ...cli, path }],
    startBridge: async () => ({ ...opts.bridge, close() {} }),
    runnerFactory: (_, options) => {
      started.push([options.cli.path, options.initialSessionId]);
      return {
        stop() {},
        async send(text) {
          if (text === 'ask') {
            void options.requestApproval({ kind: 'permissions', reason: 'check files' });
            asking.resolve();
            await crash.promise;
            throw Error('connection lost');
          }
          return { text: 'ok', nativeSessionId: 'thread-' + path };
        },
      };
    },
  });
  t.after(() => manager.dispose());
  const send = text => manager.sendToCli(session, 'opencode', text);
  await send('first');
  const failure = send('ask');
  await asking.promise;
  const card = state.cards.at(-1);
  assert.equal(card.status, 'pending_auth');
  await assert.rejects(manager.decideDelegation(session, card.id, 'session'), /once/);
  crash.resolve();
  await assert.rejects(failure, /connection lost/);
  assert.equal(state.cards.at(-1).status, 'cancelled');
  path = 'second.exe';
  manager.invalidateClis();
  await send('second');
  assert.deepEqual(started, [['first.exe', ''], ['second.exe', '']]);
  assert.equal(state.members.opencode.cliPath, path);
});

test('151 parallel DSH model resolutions cause one probe per snapshot, including reset', async () => {
  const models = Array.from({ length: 151 }, (_, i) => ({ id: 'local/' + i, effortsKnown: i === 0,
    efforts: i === 0 ? [{ id: 'low' }] : [] }));
  let calls = 0;
  const directory = nativeDirectory({
    manager: { loadClis: async () => [cli], getPathDirs: () => [] }, enabled: () => true,
    probeOptions: async (_, { model }) => {
      calls++;
      assert.equal(model, undefined);
      return { models, source: 'opencode-acp', available: true };
    },
  });
  for (const expected of [1, 1, 2]) {
    if (expected === 2) directory.reset();
    const list = await directory.list(provider);
    assert.equal(list.length, 151);
    const values = await Promise.all(list.map(row => directory.resolve(provider, row.id)));
    assert.equal(values.filter(v => v.reasoning).length, 1);
    assert.equal(calls, expected);
  }
  directory.dispose();
});

test('reset cancels an old native snapshot without poisoning its replacement', async () => {
  const pending = Promise.withResolvers();
  let count = 0;
  const d = nativeDirectory({
    manager: { loadClis: async () => [cli], getPathDirs: () => [] }, enabled: () => true,
    probeOptions: async (_, { signal }) => {
      if (++count === 1) {
        pending.resolve(signal);
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      return { models: [{ id: model }], source: 'opencode-acp', available: true };
    },
  });
  const old = d.list(provider);
  const signal = await pending.promise;
  d.reset();
  assert.ok(signal.aborted);
  const fresh = d.list(provider);
  assert.deepEqual(await old, []);
  assert.equal((await fresh)[0].id, model);
  assert.equal(count, 2);
  d.dispose();
});

test('OpenCode limits simultaneous processes until close, removes queued cancellations', async () => {
  const f = fixture();
  let active = 0, peak = 0;
  const spawn = (...args) => {
    const proc = f.spawn(...args);
    peak = Math.max(peak, ++active);
    proc.stdin.removeAllListeners('end');
    proc.stdin.on('end', () => setImmediate(() => { active--; proc.emit('close', 0); }));
    return proc;
  };
  const stop = new AbortController();
  const requests = Array.from({ length: 16 }, (_, i) =>
    probeCliOptions('opencode', { ...opts, spawn, signal: i === 9 ? stop.signal : undefined }));
  stop.abort();
  const results = await Promise.allSettled(requests);
  assert.equal(results[9].status, 'rejected');
  assert.equal(results.filter(r => r.value?.available).length, 15);
  assert.equal(f.processes.length, 15);
  assert.equal(peak, 2);
});

test('two options requests share one probe and cancelling one preserves the other', async () => {
  const pending = Promise.withResolvers(), done = Promise.withResolvers();
  let calls = 0;
  const group = createGroupCatalog({ detect: () => [cli], customPaths: () => ({}),
    probeOptions: async (_, { signal }) => { calls++; pending.resolve(signal); return done.promise; },
    workspaceOf: () => cwd, onChange() {} });
  const session = { id: 'shared' };
  const a = new AbortController(), b = new AbortController();
  const first = group.loadCatalog('opencode', { session, signal: a.signal, model });
  const second = group.loadCatalog('opencode', { session, signal: b.signal, model });
  const signal = await pending.promise;
  a.abort();
  await assert.rejects(first, /abort/i);
  assert.equal(signal.aborted, false);
  done.resolve({ available: true });
  assert.equal((await second).available, true);
  assert.equal(calls, 1);
});

test('closing a chat during shared CLI discovery and probing leaves the other session live', async () => {
  for (const phase of ['detect', 'options']) {
    const started = Promise.withResolvers(), ready = Promise.withResolvers();
    let probes = 0;
    const block = async (name, signal) => {
      if (phase !== name) return;
      started.resolve(signal);
      await ready.promise;
    };
    const group = createGroupCatalog({
      detect: async ({ signal }) => { await block('detect', signal); return [{ ...cli, id: 'codex' }]; },
      customPaths: () => ({}), workspaceOf: () => cwd, onChange() {},
      probeOptions: async (_, { signal }) => { probes++; await block('options', signal); return { available: true }; },
    });
    const first = group.loadCatalog('codex', { session: { id: 'one' } });
    const second = group.loadCatalog('codex', { session: { id: 'two' } });
    const signal = await started.promise;
    group.abortProbes('one');
    await assert.rejects(first, error => error === 'stopped');
    assert.equal(signal.aborted, false);
    ready.resolve();
    assert.equal((await second).available, true);
    assert.equal(probes, 1);
  }
});

test('an ACP pipe failure aborts the probe without leaking a slot or crashing the host', async () => {
  for (const stream of ['stdout', 'stderr', 'stdin']) {
    const f = fixture({ hang: 'initialize' });
    const result = await probeCliOptions('opencode', { ...opts, spawn(...args) {
      const child = f.spawn(...args);
      queueMicrotask(() => child[stream].emit('error', new Error('pipe failure')));
      return child;
    } });
    assert.equal(result.available, false);
    assert.match(result.error, /pipe failure/);
    assert.equal(f.processes[0].p.killed, true);
  }
});
