// The lasting pause (hold) and the user's resume, apart from the task card's confirmation (#93 follow-up).
// Real ledger, card command, task fold, task tool, continuation timer and step gate; host services are
// test doubles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { LEDGER_EVENT, blankLedger, foldLedger, latestOf, records as ledgerRecords } from '../lib/interaction/ledger-state.mjs';
import { act, awaitingUser, ledgerRuntime } from '../lib/interaction/ledger.mjs';
import { CARD_SOURCE, CHANNELS } from '../lib/interaction/sources.mjs';
import { installGate } from '../lib/interaction/gate.mjs';
import { TASK_EVENT, blankTask, currentVersion, foldTask, records, taskStatus, taskView } from '../lib/tasks/task-state.mjs';
import { registerTaskHandlers } from '../lib/tasks/task-handlers.mjs';
import { taskRuntime, taskToolDefinition } from '../lib/tasks/task-tool.mjs';
import { installContinuation } from '../lib/tasks/continuation.mjs';
import { CONTROL_COMMAND, HELD, advancesWork, createControl, installExecutionGate, isHeld, readExecution } from '../lib/tasks/execution-control.mjs';
import { registerCardHandlers } from '../lib/cards/card-handlers.mjs';
import { readCardInput } from '../lib/cards/cards.mjs';
import { readQuestionInput } from '../lib/cards/card-questions.mjs';
import { HELD_LINE, PAUSABLE_LINE } from '../lib/cards/model-view.mjs';
import { stateText } from '../lib/tasks/task-text.mjs';

const WINDOW_MS = 760;
const quiet = { warn() {}, debug() {} };

function conversation(id = 's1') {
  const session = { id, header: { agentPreset: 'deep-ptc' } };
  let seq = 0, cards = blankLedger(), task = blankTask();
  const steered = [], followups = [], events = [];
  let failTaskAppend = false;
  const event = data => { seq += 1; const e = { ...data, seq }; events.push(e); cards = foldLedger(cards, e); task = foldTask(task, e); return e; };
  const store = {
    enabled: () => true,
    read: () => cards,
    async append(_s, record) { event({ type: LEDGER_EVENT, data: record }); },
    async post(_s, cardId, body, extra = {}) {
      await store.append(session, ledgerRecords.show(cards, cardId, body, extra));
      return { state: cards, version: latestOf(cards, cardId) };
    },
  };
  const api = { enabled: () => true, read: () => task,
    async append(_s, record) {
      // A slow write: another surface may act meanwhile.
      await sleep(5);
      if (failTaskAppend) throw new Error('disk full');
      event({ type: TASK_EVENT, data: record });
    },
    ctx: { logger: quiet, get: () => undefined } };
  const land = message => event({ type: 'user/message', data: message });
  const agent = { id: 'a-' + id, session, status: 'idle', inbox: { hasPending: false, nextStep: [], nextTurn: [], claim: () => [] },
    steer: message => { steered.push(message); land(message); },
    followup: message => { followups.push(message); land(message); } };
  const handlers = {};
  const ctx = { on: (name, fn) => { (handlers[name] ??= []).push(fn); return () => {}; }, effect() {}, logger: quiet,
    get: name => name === 'agents' ? { get: () => agent } : undefined };
  const continuation = installContinuation(ctx, { read: () => task, applies: () => true, blocked: s => awaitingUser(s) });
  installExecutionGate(ctx, { applies: () => true });
  const turnEnd = (kind = 'completed') => { const e = event({ type: 'turn/end', data: { reason: kind === 'user-stop' ? { kind: 'aborted', reason: { kind: 'user' } } : { kind } } });
    for (const fn of handlers['session/event'] ?? []) fn(session, e); };
  const answer = (cardId, answers, via = 'chat', rev = latestOf(cards, cardId).rev) =>
    act({ logger: quiet }, { agent, rawInput: JSON.stringify({ id: cardId, rev, action: 'answer', answers, sessionId: session.id, via }) }, store);
  const press = (cardId, key, via = 'chat') => act({ logger: quiet }, { agent, rawInput: JSON.stringify({ id: cardId, rev: latestOf(cards, cardId).rev, action: 'act', key, sessionId: session.id, via }) }, store);
  const say = text => event({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user', rpcId: 'r' + seq } } });
  const preExecute = (name, args) => {
    let result = { kind: 'allow' };
    for (const fn of handlers['tools/pre-execute'] ?? []) result = fn({ name, arguments: args, agent }, () => result);
    return result;
  };
  const tool = taskToolDefinition({ api });
  const call = args => tool.execute(args, { agent, rootCallId: 'root' });
  const control = createControl({ tasks: { api }, kick: (s, lead) => continuation.maybeContinue(s, undefined, lead) });
  const command = request => control({ agent, rawInput: JSON.stringify({ sessionId: session.id, ...request }) });
  return { session, store, api, agent, ctx, handlers, continuation, steered, followups, events, event, turnEnd, answer, press, say, preExecute, call, command,
    failTaskAppend: on => { failTaskAppend = on; }, task: () => task, cards: () => cards };
}

function installed(c) {
  const prior = { store: ledgerRuntime.store, api: taskRuntime.api };
  ledgerRuntime.store = c.store;
  taskRuntime.api = c.api;
  const off = [registerTaskHandlers(), registerCardHandlers()];
  return () => { for (const dispose of off) dispose(); ledgerRuntime.store = prior.store; taskRuntime.api = prior.api; };
}

async function run(c, body) {
  const restore = installed(c);
  try { await body(); } finally { restore(); }
}

async function confirm(c, items = [{ id: 'G1', section: 'goal', text: 'Ship the importer' }, { id: 'A1', section: 'acceptance', text: 'It exits 0' }]) {
  const cardId = `task-confirm-${c.events.length + 1}`;
  await c.store.post(c.session, cardId, { kind: 'task-confirm', title: '导入器', mode: 'new', draft: 1, items });
  assert.equal((await c.answer(cardId, { decision: 'confirm' })).kind, 'success');
  assert.equal(taskStatus(c.task()), 'confirmed');
}

const question = (title, extra = {}) => ({ kind: 'question', title, questions: [{ id: 'go', prompt: '下一步', type: 'single', options: [
  { value: 'wait', label: '等我测试', effect: 'pause' }, { value: 'next', label: '继续推进' }] }], ...extra });

async function windows(c, n = 3) {
  for (let i = 0; i < n; i += 1) { c.turnEnd(); await sleep(WINDOW_MS); }
}

// ---- Wording -----------------------------------------------------------------------------------

test('the model reads a wait answer as a hold, an ordinary answer without an unconditional continue', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'q1', question('测试还是推进'));
    await c.answer('q1', { go: 'next' });
    const ordinary = c.steered.at(-1).content[0].text;
    assert.ok(ordinary.endsWith(PAUSABLE_LINE), ordinary);
    assert.doesNotMatch(ordinary, /Continue the work that waited/u);
    await c.store.post(c.session, 'q2', question('测试还是推进'));
    await c.answer('q2', { go: 'wait' });
    const held = c.steered.at(-1);
    assert.equal(held.source.kind, CARD_SOURCE);
    assert.ok(held.content[0].text.endsWith(HELD_LINE));
    assert.match(stateText(c.task()), /Execution is on hold \(rev \d+\): the user asked to wait — «等我测试»/u);
  });
});

