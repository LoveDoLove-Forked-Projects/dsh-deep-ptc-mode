import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeChunks } from '../lib/native/model-adapter.mjs';
import { createNativeTurns } from '../lib/native/model-turn.mjs';
import { publicInput, allowChannel } from '../lib/native/model-input.mjs';
import { nativeDirectory, providerOf } from '../lib/native/model-directory.mjs';
import { modelState, foldModel, MODEL_EVENT } from '../lib/native/model-state.mjs';
import { codexElicitationResponse } from '../lib/group/codex-runner.mjs';
import { setTimeout as wait } from 'node:timers/promises';

const provider = providerOf('codex'),
  route = { provider, model: 'alpha' };
const msg = (id, text, kind = 'user') => ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] });
const collect = async iterable => {
  const out = [];
  for await (const item of iterable) out.push(item);
  return out;
};
const main = { id: 'main', header: { agentPreset: 'deep-ptc', id: 'main' } };
function harness(overrides = {}) {
  let state = modelState('main');
  const calls = [],
    history = [],
    closed = [],
    actions = [],
    approvals = [];
  const agent = { id: 'main', session: main };
  const task = { enabled: true, status: 'confirmed', version: 1 };
  const ws = { localAvailable: true, cwd: '/workspace' };
  const projection = {
    read: () => state,
    async record(session, row) {
      const data = { v: 1, sessionId: session.id, ...row };
      history.push(data);
      state = foldModel(state, { type: MODEL_EVENT, data });
    },
  };
  const policy = { mode: 'workspace-write' };
  const services = {
    agents: { get: id => (id === main.id ? agent : undefined) },
    sandboxPolicy: { resolve: () => policy },
    approval: {
      async request(input) {
        approvals.push(input);
        return 'allowed-once';
      },
    },
  };
  const ctx = { get: name => services[name] };
  agent.ctx = ctx;
  const api = {
    enabled: () => true,
    covers: s => s === main,
    manager: { workspaceInfoOf: () => ws, getPathDirs: () => [] },
  };
  const team = { service: { authority: () => ({ task, execution: { state: 'ready' } }), stateOf: () => ({}) } };
  const runnerFactory = (member, opts) => ({
    send: async (text, input) => {
      calls.push({ input, opts, member, text });
      input.onTool('read');
      input.onDelta('ok');
      return { text: 'ok', nativeSessionId: 'a-thread' };
    },
    stop() {
      actions.push('stop');
    },
    interrupt() {
      actions.push('interrupt');
    },
  });
  const settings = {
    ctx,
    api,
    team,
    journal: projection,
    directory: {
      exact: async () => ({
        cli: { path: '/usr/bin/codex' },
        member: 'codex',
        model: 'alpha',
        catalog: { permissions: [{ id: 'workspace-write' }] },
      }),
    },
    runnerFactory,
    connect: async () => true,
    bridgeFactory: async () => ({ close: async () => closed.push(true) }),
    ...overrides,
  };
  const turns = createNativeTurns(settings);
  const send = (messages, options = {}) =>
    turns.send({ ...route, sessionId: 'main', messages, ...options }, { text: () => {}, tool: () => {} });
  return { send, ctx, api, task, calls, ws, history, closed, turns, policy, actions, approvals };
}

