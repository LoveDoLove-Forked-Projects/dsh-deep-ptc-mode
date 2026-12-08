import assert from 'node:assert/strict';
import test from 'node:test';
import { install as installCards, cardsRuntime } from '../lib/cards/cards-context.mjs';
import { install as installSleep, sleepRuntime } from '../lib/sleep/deep-sleep.mjs';
import { virtualRuntime } from '../lib/creative/virtual-dsh.mjs';
import { finish as finishQuota } from '../lib/creative/sleep-virtual-quota.mjs';
import { apply as applySleepTool } from '../lib/sleep/deep-sleep-tool.mjs';
import { CARD_COMMAND } from '../lib/cards/cards.mjs';
import { PROJECTION_VERSION, SLEEP_COMMAND, SLEEP_KEY } from '../lib/sleep/deep-sleep-state.mjs';
import { modeContext } from '../lib/sleep/deep-sleep-prompt.mjs';

// The PTC SDK renders a tool's arguments only inside the host's schema subset; this mirrors it.
const KEYWORDS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples', 'deprecated']);
function schemaProblems(schema, path = 'schema') {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return [`${path}: not a schema object`];
  const found = [];
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key)) found.push(`${path}.${key}: unsupported keyword`);
  if (schema.type !== undefined && typeof schema.type !== 'string') found.push(`${path}.type: use one type string`);
  for (const [name, child] of Object.entries(schema.properties ?? {})) found.push(...schemaProblems(child, `${path}.properties.${name}`));
  if (schema.items !== undefined) found.push(...schemaProblems(schema.items, `${path}.items`));
  for (const [index, child] of (schema.oneOf ?? []).entries()) found.push(...schemaProblems(child, `${path}.oneOf.${index}`));
  return found;
}

function fakeGoals() {
  const views = new Map();
  const calls = [];
  let seq = 0;
  const store = (agent, view) => { views.set(agent.id, view); return view; };
  return {
    calls,
    get: agent => views.get(agent.id),
    create(agent, request) {
      calls.push({ op: 'create', ...request });
      return store(agent, { id: `goal-${++seq}`, revision: 1, objective: request.objective, phase: 'active',
        roundsStarted: 0, maxGoalRounds: request.maxGoalRounds ?? 256, activation: 'armed' });
    },
    edit(agent, ref, request) {
      calls.push({ op: 'edit', ...request });
      const current = views.get(agent.id);
      return store(agent, { ...current, revision: current.revision + 1, ...request });
    },
    pause(agent) {
      calls.push({ op: 'pause' });
      const current = views.get(agent.id);
      return store(agent, { ...current, revision: current.revision + 1, phase: 'paused', activation: 'disarmed' });
    },
    resume(agent) {
      calls.push({ op: 'resume' });
      const current = views.get(agent.id);
      return store(agent, { ...current, revision: current.revision + 1, phase: 'active', activation: 'armed' });
    },
    complete(agent) {
      calls.push({ op: 'complete' });
      const current = views.get(agent.id);
      return store(agent, { ...current, revision: current.revision + 1, phase: 'complete', activation: 'disarmed' });
    },
  };
}

function fakeHost() {
  const states = new Map();
  const definitions = new Map();
  const handlers = new Map();
  const tools = new Map();
  const listeners = new Map();
  const contexts = new Map();
  const delivered = [];
  const goals = fakeGoals();
  const agents = new Map();
  const ctx = {
    logger: { warn() {} },
    effect(register) { return register(); },
    on(name, listener) {
      const set = listeners.get(name) ?? new Set();
      set.add(listener);
      listeners.set(name, set);
      return () => set.delete(listener);
    },
    sessionProjections: { async register(definition) {
      definitions.set(definition.key, definition);
      const rows = new Map();
      states.set(definition.key, rows);
      return { stateOf: session => rows.get(session) ?? definition.init(), dispose() {} };
    } },
    commands: { register(definition) { handlers.set(definition.name, definition.handler); } },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name); } },
    systemPrompt: { context: row => contexts.set(row.name, row) },
    get(name) {
      if (name === 'agentPresets') return { presetForSession: () => 'deep-ptc' };
      if (name === 'goals') return goals;
      if (name === 'agents') return { get: id => agents.get(id) };
      return undefined;
    },
  };
  const fold = (session, type, data) => {
    for (const definition of definitions.values()) {
      const rows = states.get(definition.key);
      rows.set(session, definition.apply(rows.get(session) ?? definition.init(), { type, data }));
    }
    for (const listener of listeners.get('session/event') ?? []) listener(session, { type, data });
  };
  const records = async () => (session, type, value) => fold(session, type, value);
  const state = (key, session) => states.get(key)?.get(session) ?? [...definitions.values()].find(d => d.key === key)?.init();
  return { ctx, records, handlers, tools, contexts, delivered, goals, agents, state, fold, listeners, definitions };
}