// ---- Explicit wait: state, wake-ups, tools, other members, restart ---------------------------

test('an explicit wait keeps the card confirmed, holds across timers, member reports and a restart, and refuses mutating calls', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'q1', question('测试还是推进'));
    await c.answer('q1', { go: 'wait' });
    const view = taskView(c.task());
    assert.equal(view.status, 'confirmed');
    assert.equal(view.current, 1);
    assert.equal(view.paused, false);
    assert.deepEqual({ source: view.hold.source, card: view.hold.card, option: view.hold.option, task: view.hold.task }, { source: 'card', card: 'q1', option: 'wait', task: 1 });
    assert.equal(latestOf(c.cards(), 'q1').phase, 'answered');
    // Hold recorded before the answer reached the model, and the card settled after both.
    const kinds = c.events.slice(-3).map(e => e.type === TASK_EVENT ? e.data.op : e.type === LEDGER_EVENT ? e.data.phase : e.data.source.kind);
    assert.deepEqual(kinds, ['hold', CARD_SOURCE, 'answered']);
    assert.deepEqual(readExecution(c.session, { tasks: { api: c.api } }), { state: 'paused', reason: 'hold', rev: c.task().rev, note: '等我测试' });

    await windows(c, 3);
    assert.equal(c.followups.length, 0, 'no continue across three windows');

    for (const [name, args] of [['bash', { command: 'git commit' }], ['edit', {}], ['subagent', {}], ['task', { action: 'assign', child: 'x' }],
      ['task', { action: 'sleep' }], ['task', { action: 'complete', verdicts: [{ id: 'G1', pass: true }] }]]) {
      assert.deepEqual(c.preExecute(name, args), { kind: 'deny', reason: HELD }, name);
    }
    for (const [name, args] of [['read', {}], ['grep', {}], ['task', { action: 'read' }], ['task', { action: 'progress' }], ['task', { action: 'complete' }], ['project_cards', { action: 'read' }]]) {
      assert.deepEqual(c.preExecute(name, args), { kind: 'allow' }, name);
    }

    // A member report arrives: its turn is held at the gate; a step later in a user turn is not.
    const gate = gateHarness(c);
    const report = { role: 'user', content: [{ type: 'text', text: 'member done' }], source: { kind: 'agent-message' } };
    const resumed = { role: 'user', content: [{ type: 'text', text: 'restarted' }], source: { kind: 'session-auto-resume' } };
    for (const message of [report, resumed]) {
      const pending = gate.step([message], 1);
      await sleep(60);
      assert.equal(gate.entered.length, 0, `${message.source.kind} waits while held`);
      gate.abort();
      await pending;
      gate.reset();
    }
    await gate.step([], 2);
    assert.equal(gate.entered.length, 1, 'a later step of a turn goes on');

    // Restart: the projection is rebuilt from the log.
    let replay = blankTask();
    for (const e of c.events) replay = foldTask(replay, e);
    assert.deepEqual(replay.hold, c.task().hold);
    assert.equal(taskStatus(replay), 'confirmed');
  });
});