test('only visible text is forwarded; runtime reminders, tool results and hidden reasoning are not dialogue', () => {
  const a = {
    role: 'assistant',
    id: 'a',
    source: { kind: 'model', provider: 'elsewhere' },
    content: [
      { type: 'thinking', text: 'secret' },
      { type: 'text', text: 'answer' },
      { type: 'tool-call', text: 'secret' },
    ],
  };
  const messages = [
    msg('1', 'first'),
    a,
    { role: 'tool', content: [{ type: 'text', text: 'secret' }] },
    msg('2', 'second'),
    msg('3', 'secret', 'time-context'),
  ];
  const result = publicInput(messages, route, undefined, true);
  assert.equal(result.request.text, 'second');
  assert.equal(result.history.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.deepEqual(publicInput(messages, route, undefined, false).history, []);
  assert.throws(
    () => publicInput([{ ...msg('4', 'look'), content: [{ type: 'image' }] }], route, undefined, true),
    /Attachments/
  );
  assert.throws(
    () => publicInput([msg('5', 'already answered'), a, msg('6', 'ignore', 'time-context')], route, undefined, true),
    /No new input/
  );
});

test('official handoff question is fail-closed and does not guess permission from typed text', async () => {
  let result;
  const ctx = { get: () => ({ ask: async req => ({ answers: [{ id: req.questions[0].id, ...result }] }) }) };
  result = { selected: ['只发送新消息'] };
  assert.equal(await allowChannel(ctx, {}, route, undefined, true), false);
  result = { selected: [], custom: '允许并附带当前会话的可见文字' };
  await assert.rejects(allowChannel(ctx, {}, route, undefined, true), /未获授权/);
});

test('one stream creates one text block without repeating the CLI result or re-dispatching native tools', async () => {
  const chunks = await collect(
    nativeChunks({}, async (_req, events) => {
      events.tool('edit');
      events.text('a');
      events.text('b');
      return 'abc';
    })
  );
  assert.equal(chunks.filter(c => c.type === 'block-start').length, 1);
  assert.equal(
    chunks
      .filter(c => c.type === 'text-delta')
      .map(c => c.text)
      .join(''),
    'abc'
  );
  assert.deepEqual(chunks.at(-2).block, { type: 'text', text: 'abc' });
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  await assert.rejects(
    collect(
      nativeChunks({}, async () => {
        throw new Error('stopped');
      })
    ),
    /stopped/
  );
});

test('native turns fence repeated sends and retain only the exact route thread', async () => {
  const h = harness();
  await h.send([msg('a', 'first')]);
  assert.equal(h.calls[0].input.settings.permission, 'workspace-write');
  assert.equal(h.closed.length, 1);
  await assert.rejects(h.send([msg('a', 'first')]), /No new input/);
  await h.send([msg('a', 'first'), msg('b', 'second')]);
  assert.equal(h.calls[1].opts.initialSessionId, 'a-thread');
  h.ws.cwd = '/next';
  await h.send([msg('a', 'first'), msg('c', 'third')]);
  assert.equal(h.calls[2].opts.initialSessionId, '');
  const child = h.history.reduce((state, data) => foldModel(state, { type: MODEL_EVENT, data }), modelState('fork'));
  assert.deepEqual(child.threads, {});
});

test('denied, unconfirmed, read-only, Plan and remote sessions cannot gain write permissions', async () => {
  const denied = harness({
    connect: async () => {
      throw Error('declined');
    },
  });
  await assert.rejects(denied.send([msg('1', 'go')]), /declined/);
  assert.equal(denied.calls.length, 0);
  for (const mode of ['task', 'read-only', 'plan']) {
    const h = harness();
    if (mode === 'task') h.task.status = 'pending';
    if (mode === 'read-only') h.policy.mode = 'read-only';
    if (mode === 'plan') {
      const get = h.ctx.get;
      h.ctx.get = k => (k === 'planMode' ? { get: () => ({ active: true }) } : get(k));
    }
    await h.send([msg('1', 'go')]);
    assert.equal(h.calls[0].input.settings.permission, 'read-only');
    assert.equal(await h.calls[0].opts.requestApproval({ kind: 'write' }).catch(() => 'reject'), 'reject');
    assert.equal(h.approvals.length, 0);
  }
  const remote = harness();
  remote.ws.localAvailable = false;
  await assert.rejects(remote.send([msg('1', 'go')]), /Local workspace/);
  assert.equal(remote.calls.length, 0);
});

function approvalHarness({ preset = 'danger-full-access', policy = 'never', answer, mode = 'danger-full-access' } = {}) {
  const prompts = [], decisions = [];
  const h = harness({
    runnerFactory: (_, options) => ({
      async send(_, { settings }) {
        assert.equal(settings.permission, 'workspace-write');
        decisions.push(await options.requestApproval({ kind: 'command', command: 'wsl.exe --version', cwd: '/workspace' }));
        return { text: 'done', nativeSessionId: 'thread' };
      },
    }),
  });
  h.policy.mode = mode;
  const original = h.ctx.get;
  const services = {
    permissionPresets: { current: () => preset },
    approval: { ...original('approval'), effectivePolicy: () => policy },
    userQuestions: { ask: async ({ questions: [q] }) => {
      prompts.push(q);
      return answer ? answer(q, h) : { answers: [{ id: q.id, selected: [q.intent.approve] }] };
    } },
  };
  h.ctx.get = name => services[name] ?? original(name);
  return { ...h, prompts, decisions, services };
}

test('full DSH access + never uses one blocking Codex decision per action, without widening the sandbox', async () => {
  const h = approvalHarness();
  await h.send([msg('1', 'run')]);
  await h.send([msg('2', 'again')]);
  assert.equal(h.approvals.length, 0);
  assert.deepEqual(h.decisions, ['once', 'once']);
  assert.notEqual(h.prompts[0].id, h.prompts[1].id);
  assert.equal(h.prompts[0].intent.kind, 'approval');
  assert.equal(h.prompts[0].intent.remember, undefined);
  assert.match(h.prompts[0].detail, /wsl\.exe --version/);
});

test('native approval refuses custom, stale and declined answers, and rechecks authority after waiting', async () => {
  for (const answer of [
    () => undefined,
    q => ({ answers: [{ id: q.id, selected: [q.intent.reject] }] }),
    q => ({ answers: [{ id: q.id, selected: [], custom: q.intent.approve }] }),
    q => ({ answers: [{ id: 'old', selected: [q.intent.approve] }] }),
  ]) {
    const h = approvalHarness({ answer });
    await h.send([msg('1', 'run')]);
    assert.deepEqual(h.decisions, ['reject']);
    assert.equal(h.approvals.length, 0);
  }
  const h = approvalHarness({ answer(q, state) {
    state.policy.mode = 'workspace-write';
    return { answers: [{ id: q.id, selected: [q.intent.approve] }] };
  } });
  await assert.rejects(h.send([msg('1', 'run')]), /authorization changed/);
  assert.deepEqual(h.decisions, []);
});

test('ordinary DSH approval, Auto and restricted never policies are not replaced with questions', async () => {
  for (const options of [{ policy: 'ask' }, { mode: 'workspace-write' }, { preset: 'auto' }, { preset: 'custom' }]) {
    const h = approvalHarness(options);
    h.services.approval.request = async () => 'rejected';
    await h.send([msg('1', 'run')]);
    assert.equal(h.prompts.length, 0);
    assert.deepEqual(h.decisions, ['reject']);
  }
});

test('preset-scoped plan mode follows each native turn, including a resumed thread', async () => {
  const h = harness();
  let active = true;
  const get = h.ctx.get;
  h.ctx.get = key => key === 'agentPresets' ? { serviceFor: (_, name) => name === 'planMode' && { get: () => ({ active }) } } : get(key);
  await h.send([msg('1', 'inspect')]);
  assert.equal(h.calls[0].input.settings.permission, 'read-only');
  assert.equal(JSON.parse(h.calls[0].text).planMode, true);
  assert.doesNotMatch(h.calls[0].opts.systemPrompt, /action:"file"/);
  active = false;
  await h.send([msg('1', 'inspect'), msg('2', 'run')]);
  assert.equal(h.calls[1].opts.initialSessionId, 'a-thread');
  assert.equal(h.calls[1].input.settings.permission, 'workspace-write');
  assert.equal(JSON.parse(h.calls[1].text).planMode, false);
});

test('unknown outcomes cannot be retried and concurrent native turns cannot overlap', async () => {
  const h = harness({
    runnerFactory: () => ({
      async send() {
        await wait(15);
        throw Error('lost connection');
      },
    }),
  });
  const prior = h.send([msg('1', 'test')]);
  await assert.rejects(h.send([msg('2', 'second')]), /already running/);
  await assert.rejects(prior, /lost connection/);
  await assert.rejects(h.send([msg('3', 'third')]), /outcome unknown/);
  assert.equal(h.closed.length, 1);
});

test('abort interrupts a live runner, revokes its bridge, and records cancellation', async () => {
  const ac = new AbortController();
  let running = false,
    interrupted = 0;
  const h = harness({
    runnerFactory: () => ({
      async send(_, { signal }) {
        running = true;
        await wait(5000, undefined, { signal });
      },
      interrupt() {
        interrupted++;
      },
      stop() {},
    }),
  });
  const pending = h.send([msg('1', 'test')], { signal: ac.signal });
  await wait(5);
  assert.ok(running);
  ac.abort();
  await assert.rejects(pending, /abort/i);
  assert.equal(interrupted, 1);
  assert.equal(h.closed.length, 1);
  assert.equal(h.history.at(-1).op, 'stopped');
});

test('OpenCode cannot use Plan as a strict sandbox or launch on a remote workspace', async () => {
  const h = harness();
  const options = { provider: 'deep-group-opencode', model: 'local/test' };
  h.policy.mode = 'read-only';
  await assert.rejects(h.send([msg('1', 'test')], options), /严格只读/);
  h.policy.mode = 'workspace-write';
  h.ws.localAvailable = false;
  await assert.rejects(h.send([msg('2', 'test')], options), /Local workspace/);
  assert.equal(h.calls.length, 0);
});

test('#118 polling the DSH catalog never relaunches Windows probes after two minutes, refresh retries', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let runs = 0;
  const directory = nativeDirectory({
    manager: { loadClis: async () => [{ id: 'codex', available: true, path: 'codex' }], getPathDirs: () => [] },
    enabled: () => true,
    probeOptions: async () => ({ available: ++runs > 1, models: [{ id: 'a' }] }),
  });
  for (const count of [1, 2]) {
    await directory.list(provider);
    t.mock.timers.tick(180000);
    assert.equal((await directory.list(provider)).length, count - 1);
    assert.equal(runs, count);
    directory.reset();
  }
  directory.dispose();
});

test('catalog discovery de-duplicates entries, but dispatch rechecks exact local capabilities', async () => {
  const models = [
    { id: 'a', name: 'first' },
    { id: 'a', name: 'second' },
  ];
  const directory = nativeDirectory({
    manager: { loadClis: async () => [{ id: 'codex', available: true, path: 'codex' }], getPathDirs: () => [] },
    enabled: () => true,
    probeOptions: async () => ({ available: true, models }),
  });
  assert.deepEqual(
    (await directory.list(provider)).map(row => row.id),
    ['a']
  );
  await assert.rejects(directory.exact({ provider, model: 'b' }), /unavailable/);
  await assert.rejects(directory.exact({ provider, model: 'a', reasoningEffort: 'high' }), /reasoning effort/);
  directory.dispose();
});

test('native Codex MCP permissions never authorize unrelated servers or peer dispatch', () => {
  const request = (serverName, tool_name) =>
    codexElicitationResponse(
      { serverName, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name, tool_params: { op: 'host.task' } } },
      'native-plan'
    );
  assert.equal(request('deep_group', 'deep_group_team').action, 'accept');
  assert.equal(request('other', 'deep_group_team').action, 'decline');
  assert.equal(request('deep_group', 'deep_group_delegate_task').action, 'decline');
});