async function setup(options) {
  const host = fakeHost();
  await installSleep(host.ctx, host.records, options);
  await installCards(host.ctx, host.records);
  applySleepTool(host.ctx);
  const session = { id: 'agent-1', header: {} };
  const agent = { id: 'agent-1', session, status: 'idle', steer: message => host.delivered.push(message) };
  host.agents.set(agent.id, agent);
  const command = (name, payload) => host.handlers.get(name)({ agent, commandId: 'command-1',
    signal: new AbortController().signal, rawInput: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  const answer = async (id, answers) => {
    const rev = host.state('deepPtcCards', session).versions.findLast(row => row.id === id).rev;
    return host.handlers.get(CARD_COMMAND)({ agent, commandId: 'command-2', signal: new AbortController().signal,
      rawInput: JSON.stringify({ id, rev, action: 'answer', answers, via: 'chat' }) });
  };
  const tool = host.tools.get('deep_sleep');
  const call = (args, rootCallId = 'call-1') => tool.execute(args, { agent, rootCallId });
  const sleep = () => host.state(SLEEP_KEY, session);
  const cards = () => host.state('deepPtcCards', session);
  return { host, session, agent, command, answer, tool, call, sleep, cards };
}

const batch = () => [
  { title: '目标与背景', questions: [{ id: 'goal', prompt: '要做到什么程度？', type: 'text' }] },
  { title: '路线与约束', questions: [{ id: 'route', prompt: '有指定技术路线吗？', type: 'text' }, { id: 'budget', prompt: '有时间或预算限制吗？', type: 'text', optional: true }] },
];

test('the switch arms the mode and tells the model to brief instead of asking one by one', async () => {
  const { command, sleep, host } = await setup();
  const off = await command(SLEEP_COMMAND, { action: 'status' });
  assert.equal(off.kind, 'success');
  assert.match(off.text, /已关闭/u);

  const on = await command(SLEEP_COMMAND, { action: 'toggle' });
  assert.equal(on.kind, 'success');
  assert.match(on.text, /已开启/u);
  assert.equal(sleep().on, true);
  assert.equal(sleep().phase, 'asking');
  assert.equal(sleep().needsConfirm, true);
  assert.equal(host.delivered.length, 0, 'the switch alone does not start a model turn');
  const armed = modeContext(sleep());
  assert.match(armed, /Not confirmed yet/u, 'a fresh switch is not described as a voided confirmation');
  assert.doesNotMatch(armed, /Confirmation void/u);
  assert.match(armed, /action=confirm/u, 'the full rules stay in the prompt while the gate holds');
  assert.match(armed, /Post the whole batch now/u, 'the phase line stays too');

  const again = await command(SLEEP_COMMAND, { action: 'toggle' });
  assert.match(again.text, /已关闭/u);
  assert.equal(sleep().on, false);
  assert.equal(sleep().needsConfirm, false);
  assert.equal(sleep().phase, 'off');
  assert.equal(host.delivered.length, 0, 'turning the switch off is not a user message either');
});

test('one batch of question cards is answered together and delivered once', async () => {
  const { command, call, answer, sleep, cards, host } = await setup();
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const posted = await call({ action: 'ask', cards: batch() });
  assert.equal(posted.status, 'posted, waiting for the user to answer every card');
  assert.equal(posted.cards.length, 2);
  assert.equal(sleep().cards.length, 2);
  assert.equal(sleep().phase, 'asking');

  const versions = cards().versions.filter(row => row.series === posted.series);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].briefing, true);
  assert.equal(versions[0].seriesIndex, 1);
  assert.equal(versions[1].seriesIndex, 2);

  const before = host.delivered.length;
  const first = await answer(posted.cards[0].id, { goal: '把导出现在全部页签' });
  assert.equal(first.kind, 'success');
  assert.match(first.text, /^\[dpt:delivered:briefing-part\]/u);
  assert.equal(host.delivered.length, before, 'nothing reaches the model until the last card');

  const second = await answer(posted.cards[1].id, { route: '用现有导出器', budget: '今晚之前' });
  assert.equal(second.kind, 'success');
  assert.equal(host.delivered.length, before + 1);
  const text = host.delivered.at(-1).content[0].text;
  assert.match(text, /\[Deep sleep briefing: 2 cards answered\]/u);
  assert.match(text, /goal = «把导出现在全部页签»/u);
  assert.match(text, /route = «用现有导出器»/u);
  assert.match(text, /budget = «今晚之前»/u);
  assert.match(text, /action=start|action=confirm/u);
  assert.equal(sleep().phase, 'ready');
  assert.equal(sleep().answered, 2);
});