function gateHarness(c) {
  const handlers = {};
  const ctx = { on: (name, fn) => { handlers[name] = fn; }, effect() {}, logger: quiet };
  installGate(ctx, { awaiting: s => awaitingUser(s), held: s => isHeld(s, { api: c.api }), applies: () => true, outbox: { drain: () => [] }, pollMs: 10 });
  let controller = new AbortController();
  const out = { entered: [] };
  out.step = (messages, step) => handlers['agent/pre-step']({ agent: c.agent, messages, step, turn: 9, signal: controller.signal },
    async () => { out.entered.push(messages); return { kind: 'enter', messages }; });
  out.abort = () => controller.abort();
  out.reset = () => { controller = new AbortController(); out.entered.length = 0; };
  return out;
}

test('the gate releases a held turn on the user\'s chat or their resume, and never on an information message', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.call({ action: 'pause', reason: '我去测一下' });
    const gate = gateHarness(c);
    const job = { role: 'user', content: [{ type: 'text', text: 'job finished' }], source: { kind: 'job' } };
    const held = gate.step([job], 1);
    await sleep(40);
    assert.equal(gate.entered.length, 0);
    const chat = { role: 'user', content: [{ type: 'text', text: '测试过了吗' }], source: { kind: 'user' } };
    await gate.step([chat], 1);
    assert.equal(gate.entered.length, 1, 'the user\'s message opens its own turn while held');
    assert.equal(isHeld(c.session, { api: c.api }), true, 'chatting does not lift the hold');
    assert.equal((await c.command({ op: 'resume', rev: c.task().rev, via: 'panel' })).kind, 'success');
    await held;
    assert.equal(gate.entered.length, 2, 'the held turn goes on after the resume');
  });
});

// ---- Several cards, unanswered, chat, change of requirements ---------------------------------

test('with several cards a pause holds whatever the other answers say; writing past a pause card is not a pause', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'qa', question('A'));
    await c.store.post(c.session, 'qb', question('B'));
    await c.answer('qa', { go: 'wait' });
    assert.equal(isHeld(c.session, { api: c.api }), true);
    assert.equal(awaitingUser(c.session), true, 'card B still waits');
    await c.answer('qb', { go: 'next' });
    assert.equal(isHeld(c.session, { api: c.api }), true, 'an ordinary answer on another card is not a resume');
    assert.equal(c.steered.at(-1).content[0].text.endsWith(PAUSABLE_LINE), true);
    const holds = c.events.filter(e => e.type === TASK_EVENT && e.data.op === 'hold');
    assert.equal(holds.length, 1);
  });

  const d = conversation('s2');
  await run(d, async () => {
    await confirm(d);
    await d.store.post(d.session, 'q1', question('A'));
    // The user writes instead of answering: the card is unanswered (via the ledger command), no hold.
    d.say('先别管这个，我想再聊聊方案');
    await d.store.append(d.session, ledgerRecords.phase(latestOf(d.cards(), 'q1'), 'unanswered', { via: 'message' }));
    assert.equal(isHeld(d.session, { api: d.api }), false);
    assert.equal(taskStatus(d.task()), 'was-confirmed', 'their message asks for reconfirmation, as before');
  });
});

