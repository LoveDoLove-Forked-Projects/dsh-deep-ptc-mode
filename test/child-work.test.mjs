import test from 'node:test';
import assert from 'node:assert/strict';
import { createTeamService } from '../lib/team/team-service.mjs';
import { blankTeam, foldTeam, TEAM_EVENT } from '../lib/team/team-state.mjs';
import { modelState, foldModel, MODEL_EVENT } from '../lib/native/model-state.mjs';
import { delegationPolicy } from '../lib/native/delegation-policy.mjs';
import { createWorkBoard } from '../lib/native/work-board.mjs';
import { installCollaboration } from '../lib/native/collaboration.mjs';

const a = { provider: 'dsh-local', model: 'one' },
  b = { provider: 'deep-group-codex', model: 'two' };
function harness() {
  const parent = { id: 's1', header: { id: 's1', agentPreset: 'deep-ptc' } },
    other = { ...parent, id: 's2' };
  const task = { status: 'confirmed', enabled: true, version: 1 };
  const execution = { state: 'ready' };
  const stores = new Map(),
    models = new Map(),
    events = [];
  const read = s => stores.get(s) ?? blankTeam();
  const service = createTeamService({
    readTask: () => task,
    readExecution: () => execution,
    store: {
      read,
      append: async (s, data) => {
        events.push(data);
        stores.set(s, foldTeam(read(s), { type: TEAM_EVENT, data }));
        return true;
      },
    },
  });
  const journal = {
    read: s => models.get(s) ?? modelState(s.id),
    record: async (s, data) =>
      models.set(s, foldModel(journal.read(s), { type: MODEL_EVENT, data: { ...data, v: 1, sessionId: s.id } })),
  };
  const agents = new Map(
    [parent, other].map(session => [session.id, { id: session.id, session, model: { current: () => a } }])
  );
  const configured = [a, b];
  const ws = { localAvailable: true, key: 'local:one' };
  const services = {
    agents,
    subagentModelSelection: { allowedRoutes: () => configured, defaultRoute: () => a },
    subagents: { maxActiveSubagents: 2, resolveMaxDepth: () => 1 },
    llm: {
      listProviders: () => [a, b].map(r => ({ id: r.provider, name: r.provider })),
      listModels: async p => [a, b].filter(r => r.provider === p).map(r => ({ id: r.model })),
    },
  };
  const handlers = {};
  const ctx = {
    get: name => services[name],
    on: (name, fn) => {
      handlers[name] = fn;
    },
    effect: fn => fn(),
  };
  const api = {
    enabled: () => true,
    covers: s => s === parent || s === other,
    manager: { workspaceInfoOf: () => ws },
    native: { turns: { stop() {}, active: () => false } },
  };
  const team = { service };
  const policy = delegationPolicy(ctx, api, journal);
  const board = createWorkBoard(ctx, api, team, policy);
  const config = (routes, extra = {}) =>
    policy.set(parent, {
      rev: policy.read(parent).rev,
      mode: 'selected',
      permission: 'consult',
      concurrency: 1,
      routes,
      ...extra,
    });
  const create = (key, extra = {}) =>
    board.create(parent, { opId: key, ...b, title: 'Test ' + key, summary: 'Test', acceptance: ['verify'], ...extra });
  return {
    api,
    ctx,
    journal,
    handlers,
    agents,
    task,
    services,
    ws,
    configured,
    execution,
    team,
    policy,
    board,
    config,
    create,
    parent,
    other,
    events,
  };
}

test('manual grants are session-only, an empty selection disables, and forks receive no grants', async () => {
  const h = harness(),
    { policy, parent, other } = h;
  assert.deepEqual(policy.routes(parent), [a]);
  await h.config([b]);
  assert.deepEqual(policy.routes(parent), [b]);
  assert.deepEqual(policy.routes(other), [a]);
  h.ws.key = 'local:changed';
  assert.equal(policy.read(parent).mode, 'off', 'a new binding has no inherited grants');
  h.ws.key = 'local:one';
  await assert.rejects(policy.set(parent, { rev: 0 }), /Stale/);
  await assert.rejects(h.config([{ ...b, model: 'not-real' }]), /DSH/);
  h.configured.pop();
  assert.deepEqual(policy.routes(parent), [b]);
  await h.config([]);
  assert.equal(policy.read(parent).mode, 'off');
  assert.throws(() => policy.permitted(parent, b, 'consult'), /not allowed/);
  const inherited = foldModel(modelState(other.id), {
    type: MODEL_EVENT,
    data: { v: 1, op: 'policy', sessionId: parent.id, policy: { rev: 1, mode: 'selected', routes: [b] } },
  });
  assert.equal(inherited.policy.mode, 'inherit');
});