test('the confirmation card is what starts the run, and changes send the model back to the batch', async () => {
  const { command, call, answer, sleep, host } = await setup();
  const goals = host.goals;
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const posted = await call({ action: 'ask', cards: batch() });
  await answer(posted.cards[0].id, { goal: '完成迁移' });
  await answer(posted.cards[1].id, { route: '逐目录迁移' });

  const confirm = await call({ action: 'confirm', title: '确认设定', objective: '把仓库迁移到新结构',
    summary: [{ label: '目标', value: '完成迁移' }, { label: '路线', value: '逐目录迁移' }] }, 'call-2');
  assert.equal(confirm.status, 'posted, waiting for the user decision');
  assert.equal(sleep().phase, 'confirming');
  assert.equal(goals.calls.length, 0, 'nothing starts before the user confirms');

  const revise = await answer(confirm.id, { decision: 'revise' });
  assert.equal(revise.kind, 'success');
  assert.equal(sleep().phase, 'asking');
  assert.match(host.delivered.at(-1).content[0].text, /not satisfied/u);
  assert.equal(goals.calls.length, 0);

  const confirmAgain = await call({ action: 'confirm', title: '确认设定', objective: '把仓库迁移到新结构' }, 'call-3');
  await answer(confirmAgain.id, { decision: 'start' });
  assert.equal(sleep().phase, 'running');
  assert.equal(sleep().objective, '把仓库迁移到新结构');
  assert.equal(goals.calls[0].op, 'create');
  assert.equal(goals.calls[0].objective, '把仓库迁移到新结构');
  assert.equal(goals.calls[0].maxGoalRounds, 256);
  assert.match(host.delivered.at(-1).content[0].text, /unattended run has started/u);
});