test('#119 chat cannot resume a hold, and keep unlocks Resume only after confirmation', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    c.say('先暂停一下');
    const pause = await c.call({ action: 'pause', reason: '先暂停一下' });
    assert.equal(pause.resumeEnabled, false);
    c.say('继续');
    const read = () => c.call({ action: 'read' });
    const resume = () => c.command({ op: 'resume', rev: c.task().rev, via: 'panel' });
    assert.equal((await read()).blockedBy, 'need-reconfirm');
    for (const text of [stateText(c.task()), pause.next, c.preExecute('bash', {}).reason, (await read()).next]) {
      assert.match(text, /Resume is disabled.*task action=keep.*task action=adjust/u);
      assert.match(text, /never release a hold/u);
    }
    assert.match((await resume()).text, /need-reconfirm/u);
    const posted = await c.call({ action: 'keep' });
    assert.equal((await read()).blockedBy, 'waiting-card');
    assert.match((await resume()).text, /waiting-card/u);
    assert.equal((await c.answer(posted.card, { decision: 'confirm' })).kind, 'success');
    assert.match(c.steered.at(-1).content[0].text, /remains on hold/u);
    assert.equal((await read()).resumeEnabled, true);
    assert.ok(c.task().hold);
    assert.equal(c.followups.length, 0);
    assert.equal((await resume()).kind, 'success');
    assert.equal(c.task().hold, undefined);
    assert.equal(c.followups.length, 1);
  });
});

test('#119 an adjustment and a pending question both preserve the user hold', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.call({ action: 'pause' });
    c.say('检查日志');
    const posted = await c.call({ action: 'adjust', rows: [{ op: 'add', section: 'goal', text: '检查日志', because: '新增要求' }] });
    assert.equal((await c.answer(posted.card, { decision: 'apply' })).kind, 'success');
    assert.match(c.steered.at(-1).content[0].text, /remains on hold/u);
    await c.store.post(c.session, 'q2', question('测试还是推进'));
    assert.equal((await c.call({ action: 'read' })).blockedBy, 'waiting-card');
    assert.match(c.preExecute('edit', {}).reason, /pending card answer/u);
    assert.equal((await c.command({ op: 'resume', rev: c.task().rev, via: 'tui' })).kind, 'error');
    assert.ok(c.task().hold);
    assert.equal(c.followups.length, 0);
  });
});

test('chat during a hold reconfirms the card and keeps the hold; the resume then starts exactly one round', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.call({ action: 'pause', reason: '等我测' });
    c.say('另外日志也要检查');
    assert.equal(taskStatus(c.task()), 'was-confirmed');
    assert.equal(c.task().hold.source, 'model');
    await confirm(c, [{ id: 'G1', section: 'goal', text: 'Ship the importer' }, { id: 'A1', section: 'acceptance', text: 'It exits 0' }, { id: 'A2', section: 'acceptance', text: 'The log is clean' }]);
    assert.equal(currentVersion(c.task()).v, 2);
    assert.ok(c.task().hold, 'reconfirming is not resuming');
    await windows(c, 1);
    assert.equal(c.followups.length, 0);
    const rev = c.task().rev;
    const [first, second] = await Promise.all([c.command({ op: 'resume', rev, via: 'panel' }), c.command({ op: 'resume', rev, via: 'tui' })]);
    assert.deepEqual([first.kind, second.kind].sort(), ['error', 'success']);
    assert.match([first, second].find(r => r.kind === 'error').text, /task-control:in-progress/u);
    const again = await c.command({ op: 'resume', rev, via: 'panel' });
    assert.match(again.text, /task-control:not-paused/u, 'a repeated resume changes nothing');
    assert.equal(c.followups.length, 1, 'one resume, one round');
    assert.match(c.followups[0].content[0].text, /^\[Deep PTC · continue\]\nThe user resumed execution from the (panel|tui)\. Round 1\/256/u);
    assert.equal(c.task().resumed.via === 'panel' || c.task().resumed.via === 'tui', true);
  });
});

// ---- Surfaces, versions, concurrency ---------------------------------------------------------