test('an unrelated, disabled or invalid host list never pre-checks models or prevents manual CLI and API grants', async () => {
  for (const allowedRoutes of [() => [a], () => undefined, () => { throw Error('incomplete'); }]) {
    const h = harness();
    h.services.subagentModelSelection.allowedRoutes = allowedRoutes;
    const rows = async () => (await h.policy.directory(h.parent)).groups.flatMap(g => g.entries);
    assert.deepEqual((await rows()).map(m => [m.enabled, m.checked]), [[true, false], [true, false]]);
    await h.config([b]);
    assert.deepEqual(h.policy.routes(h.parent), [b]);
    assert.throws(() => h.policy.permitted(h.parent, a, 'consult'), /not allowed/);
    assert.equal(h.policy.allowed(h.other, b), false);
    await h.config([a, b]);
    assert.deepEqual(h.policy.routes(h.parent), [a, b]);
    assert.deepEqual((await rows()).map(m => m.checked), [true, true]);
    await assert.rejects(h.config([{ provider: b.provider, model: a.model }]), /unavailable/);
    h.ws.localAvailable = false;
    assert.deepEqual(h.policy.routes(h.parent), [a]);
    await assert.rejects(h.config([b]), /unavailable/);
  }
});

test('delivery, evidence, review and rework are versioned and dependencies require acceptance', async () => {
  const h = harness(),
    { parent, board } = h;
  await h.config([b]);
  const first = await h.create('first');
  const same = await h.create('first');
  assert.equal(same.duplicate, true);
  assert.equal(same.itemId, first.itemId);
  await assert.rejects(h.create('first', { title: 'changed' }), /different/);
  const dependent = await h.create('dependent', { dependsOn: [first.itemId] });
  const start = () => board.reserve(parent, dependent.itemId, 1, 'dep');
  await assert.rejects(start(), /upstream/);
  const row = () => board.itemOf(parent, first.itemId);
  await board.reserve(parent, first.itemId, 1, 'child');
  const act = (op, args = {}, childId = 'child') =>
    board.report(parent, op, { itemId: row().id, expectRev: row().rev, ...args }, { childId });
  const input = { opId: 'p1', done: 'parsed', next: 'validate', expectRev: row().rev };
  await act('progress', input);
  assert.equal((await act('progress', input)).duplicate, true);
  await assert.rejects(act('progress', { ...input, next: 'other' }), /different payload/);
  assert.equal(row().progress[0].done, 'parsed');
  await assert.rejects(act('review', { verdict: 'pass' }), /own work/);
  await assert.rejects(act('progress', { done: 'forged' }, 'someone-else'), /Stale child/);
  await assert.rejects(act('deliver', { summary: 'no evidence' }), /evidence/);
  const blocked = await act('block', { what: 'Need a baseline' });
  await assert.rejects(act('deliver', { summary: 'blocked', evidence: ['test'] }), /blocked/);
  await board.report(parent, 'unblock', {
    itemId: row().id,
    expectRev: row().rev,
    blockerId: blocked.blockerId,
    text: 'fixture supplied',
  });
  const one = await act('deliver', { summary: 'v1', evidence: ['first test'] });
  await board.phase(parent, row().id, 'child', 'settled');
  const review = (deliveryId, verdict) =>
    board.report(parent, 'review', {
      itemId: row().id,
      expectRev: row().rev,
      deliveryId,
      verdict,
      text: 'independent check',
    });
  await assert.rejects(start(), /upstream/);
  await review(one.deliveryId, 'changes');
  await board.reserve(parent, row().id, row().rev, 'next');
  await assert.rejects(act('progress', { done: 'late' }), /Stale/);
  const two = await act('deliver', { summary: 'v2', evidence: ['new result'] }, 'next');
  await board.phase(parent, row().id, 'next', 'settled');
  await assert.rejects(review(one.deliveryId, 'pass'), /current delivery/);
  await review(two.deliveryId, 'pass');
  h.task.version = 0;
  assert.equal(
    board.view(parent, first.itemId)[0].stale,
    false,
    'accepted receipts remain accepted after the main task closes'
  );
  h.task.version = 1;
  const started = await start();
  assert.equal(started.inputs[row().id], two.deliveryId);
  const replay = h.events.reduce((state, data) => foldTeam(state, { type: TEAM_EVENT, data }), blankTeam());
  assert.deepEqual(replay.items, board.items(parent));
  assert.equal(
    (
      await h.team.service.write(parent, h.team.service.actorFor(parent, 'dsh'), {
        op: 'item.close',
        itemId: started.id,
        expectRev: started.rev,
      })
    ).ok,
    false
  );
});