test('a run counts goal rounds and reopens the briefing when the user writes', async () => {
  const { command, call, answer, sleep, host, session } = await setup();
  const goals = host.goals;
  const fold = host.fold;
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const confirm = await call({ action: 'confirm', objective: '把文档全部补齐' });
  await answer(confirm.id, { decision: 'start' });
  assert.equal(sleep().phase, 'running');

  fold(session, 'user/message', { source: { kind: 'goal', goalId: 'goal-1', revision: 1, round: 1 } });
  assert.equal(sleep().rounds, 1, 'a goal round reaches the panel');

  const before = host.delivered.length;
  fold(session, 'user/message', { source: { kind: 'user', rpcId: 'rpc-1' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().phase, 'asking', 'a message reopens the briefing');
  assert.equal(sleep().needsConfirm, true);
  assert.equal(goals.calls.at(-1).op, 'complete', 'the old goal is revoked, not paused');
  assert.equal(host.delivered.length, before + 1);
  assert.match(host.delivered.at(-1).content[0].text, /old goal has been revoked|previous confirmation is void/u);
});

test('turning the switch off revokes the goal; on starts a new confirmation batch', async () => {
  const { command, call, answer, sleep, host } = await setup();
  const goals = host.goals;
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const confirm = await call({ action: 'confirm', objective: '把测试补齐' });
  await answer(confirm.id, { decision: 'start' });
  await command(SLEEP_COMMAND, { action: 'off' });
  assert.equal(sleep().on, false);
  assert.equal(goals.calls.at(-1).op, 'complete');
  await command(SLEEP_COMMAND, { action: 'on' });
  assert.equal(sleep().on, true);
  assert.equal(sleep().phase, 'asking');
  assert.equal(sleep().needsConfirm, true);
  assert.equal(goals.calls.some(row => row.op === 'resume'), false, 'the old goal is never resumed');
});

test('a user message revokes the old goal; a new confirmation creates a new goal', async () => {
  const { command, call, answer, sleep, host, session, agent } = await setup();
  const goals = host.goals;
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const first = await call({ action: 'confirm', objective: '第一轮任务' });
  await answer(first.id, { decision: 'start' });
  assert.equal(sleep().phase, 'running');
  const oldGoal = sleep().goalId;
  assert.equal(goals.calls.filter(row => row.op === 'create').length, 1);

  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().phase, 'asking');
  assert.equal(sleep().needsConfirm, true);
  assert.equal(goals.calls.at(-1).op, 'complete');
  assert.equal(sleep().goalId, undefined, 'the old goal id is gone');
  for (const listener of host.listeners.get('goal/changed') ?? []) listener({ agent });
  assert.equal(sleep().phase, 'asking', 'the revoke complete event must not end the mode');
  assert.equal(sleep().needsConfirm, true);

  const second = await call({ action: 'confirm', objective: '第二轮任务' });
  await answer(second.id, { decision: 'start' });
  assert.equal(sleep().phase, 'running');
  assert.equal(sleep().needsConfirm, false);
  assert.notEqual(sleep().goalId, oldGoal);
  assert.equal(goals.calls.filter(row => row.op === 'create').length, 2);
  assert.equal(goals.calls.some(row => row.op === 'edit' || row.op === 'resume'), false);
});

test('a pending reconfirmation blocks write and execute tools until the new card starts', async () => {
  const { command, call, answer, sleep, host, session, agent } = await setup();
  const gate = exec => {
    for (const listener of host.listeners.get('tools/pre-execute') ?? []) {
      const result = listener(exec, () => ({ kind: 'allow' }));
      if (result?.kind === 'deny') return result;
    }
    return { kind: 'allow' };
  };
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const unconfirmed = gate({ agent, name: 'pwsh' });
  assert.equal(unconfirmed.kind, 'deny', 'nothing runs before the first confirmation');
  assert.match(unconfirmed.reason, /nothing is confirmed yet/u);
  const first = await call({ action: 'confirm', objective: '第一轮任务' });
  await answer(first.id, { decision: 'start' });
  assert.equal(gate({ agent, name: 'write' }).kind, 'allow');

  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().needsConfirm, true);
  assert.equal(gate({ agent, name: 'write' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'edit' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'bash' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'project_cards' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'virtual_dsh' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'schedule_create' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'subagent_fork' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'team_task_create' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'pwsh' }).kind, 'deny', 'the Windows shell is gated like bash');
  assert.equal(gate({ agent, name: 'apply_patch' }).kind, 'deny');
  assert.equal(gate({ agent, name: 'workflow' }).kind, 'deny');
  assert.match(gate({ agent, name: 'write' }).reason, /it is void/u);
  assert.equal(gate({ agent, name: 'read' }).kind, 'allow');
  assert.equal(gate({ agent, name: 'task_brief' }).kind, 'allow');
  assert.equal(gate({ agent, name: 'deep_sleep' }).kind, 'allow');

  const second = await call({ action: 'confirm', objective: '第二轮任务' });
  await answer(second.id, { decision: 'start' });
  assert.equal(gate({ agent, name: 'write' }).kind, 'allow');
});