test('requesting cancellation posts one adjustment, requiring an explicit current click even on hold', async () => {
  const c = conversation();
  await run(c, async () => {
    const cancel = () => c.command({ op: 'request-drop', rev: c.task().rev, via: 'panel' });
    assert.equal((await cancel()).kind, 'error', 'a session without a task cannot be cancelled');
    await confirm(c);
    const stale = c.task().rev;
    await c.command({ op: 'pause', via: 'panel' });
    assert.equal((await c.command({ op: 'request-drop', rev: stale, via: 'panel' })).kind, 'error');
    assert.equal((await cancel()).kind, 'success');
    assert.equal((await cancel()).kind, 'success');
    const proposed = c.cards().versions.filter(card => card.kind === 'task-adjust');
    assert.equal(proposed.length, 1);
    const id = proposed[0].id;
    const before = c.steered.length;
    assert.equal(taskStatus(c.task()), 'confirmed');
    assert.equal((await c.answer(id, { decision: 'reject' })).kind, 'success');
    assert.ok(c.task().hold);
    await cancel();
    c.say('确认取消');
    assert.equal((await c.answer(id, { decision: 'apply' })).kind, 'error');
    assert.equal(taskStatus(c.task()), 'was-confirmed');
    await cancel();
    await c.store.post(c.session, 'sleep', { kind: 'sleep-confirm', title: 'Run?', task: 1, rows: [{ label: 'A', value: 'B' }], rounds: 2 });
    assert.equal((await c.answer(id, { decision: 'apply' })).kind, 'success');
    assert.equal(taskStatus(c.task()), 'dropped');
    assert.equal(awaitingUser(c.session), false);
    assert.equal((await c.answer(id, { decision: 'apply' })).kind, 'error');
    assert.equal((await cancel()).kind, 'error');
    assert.equal(c.task().tasks.length, 1);
    assert.equal(c.steered.length, before + 2, 'both explicit decisions reach the model');
    const receipts = c.steered.slice(before).map(m => JSON.parse(m.content[0].text.split('\n').find(line => line.startsWith('[Deep PTC result] ')).slice('[Deep PTC result] '.length)));
    assert.deepEqual(receipts.map(r => r.event), ['retained', 'cancelled']);
    assert.equal(receipts[1].taskVersion, 1);
    assert.equal(receipts[1].continue, false);
    assert.equal(receipts[1].id, id);
    assert.ok(receipts[1].rev > receipts[0].rev);
    assert.equal(c.followups.length, 0);
  });
});

test('idle cancellation is a durable model input and never kicks a new turn', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    const delivered = [];
    c.session.append = (type, data, options) => { delivered.push({ type, data, options }); c.event({ type, data, ...options }); };
    const before = c.steered.length;
    await c.command({ op: 'request-drop', rev: c.task().rev, via: 'panel' });
    const drop = c.cards().versions.at(-1);
    assert.equal((await c.answer(drop.id, { decision: 'apply', note: '暂停这个方向' })).kind, 'success');
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].type, 'user/message');
    assert.equal(delivered[0].data.source.kind, CARD_SOURCE);
    assert.equal(delivered[0].options.surfaceOp, 'append');
    const text = delivered[0].data.content[0].text;
    assert.match(text, /"event":"cancelled"/u);
    assert.match(text, /暂停这个方向/u);
    assert.equal(c.steered.length, before);
    assert.equal(c.followups.length, 0);
    assert.equal(taskStatus(c.task()), 'dropped');
  });
});

test('resume checks the conversation, the surface and the rev; pause is idempotent; the model cannot resume', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    assert.match((await c.command({ op: 'resume', rev: c.task().rev, via: 'panel' })).text, /not-paused/u);
    assert.equal((await c.command({ op: 'pause', via: 'panel' })).kind, 'success');
    const rev = c.task().rev;
    assert.match((await c.command({ op: 'pause', via: 'tui', rev: 1 })).text, /task:held/u, 'a stale pause still reads as paused');
    assert.equal(c.task().rev, rev, 'a second pause records nothing');
    const cases = [
      [{ op: 'resume', rev, via: 'panel', sessionId: 'other' }, /wrong-session/u],
      [{ op: 'resume', rev, via: 'model' }, /no-surface/u],
      [{ op: 'resume', rev }, /no-surface/u],
      [{ op: 'resume', via: 'panel' }, /invalid/u],
      [{ op: 'resume', rev: rev - 1, via: 'panel' }, /stale/u],
      [{ op: 'go', rev, via: 'panel' }, /invalid/u],
    ];
    for (const [request, code] of cases) assert.match((await c.command(request)).text, code, JSON.stringify(request));
    assert.equal(isHeld(c.session, { api: c.api }), true);
    // A release record with a stale rev changes nothing in the fold either.
    await c.api.append(c.session, records.release({ rev: rev - 1, via: 'panel' }));
    assert.ok(c.task().hold);
    assert.equal(CONTROL_COMMAND, 'deep-ptc-task-control');
    const schema = taskToolDefinition().parameters.properties.action.enum;
    assert.ok(schema.includes('pause') && !schema.includes('resume'));
  });
});

