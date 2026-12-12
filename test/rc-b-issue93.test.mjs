// Issue #93 regression: answering a question card with a "wait" option must not restart the
// continuation loop. Built only from components that already existed in v2.8.9 (a real question card
// in the ledger, the card command, foldTask, the continuation timer), so the same file runs on the
// base commit and fails there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { LEDGER_EVENT, blankLedger, foldLedger, latestOf, records as ledgerRecords } from '../lib/interaction/ledger-state.mjs';
import { act, awaitingUser, ledgerRuntime } from '../lib/interaction/ledger.mjs';
import { CARD_SOURCE, CHANNELS, SYSTEM_SOURCE } from '../lib/interaction/sources.mjs';
import { TASK_EVENT, blankTask, foldTask, records, taskStatus } from '../lib/tasks/task-state.mjs';
import { registerTaskHandlers } from '../lib/tasks/task-handlers.mjs';
import { taskRuntime } from '../lib/tasks/task-tool.mjs';
import { installContinuation } from '../lib/tasks/continuation.mjs';
import { registerCardHandlers } from '../lib/cards/card-handlers.mjs';

const session = { id: 's93', header: { agentPreset: 'deep-ptc' } };
const WINDOW_MS = 760; // continuation waits 700 ms after a turn ends

/** One conversation log folded by the ledger and the task card, with a real continuation timer. */
function conversation() {
  let seq = 0, cards = blankLedger(), task = blankTask();
  const steered = [], followups = [], events = [];
  const event = data => { seq += 1; const e = { ...data, seq }; events.push(e); cards = foldLedger(cards, e); task = foldTask(task, e); return e; };
  const store = {
    enabled: () => true,
    read: () => cards,
    async append(_s, record) { event({ type: LEDGER_EVENT, data: record }); },
    async post(_s, id, body, extra = {}) {
      await store.append(session, ledgerRecords.show(cards, id, body, extra));
      return { state: cards, version: latestOf(cards, id) };
    },
  };
  const api = { enabled: () => true, read: () => task, async append(_s, record) { event({ type: TASK_EVENT, data: record }); },
    ctx: { logger: { warn() {} }, get: () => undefined } };
  // A message the plugin hands the agent lands in the log as a user/message with its source.
  const land = message => event({ type: 'user/message', data: message });
  const agent = { id: 'a93', session, status: 'idle', inbox: { hasPending: false },
    steer: message => { steered.push(message); land(message); },
    followup: message => { followups.push(message); land(message); } };
  const handlers = {};
  const ctx = { on: (name, fn) => { handlers[name] = fn; }, effect() {}, logger: { warn() {} }, get: name => name === 'agents' ? { get: () => agent } : undefined };
  const continuation = installContinuation(ctx, { read: () => task, applies: () => true, blocked: s => awaitingUser(s) });
  const turnEnd = (kind = 'completed') => handlers['session/event'](session, event({ type: 'turn/end', data: { reason: { kind } } }));
  const answer = async (id, answers, via = 'chat') => {
    const version = latestOf(cards, id);
    return act({ logger: { warn() {} } }, { agent, rawInput: JSON.stringify({ id, rev: version.rev, action: 'answer', answers, sessionId: session.id, via }) }, store);
  };
  return { store, api, agent, ctx, handlers, continuation, steered, followups, events, event, turnEnd, answer, task: () => task, cards: () => cards };
}

function installed(c) {
  const prior = { store: ledgerRuntime.store, api: taskRuntime.api };
  ledgerRuntime.store = c.store;
  taskRuntime.api = c.api;
  const off = [registerTaskHandlers(), registerCardHandlers()];
  return () => { for (const dispose of off) dispose(); ledgerRuntime.store = prior.store; taskRuntime.api = prior.api; };
}

const waitCard = {
  kind: 'question', title: '继续等待，还是先推进下一项',
  questions: [{ id: 'go', prompt: '下一步', type: 'single', options: [
    { value: 'wait', label: '继续等我测，别动代码', effect: 'pause' },
    { value: 'next', label: '先推进下一项' }] }],
};

async function confirmedWithWaitCard(c) {
  // A real task-confirm card, answered on the card: the task is confirmed v1.
  await c.store.post(session, 'task-confirm-1', { kind: 'task-confirm', title: '跑导入器', mode: 'new', draft: 1,
    items: [{ id: 'G1', section: 'goal', text: 'Run the importer' }, { id: 'A1', section: 'acceptance', text: 'It exits 0' }] });
  assert.equal((await c.answer('task-confirm-1', { decision: 'confirm' })).kind, 'success');
  assert.equal(taskStatus(c.task()), 'confirmed');
  await c.store.post(session, 'question-15', waitCard);
  assert.equal(awaitingUser(session), true, 'the question card waits before it is answered');
}

test('#93: answering "wait" on a question card keeps the run stopped across three continuation windows', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    await confirmedWithWaitCard(c);
    const result = await c.answer('question-15', { go: 'wait' });
    assert.equal(result.kind, 'success');
    const answerText = c.steered.at(-1).content[0].text;
    assert.equal(c.steered.at(-1).source.kind, CARD_SOURCE);
    assert.match(answerText, /go = wait «继续等我测，别动代码»/u);
    assert.doesNotMatch(answerText, /Continue the work that waited on them/u, 'a wait answer must not tell the model to continue');
    assert.equal(latestOf(c.cards(), 'question-15').phase, 'answered');
    assert.equal(taskStatus(c.task()), 'confirmed', 'a card answer does not demote the task card');

    // The model's turn that read the answer ends normally, three times over (as in the issue log).
    for (let window = 0; window < 3; window += 1) {
      c.turnEnd();
      await sleep(WINDOW_MS);
    }
    assert.equal(c.followups.length, 0, `continue notices after "wait": ${c.followups.length}`);
    assert.equal(c.task().rounds, 0);
  } finally { restore(); }
});

test('#93 control: an ordinary "next" answer still lets the confirmed task continue once per turn end', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    await confirmedWithWaitCard(c);
    await c.answer('question-15', { go: 'next' });
    c.turnEnd();
    await sleep(WINDOW_MS);
    assert.equal(c.followups.length, 1);
    assert.equal(c.followups[0].source.kind, SYSTEM_SOURCE);
    assert.equal(c.followups[0].source.channel, CHANNELS.continue);
    assert.equal(c.task().rounds, 1);
  } finally { restore(); }
});