test('the settings switch is read on every use, so turning it on later needs no restart', async () => {
  let setting = false;
  const { command, sleep } = await setup({ enabled: () => setting });
  const refused = await command(SLEEP_COMMAND, { action: 'on' });
  assert.equal(refused.kind, 'error', 'off in the settings: the mode does not start');
  assert.equal(sleep().on, false);
  assert.equal((await command(SLEEP_COMMAND, { action: 'status' })).kind, 'success', 'status still answers');
  setting = true;
  assert.equal((await command(SLEEP_COMMAND, { action: 'on' })).kind, 'success');
  assert.equal(sleep().on, true, 'the layer installed at start serves the switch at once');
  setting = false;
  assert.equal((await command(SLEEP_COMMAND, { action: 'off' })).kind, 'success', 'a session already on can still be turned off');
  assert.equal(sleep().on, false);
});

test('the tool refuses a batch while the mode is off and a confirmation without an objective', async () => {
  const { call, command } = await setup();
  await assert.rejects(call({ action: 'ask', cards: batch() }), /mode is off/u);
  await command(SLEEP_COMMAND, { action: 'toggle' });
  await assert.rejects(call({ action: 'confirm', title: 'x' }), /objective: required/u);
  const status = await call({ action: 'status' });
  assert.equal(status.on, true);
  assert.equal(status.phase, 'asking');
});

test('the deep_sleep schema stays inside the SDK subset, and the prompt follows the phase', () => {
  const host = fakeHost();
  applySleepTool(host.ctx);
  const tool = host.tools.get('deep_sleep');
  assert.deepEqual(schemaProblems(tool.parameters), []);
  assert.equal(tool.resident, true, 'the tool keeps its full schema in the SDK');
  const asking = { on: true, phase: 'asking', cards: [], answered: 0, objective: '', rounds: 0 };
  assert.match(modeContext(asking), /Post the whole batch now/u);
  assert.match(modeContext({ ...asking, phase: 'running', objective: 'x', rounds: 3 }), /goal round 3/u);
  assert.match(modeContext({ ...asking, phase: 'confirming' }), /waits for the user/u);
  const gated = { ...asking, needsConfirm: true };
  assert.match(modeContext(gated), /Not confirmed yet/u);
  assert.match(modeContext(gated), /Post the whole batch now/u);
  const voided = { ...gated, reason: '用户发来新信息' };
  assert.match(modeContext(voided), /Confirmation void/u);
  assert.match(modeContext(voided), /old goal is revoked/u);
  assert.match(modeContext(voided), /## Deep sleep mode is on/u, 'the rules are kept, not replaced');
  assert.doesNotMatch(modeContext({ ...gated, needsConfirm: false }), /Not confirmed yet|Confirmation void/u);
  assert.equal(modeContext({ on: false }), '', 'nothing is added while the mode is off');
});

test('a single batch may carry more than eight cards', async () => {
  const { command, call, sleep, cards } = await setup();
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const wide = Array.from({ length: 10 }, (_, index) => ({ title: `卡 ${index + 1}`, questions: [{ id: `q${index + 1}`, prompt: '问题？', type: 'text' }] }));
  const posted = await call({ action: 'ask', cards: wide });
  assert.equal(posted.cards.length, 10);
  assert.equal(sleep().cards.length, 10);
  assert.equal(cards().versions.filter(row => row.series === posted.series).length, 10);
});

test('the sleep prompt no longer caps the batch and routes new tasks through the brief with their checks', () => {
  const rules = modeContext({ on: true, phase: 'asking', cards: [], answered: 0 });
  assert.doesNotMatch(rules, /at most 8 cards|5 questions per card/u);
  assert.match(rules, /file the new tasks with their acceptance criteria in task_brief/u);
  assert.doesNotMatch(rules, /the run pauses/u, 'a run interrupted by the user is revoked, not paused (2.7.9)');
});

test('a message before any confirmation is ordinary input: no reopen, no notice, the batch stays', async () => {
  const { command, call, answer, sleep, host, session } = await setup();
  await command(SLEEP_COMMAND, { action: 'toggle' });
  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(host.delivered.length, 0, 'the first task message is not called an interjection');
  assert.equal(sleep().reason, undefined);
  const posted = await call({ action: 'ask', cards: batch() });
  await answer(posted.cards[0].id, { goal: '先做一半' });
  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().cards.length, 2, 'the batch is kept');
  assert.equal(sleep().answered, 1);
  assert.equal(host.goals.calls.length, 0);
});