test('two surfaces answering one pause card at once record one answer and one hold; an old version takes no answer', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'q1', question('A'));
    const oldRev = latestOf(c.cards(), 'q1').rev;
    const [a, b] = await Promise.all([c.answer('q1', { go: 'wait' }, 'chat'), c.answer('q1', { go: 'next' }, 'tui')]);
    assert.deepEqual([a.kind, b.kind].sort(), ['error', 'success']);
    assert.equal(c.events.filter(e => e.type === TASK_EVENT && e.data.op === 'hold').length, 1);
    assert.equal(c.steered.filter(m => m.source.kind === CARD_SOURCE && /Card answer: q1/u.test(m.content[0].text)).length, 1);
    await c.store.post(c.session, 'q1', question('A again'));
    const stale = await c.answer('q1', { go: 'next' }, 'chat', oldRev);
    assert.equal(stale.kind, 'error');
  });
});

test('if the hold cannot be written the card stays open and nothing reaches the model', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'q1', question('A'));
    const before = c.steered.length;
    c.failTaskAppend(true);
    const result = await c.answer('q1', { go: 'wait' });
    assert.equal(result.kind, 'error');
    assert.equal(c.steered.length, before);
    assert.equal(latestOf(c.cards(), 'q1').phase, 'open');
    c.failTaskAppend(false);
    assert.equal((await c.answer('q1', { go: 'wait' })).kind, 'success', 'the user can try again');
    assert.ok(c.task().hold);
  });
});

// ---- Buttons, injected effects, historical cards -----------------------------------------------

test('a reply button marked pause holds; effect comes from the stored card, never from the client or a label', async () => {
  assert.match(readCardInput({ title: 'x', actions: [{ label: 'Run', run: { command: 'ls' }, effect: 'pause' }] }).issues.join(' '), /reply button without run/u);
  assert.match(readQuestionInput({ title: 'x', questions: [{ prompt: 'p', options: [{ label: 'a', effect: 'stop' }, { label: 'b' }] }] }).issues.join(' '), /effect/u);
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.store.post(c.session, 'c1', { title: '测试交接', note: '新版本已部署到测试机', actions: [{ id: 'wait', label: '我去测试', reply: true, effect: 'pause' }, { id: 'go', label: '继续', reply: true }] });
    assert.equal((await c.press('c1', 'wait')).kind, 'success');
    assert.ok(c.task().hold);
    assert.ok(c.steered.at(-1).content[0].text.endsWith(HELD_LINE));
  });

  const d = conversation('s2');
  await run(d, async () => {
    await confirm(d);
    // A card from before 2.9.0: the same wait label, no effect. The client also tries to add one.
    await d.store.post(d.session, 'old', { kind: 'question', title: '继续等待，还是先推进下一项', questions: [{ id: 'go', prompt: '下一步', type: 'single',
      options: [{ value: 'wait', label: '继续等我测，别动代码' }, { value: 'next', label: '先推进下一项' }] }] });
    await d.answer('old', { go: 'wait', effect: 'pause' });
    assert.equal(d.task().hold, undefined, 'no hold from a label or a client field');
    assert.ok(d.steered.at(-1).content[0].text.endsWith(PAUSABLE_LINE), 'the model is told to pause itself if they asked to wait');
    await d.store.post(d.session, 'q2', question('A'));
    await d.answer('q2', { go: { custom: '等我测试' } });
    assert.equal(d.task().hold, undefined, 'written words are never an effect');
    // The conservative path the wording asks for: the model records the pause; the loop stops.
    await d.call({ action: 'pause', reason: '用户说继续等他测' });
    await windows(d, 1);
    assert.equal(d.followups.length, 0);
  });
});

// ---- Stop and hold are separate --------------------------------------------------------------

test('the stop button pauses until the next valid interaction; a hold does not end that way', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    c.turnEnd('user-stop');
    assert.deepEqual(readExecution(c.session, { tasks: { api: c.api } }), { state: 'paused', reason: 'stopped', rev: c.task().rev });
    await sleep(WINDOW_MS);
    assert.equal(c.followups.length, 0);
    await c.store.post(c.session, 'q1', question('A'));
    assert.equal(readExecution(c.session, { tasks: { api: c.api } }).state, 'paused', 'paused outranks a waiting card');
    await c.answer('q1', { go: 'next' });
    assert.deepEqual(readExecution(c.session, { tasks: { api: c.api } }), { state: 'ready' }, 'a card answer ends a stop');
    c.turnEnd('user-stop');
    assert.equal((await c.command({ op: 'resume', rev: c.task().rev, via: 'panel' })).kind, 'success', 'a resume ends a stop too');
    assert.equal(c.followups.length, 1);
  });
});