test('serialized dispatch reserves capacity, prevents stale permission, stale workspace and stale task starts', async () => {
  const h = harness(),
    { board, parent } = h;
  await h.config([b]);
  const [x, y] = await Promise.all([h.create('a'), h.create('b')]);
  const both = await Promise.allSettled([
    board.reserve(parent, x.itemId, x.rev, 'one'),
    board.reserve(parent, y.itemId, y.rev, 'two'),
  ]);
  assert.deepEqual(
    both.map(r => r.status),
    ['fulfilled', 'rejected']
  );
  await board.phase(parent, x.itemId, 'one', 'stopped');
  const start = () => board.reserve(parent, y.itemId, y.rev, 'three');
  h.execution.state = 'paused';
  await assert.rejects(start(), /paused/);
  h.execution.state = 'ready';
  h.ws.key = 'different';
  await assert.rejects(start(), /outdated/);
  h.ws.key = 'local:one';
  h.task.version++;
  await assert.rejects(start(), /outdated/);
  h.task.version--;
  await h.config([]);
  await assert.rejects(start(), /not allowed/);
});

test('a requested correction cannot repeatedly restart a child when the rework limit is zero', async () => {
  const h = harness(),
    { parent, board } = h;
  await h.config([b]);
  const created = await h.create('once', { maxRework: 0 });
  const item = await board.reserve(parent, created.itemId, created.rev, 'once');
  const result = await board.report(
    parent,
    'deliver',
    { itemId: item.id, expectRev: item.rev, summary: 'submitted', evidence: ['fixture'] },
    { childId: 'once' }
  );
  await board.phase(parent, item.id, 'once', 'settled');
  const review = await board.report(parent, 'review', {
    itemId: item.id,
    expectRev: result.rev,
    deliveryId: result.deliveryId,
    verdict: 'changes',
    text: 'need more',
  });
  await assert.rejects(board.reserve(parent, item.id, review.rev, 'retry'), /Rework limit/);
  const duplicate = await h.create('once', { maxRework: 0 });
  assert.equal(duplicate.duplicate, true);
  assert.equal(board.itemOf(parent, item.id).native.attempt, 1);
});

test('an isolated plan controller blocks write-capable children even after task confirmation', async () => {
  const h = harness();
  const agent = h.agents.get(h.parent.id);
  let active = true;
  h.services.sandboxPolicy = { resolve: () => ({ mode: 'workspace-write' }) };
  h.services.agentPresets = { serviceFor: (target, name) =>
    target === agent && name === 'planMode' ? { get: () => ({ active }) } : undefined };
  h.services.subagents.startActivation = async () => assert.fail('unexpected child activation');
  await h.config([b], { permission: 'execute' });
  const runtime = installCollaboration(h.ctx, h.api, h.team, h.journal);
  await assert.rejects(runtime.invoke(agent, 'work.delegate', {
    ...b, title: 'Apply', acceptance: ['test'], opId: 'plan', permission: 'execute',
  }), /write-capable child/);
  assert.equal(runtime.busy(h.parent), false);

  active = false;
  let signal;
  h.services.subagents.startActivation = async spec => {
    signal = spec.signal;
    let finish;
    return {
      childId: spec.childId, name: 'writer',
      result: new Promise(resolve => { finish = resolve; }),
      async dispose() { finish({ stopReason: 'aborted' }); },
    };
  };
  await runtime.invoke(agent, 'work.delegate', {
    ...b, title: 'Second', acceptance: ['test'], opId: 'write', permission: 'execute',
  });
  assert.equal(signal.aborted, false);
  active = true;
  h.handlers['session/event'](h.parent, { type: 'plan/mode', data: { active } });
  assert.equal(signal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.busy(h.parent), false);
});