test('a message on the confirmation card or after a finished run starts a new batch without a void notice', async () => {
  const { command, call, answer, sleep, host, session } = await setup();
  await command(SLEEP_COMMAND, { action: 'toggle' });
  await call({ action: 'confirm', objective: '整理文档' });
  assert.equal(sleep().phase, 'confirming');
  const before = host.delivered.length;
  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().phase, 'asking');
  assert.equal(sleep().needsConfirm, true);
  assert.equal(sleep().reason, undefined, 'nothing was confirmed, so nothing is void');
  assert.equal(host.delivered.length, before);
  assert.equal(host.goals.calls.length, 0);

  const confirm = await call({ action: 'confirm', objective: '整理文档' });
  await answer(confirm.id, { decision: 'start' });
  await call({ action: 'complete' });
  assert.equal(sleep().phase, 'done');
  host.fold(session, 'user/message', { source: { kind: 'user' } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(sleep().phase, 'asking', 'the next task needs a new batch');
  assert.equal(sleep().needsConfirm, true);
  assert.match(modeContext(sleep()), /Not confirmed yet/u);
});

test('the registered projection version follows the state contract', async () => {
  const { host } = await setup();
  assert.equal(host.definitions.get(SLEEP_KEY).stateVersion, PROJECTION_VERSION);
});

test('the switch never revokes a goal the run did not start', async () => {
  const { command, sleep, host, agent } = await setup();
  host.goals.create(agent, { objective: '用户自己的目标' });
  await command(SLEEP_COMMAND, { action: 'on' });
  await command(SLEEP_COMMAND, { action: 'off' });
  assert.equal(sleep().on, false);
  assert.equal(host.goals.get(agent).phase, 'active', 'a /goal the user set is left alone');
});

test('deep sleep seeds a per-run virtual DSH quota and the first batch can request more', async () => {
  const calls = [];
  const prior = virtualRuntime.api;
  virtualRuntime.api = { setQuota(id, total) { calls.push([id, total]); } };
  let session;
  let command;
  let call;
  let answer;
  try {
    ({ command, call, answer, session } = await setup());
    await command(SLEEP_COMMAND, 'on');
    assert.deepEqual(calls.at(-1), ['agent-1', 20]);
    const posted = await call({ action: 'ask', virtual_uses: 60, cards: batch() });
    const quotaCard = posted.cards.find(row => row.title === '虚拟 DSH 使用额度');
    assert.ok(quotaCard, 'the first batch carries the quota card');
    await answer(quotaCard.id, { starts: '90' });
    assert.deepEqual(calls.at(-1), ['agent-1', 90]);
    await call({ action: 'complete' });
    assert.deepEqual(calls.at(-1), ['agent-1', 0]);
    await call({ action: 'ask', cards: batch() });
    assert.deepEqual(calls.at(-1), ['agent-1', 20], 'the next run seeds 20 again');
    await command(SLEEP_COMMAND, 'off');
    assert.deepEqual(calls.at(-1), ['agent-1', 0]);
  } finally {
    if (session !== undefined) finishQuota(session);
    virtualRuntime.api = prior;
  }
});

test('a written note on the revise answer reaches the model verbatim', async () => {
  const { command, call, answer, host } = await setup();
  await command(SLEEP_COMMAND, { action: 'toggle' });
  const confirm = await call({ action: 'confirm', objective: '把仓库迁移到新结构' }, 'call-note');
  const revise = await answer(confirm.id, { decision: { custom: '先改成 WSL 再跑' } });
  assert.equal(revise.kind, 'success');
  const text = host.delivered.at(-1).content[0].text;
  assert.match(text, /not satisfied/u);
  assert.match(text, /先改成 WSL 再跑/u);
  assert.match(text, /verbatim/u);
});