test('readExecution: ready, waiting for a card or for work, unavailable without the task card', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    const tasks = { api: c.api };
    assert.deepEqual(readExecution(c.session, { tasks }), { state: 'ready' });
    assert.deepEqual(readExecution(c.session, { tasks, busy: () => true }), { state: 'waiting', reason: 'busy' });
    await c.store.post(c.session, 'q1', question('A'));
    assert.deepEqual(readExecution(c.session, { tasks }), { state: 'waiting', reason: 'card' });
    assert.deepEqual(readExecution(c.session, { tasks: {} }), { state: 'unavailable', reason: 'task-system-off' });
    assert.deepEqual(readExecution(c.session, { tasks: { api: { read() { throw new Error('x'); } } } }), { state: 'unavailable', reason: 'unreadable' });
    assert.deepEqual(readExecution(undefined), { state: 'unavailable', reason: 'no-session' });
    assert.equal(advancesWork('bash', {}), true);
    assert.equal(advancesWork('task', { action: 'progress' }), false);
  });
});

test('a subagent cannot pause or resume its parent\'s run through the task tool', async () => {
  const c = conversation();
  c.session.header = { agentPreset: 'deep-ptc', origin: 'subagent', parentSession: 'p' };
  await run(c, async () => {
    await assert.rejects(c.call({ action: 'pause', reason: 'x' }), /parent/u);
  });
});

test('deep sleep: a hold stops the unattended run without spending its rounds; the resume says so once', async () => {
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    const sleeping = () => true;
    const handlers = {};
    const ctx = { on: (name, fn) => { handlers[name] = fn; }, effect() {}, logger: quiet, get: name => name === 'agents' ? { get: () => c.agent } : undefined };
    const asleep = installContinuation(ctx, { read: () => c.task(), applies: () => true, blocked: s => awaitingUser(s), sleeping, capOf: () => 10 });
    await c.call({ action: 'pause', reason: '暂停一下' });
    assert.equal(await asleep.maybeContinue(c.session), false);
    assert.equal(c.task().rounds, 0, 'the budget is untouched while held');
    const control = createControl({ tasks: { api: c.api }, kick: (s, lead) => asleep.maybeContinue(s, undefined, lead) });
    const result = await control({ agent: c.agent, rawInput: JSON.stringify({ op: 'resume', sessionId: c.session.id, rev: c.task().rev, via: 'panel' }) });
    assert.match(result.text, /已继续下一轮/u);
    assert.match(c.followups.at(-1).content[0].text, /resumed execution[\s\S]*Round 1\/10[\s\S]*Deep sleep: decide/u);
    assert.equal(c.followups.at(-1).source.channel, CHANNELS.continue);
  });
});

test('without a bound continuation a resume still records and starts nothing', async () => {
  assert.equal(taskRuntime.kick, undefined);
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    await c.call({ action: 'pause' });
    const control = createControl({ tasks: { api: c.api } });
    const result = await control({ agent: c.agent, rawInput: JSON.stringify({ op: 'resume', sessionId: c.session.id, rev: c.task().rev, via: 'tui' }) });
    assert.equal(result.kind, 'success');
    assert.equal(c.task().hold, undefined);
  });
});

test('gates by tool: host switch and Group sends are state writes; status, replies, stops and Timeline reads are not', async () => {
  const { isMutating } = await import('../lib/interaction/mutating.mjs');
  for (const [name, args] of [['change_host', { host: 'devbox' }], ['deep_group', { action: 'delegate_task' }], ['deep_group', { action: 'send_card' }]]) {
    assert.equal(isMutating(name, args), true, name + ' ' + (args.action ?? ''));
  }
  for (const [name, args] of [['deep_group', { action: 'status' }], ['deep_group', { action: 'reply_card' }], ['interrupt_agent', {}], ['job_kill', {}],
    ['list_host', {}], ['wait_agent', {}], ['timeline_read', {}], ['timeline_tree', {}], ['send_message', {}], ['timeline_tasks', {}]]) {
    assert.equal(isMutating(name, args), false, name);
  }
  // Only a hold refuses these: a subagent reports with send_message while a card waits.
  assert.equal(advancesWork('send_message', {}), true);
  assert.equal(advancesWork('timeline_tasks', {}), true);
  assert.equal(advancesWork('timeline_read', {}), false);
  assert.equal(advancesWork('interrupt_agent', {}), false, 'stopping stays open while held');
});