test('a cancelled child cannot dispatch a grandchild, forge identity, or submit a stale result after revocation', async () => {
  const h = harness(),
    { ctx, api, team, journal, parent, agents } = h;
  const parentAgent = agents.get(parent.id);
  await h.config([b]);
  let finish,
    child,
    stops = 0;
  h.services.subagents.startActivation = async spec => {
    const childId = spec.childId;
    child = {
      id: childId,
      session: { id: childId, header: { origin: 'subagent', parentSession: parent.id } },
      model: { current: () => b },
    };
    agents.set(childId, child);
    return {
      childId,
      name: 'child',
      result: new Promise(r => {
        finish = r;
      }),
      async dispose() {
        stops++;
        finish({ stopReason: 'aborted' });
      },
    };
  };
  const runtime = installCollaboration(ctx, api, team, journal);
  const args = { ...b, title: 'One', acceptance: ['test it'], opId: 'owner' };
  const item = await runtime.invoke(parentAgent, 'work.delegate', args);
  await assert.rejects(runtime.invoke(child, 'work.delegate', { ...args, itemId: item.itemId }), /own work/);
  await assert.rejects(runtime.invoke(child, 'work.progress', { itemId: item.itemId, actor: 'dsh' }), /Identity/);
  assert.equal(h.handlers['tools/pre-execute']({ agent: child, name: 'edit' }, () => null).kind, 'deny');
  await runtime.command(parentAgent, {
    op: 'model-policy',
    sessionId: parent.id,
    mode: 'off',
    permission: 'consult',
    concurrency: 1,
    routes: [],
    rev: 1,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stops, 1);
  assert.equal(runtime.busy(parent), false);
  await assert.rejects(runtime.invoke(child, 'work.deliver', { itemId: item.itemId, summary: 'late' }), /Only a live/);
  assert.equal(runtime.board.itemOf(parent, item.itemId).deliveries.length, 0);
});

test('deep_group work.list returns JSON through all phases and failed resume does not consume a retry', async () => {
  const { groupToolDefinition } = await import('../lib/group/group-tool.mjs');
  const h = harness(), agent = h.agents.get(h.parent.id);
  await h.config([b]);
  const api = h.api.collaboration = installCollaboration(h.ctx, h.api, h.team, h.journal);
  const tool = groupToolDefinition({ api: h.api });
  const list = async () => {
    const data = await tool.execute({ action: 'work', op: 'work.list' }, { agent });
    assert.deepEqual(data, JSON.parse(JSON.stringify(data)));
    return data.items[0];
  };
  const result = Promise.withResolvers();
  h.services.subagents.startActivation = async ({ childId }) =>
    ({ childId, name: 'worker', result: result.promise, dispose: async () => {} });
  h.services.subagents.sendMessage = async () => { throw new Error('Offline'); };
  h.services.subagents.interrupt = () => assert.fail();
  const item = await h.create('json', { maxRework: 1 });
  assert.equal((await list()).run, 'ready');
  const run = await api.invoke(agent, 'work.start', { itemId: item.itemId, expectRev: item.rev });
  assert.equal((await list()).run, 'running');
  result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'first' }] });
  await new Promise(resolve => setImmediate(resolve));
  const one = await list();
  await api.invoke(agent, 'work.review', { itemId: one.itemId, expectRev: one.rev, deliveryId: one.delivery.id,
    verdict: 'changes', text: 'Review again' });
  const args = { itemId: one.itemId, expectRev: (await list()).rev };
  await assert.rejects(api.invoke(agent, 'work.start', args), /fresh:true/);
  const current = await list();
  assert.equal(current.attempt, 1);
  assert.equal(current.childId, run.childId);
  assert.equal(current.run, 'settled');
  const fresh = await api.invoke(agent, 'work.start', { ...args, fresh: true, expectRev: current.rev });
  assert.notEqual(fresh.childId, run.childId);
});

test('revoking a resumed run interrupts its own activation and ignores earlier end events', async () => {
  const h = harness(), agent = h.agents.get(h.parent.id);
  await h.config([b]);
  const runtime = installCollaboration(h.ctx, h.api, h.team, h.journal);
  const service = h.services.subagents, result = Promise.withResolvers();
  service.startActivation = async ({ childId }) =>
    ({ childId, name: 'worker', result: result.promise, dispose: async () => {} });
  const item = await runtime.invoke(agent, 'work.delegate', { opId: 'start', ...b, title: 'review', acceptance: ['proof'] });
  result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'version one' }] });
  await new Promise(resolve => setImmediate(resolve));
  const row = () => runtime.snapshot(h.parent)[0];
  await runtime.invoke(agent, 'work.review', { itemId: item.itemId, expectRev: row().rev,
    deliveryId: row().delivery.id, verdict: 'changes', text: 'check more cases' });
  const info = { id: item.childId, runId: 'new', local: true, parentSessionId: h.parent.id };
  service.sendMessage = async (sender, childId, prompt) => {
    assert.equal(sender, agent);
    assert.equal(childId, item.childId);
    assert.match(prompt[0].text, /check more cases/);
    h.handlers['subagent/start'](info);
  };
  let stopped = 0;
  service.interrupt = (id, authority) => {
    assert.equal(id, info.id);
    assert.equal(authority.agent, agent);
    stopped++;
    h.handlers['subagent/end']({ ...info, stopReason: 'aborted' });
  };
  await runtime.invoke(agent, 'work.start', { itemId: item.itemId, expectRev: row().rev });
  h.handlers['subagent/end']({ ...info, runId: 'old', stopReason: 'completed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(row().run, 'running');
  await runtime.command(agent, { op: 'model-policy', sessionId: h.parent.id, mode: 'off',
    permission: 'consult', concurrency: 1, rev: 1, routes: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, 1);
  assert.equal(row().run, 'stopped');
  assert.equal(runtime.board.itemOf(h.parent, item.itemId).deliveries.length, 1);
});