test('the skill\'s test-handoff sample parses, and its buttons wait or go on as labelled', async () => {
  const { CARD_EXAMPLES_REGISTRATION, CARD_SKILL_REGISTRATION } = await import('../lib/cards/card-skill.mjs');
  const samples = [...CARD_EXAMPLES_REGISTRATION.content.matchAll(/```json\n([\s\S]+?)\n```/gu)].map(match => JSON.parse(match[1]));
  const handoff = samples.find(sample => sample.id === 'handoff');
  assert.ok(handoff, 'the examples ship a test handoff');
  const { action: _a, ...body } = handoff;
  assert.equal(readCardInput(body).issues, undefined);
  // The inline option the cards skill shows is a valid question option.
  const inline = /\{ value: "wait", label: "等我测试", effect: "pause" \}/u.exec(CARD_SKILL_REGISTRATION.content);
  assert.ok(inline);
  assert.equal(readQuestionInput({ title: 't', questions: [{ prompt: 'p', options: [{ value: 'wait', label: '等我测试', effect: 'pause' }, { value: 'go', label: '继续' }] }] }).issues, undefined);
  assert.doesNotMatch(CARD_SKILL_REGISTRATION.content, /act on it, then post/u);

  for (const [key, held, rounds] of [['wait', true, 0], ['next', false, 1]]) {
    const c = conversation('s-' + key);
    await run(c, async () => {
      await confirm(c);
      await c.store.post(c.session, 'handoff', body);
      assert.equal((await c.press('handoff', key)).kind, 'success');
      assert.equal(isHeld(c.session, { api: c.api }), held, key);
      await windows(c, 1);
      assert.equal(c.followups.length, rounds, key);
    });
  }
});

test('deep sleep rounds stop at the budget, after an error or a stop, and while a card waits; the run itself is untouched by a hold', async () => {
  const { SLEEP_EVENT, blankSleep, foldSleep, records: sleepRecords, runCap } = await import('../lib/sleep/sleep-state.mjs');
  const c = conversation();
  await run(c, async () => {
    await confirm(c);
    let sleepState = blankSleep();
    for (const record of [sleepRecords.toggle(true, 1), sleepRecords.start({ task: 1, rounds: 3, from: c.task().rounds, card: 'sleep-1', at: 2 })]) {
      sleepState = foldSleep(sleepState, { type: SLEEP_EVENT, data: record });
    }
    const handlers = {};
    const ctx = { on: (name, fn) => { handlers[name] = fn; }, effect() {}, logger: quiet, get: name => name === 'agents' ? { get: () => c.agent } : undefined };
    const asleep = installContinuation(ctx, { read: () => c.task(), applies: () => true, blocked: s => awaitingUser(s), sleeping: () => sleepState.phase === 'running', capOf: () => runCap(sleepState) });
    const control = createControl({ tasks: { api: c.api }, kick: (s, lead) => asleep.maybeContinue(s, undefined, lead) });
    const end = async kind => { const e = c.event({ type: 'turn/end', data: { reason: kind } }); handlers['session/event'](c.session, e); await sleep(WINDOW_MS); };

    await end({ kind: 'error' });
    await end({ kind: 'aborted', reason: { kind: 'disposed' } });
    assert.equal(c.followups.length, 0, 'a crash or an interrupted turn starts no round (session-auto-resume decides that)');
    await end({ kind: 'completed' });
    assert.equal(c.followups.length, 1);
    await c.call({ action: 'pause', reason: 'x' });
    await end({ kind: 'completed' });
    assert.equal(c.followups.length, 1, 'held');
    assert.equal(sleepState.phase, 'running', 'a hold does not end the run or its authorization');
    await control({ agent: c.agent, rawInput: JSON.stringify({ op: 'resume', sessionId: c.session.id, rev: c.task().rev, via: 'panel' }) });
    assert.equal(c.followups.length, 2, 'the resume starts one round, inside the budget');
    await c.store.post(c.session, 'q1', question('A'));
    await end({ kind: 'completed' });
    assert.equal(c.followups.length, 2, 'a waiting card');
    await c.answer('q1', { go: 'next' });
    await end({ kind: 'completed' });
    assert.equal(c.followups.length, 3);
    await end({ kind: 'completed' });
    assert.equal(c.followups.length, 3, 'the budget of 3 rounds is spent');
    assert.equal(c.task().rounds, runCap(sleepState));
    c.turnEnd('user-stop');
    assert.equal(c.task().paused, true);
  });
});
