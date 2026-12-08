import assert from 'node:assert/strict';
import test from 'node:test';
import { installCardHold, isUserOperation } from '../lib/interaction/card-hold.mjs';
import { cardsRuntime } from '../lib/cards/cards-context.mjs';

// A host with just what the hold reads: the pre-step waterfall, inbox insertions and the preset lookup.
function fakeHost({ preset = 'deep-ptc' } = {}) {
  const listeners = new Map();
  const disposers = [];
  const ctx = {
    logger: { debug() {}, warn() {} },
    effect: fn => { const off = fn(); if (typeof off === 'function') disposers.push(off); },
    on(name, listener, options) { listeners.set(name, { listener, options }); return () => listeners.delete(name); },
    get: name => name === 'agentPresets' ? { presetForSession: () => preset } : undefined,
  };
  installCardHold(ctx, { pollMs: 5 });
  const preStep = (payload, next = () => Promise.resolve({ kind: 'enter', messages: payload.messages })) =>
    listeners.get('agent/pre-step').listener(payload, next);
  const insert = agent => listeners.get('agent/inbox/inserted').listener({ agent });
  return { ctx, listeners, preStep, insert, dispose: () => { for (const off of disposers) off(); } };
}

// One question card in the conversation, open until `settle()`.
function withCard(fn) {
  const prior = cardsRuntime.store;
  const card = { id: 'q1', rev: 1, kind: 'question', phase: 'open', turn: 1, questions: [{ id: 'a', prompt: '?' }] };
  cardsRuntime.store = { read: () => ({ turn: 1, versions: [card] }), enabled: () => true };
  const settle = () => { card.phase = 'answered'; card.result = { answers: { a: 'x' } }; };
  return Promise.resolve(fn({ card, settle })).finally(() => { cardsRuntime.store = prior; });
}

const agentOf = (id = 'a1') => ({ id, session: { id, header: {} }, inbox: { nextStep: [], nextTurn: [] } });
const job = { id: 'm1', role: 'user', source: { kind: 'job-completed' }, content: [{ type: 'text', text: 'job done' }] };
const human = { id: 'm2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '换一个方案' }] };
const pending = async promise => {
  const marker = Symbol('pending');
  return await Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(marker), 40))]) === marker;
};

test('only the user\'s words and reports of their card decisions are user operations', () => {
  assert.equal(isUserOperation(human), true);
  assert.equal(isUserOperation({ source: { kind: 'deep-ptc-card' } }), true);
  assert.equal(isUserOperation({ source: { kind: 'deep-ptc-brief' } }), true);
  assert.equal(isUserOperation({ source: { kind: 'deep-ptc-project' } }), true);
  for (const kind of ['job-completed', 'goal', 'agent-message', 'deep-ptc-sleep', 'deep-ptc-virtual-dsh', 'runtime-context', 'schedule']) {
    assert.equal(isUserOperation({ source: { kind } }), false, kind);
  }
});

test('a wakeup by a job waits while a card waits, keeps its messages, and goes on when the user writes', () => withCard(async () => {
  const host = fakeHost();
  const agent = agentOf();
  const step = host.preStep({ agent, messages: [job], turn: 2, step: 1 });
  assert.equal(await pending(step), true, 'no model call while the card waits');
  agent.inbox.nextStep.push(human);
  host.insert(agent);
  const decision = await step;
  assert.equal(decision.kind, 'enter');
  assert.deepEqual(decision.messages, [job], 'the job message is kept, not dropped; the user message follows at the next step');
}));

test('a decision on the card itself releases the held wakeup', () => withCard(async ({ settle }) => {
  const host = fakeHost();
  const step = host.preStep({ agent: agentOf(), messages: [job], turn: 2, step: 1 });
  assert.equal(await pending(step), true);
  settle();
  assert.equal((await step).kind, 'enter');
}));

test('stopping the turn releases the held wakeup', () => withCard(async () => {
  const host = fakeHost();
  const abort = new AbortController();
  const step = host.preStep({ agent: agentOf(), messages: [job], turn: 2, step: 1, signal: abort.signal });
  assert.equal(await pending(step), true);
  abort.abort();
  assert.equal((await step).kind, 'enter', 'the host itself ends the aborted turn');
}));

test('nothing is held without a waiting card, for a user operation, later in a turn, or outside Deep PTC', () => withCard(async ({ settle }) => {
  const host = fakeHost();
  const agent = agentOf();
  assert.equal(await pending(host.preStep({ agent, messages: [human], turn: 2, step: 1 })), false, 'the user wrote');
  assert.equal(await pending(host.preStep({ agent, messages: [{ ...job, source: { kind: 'deep-ptc-card' } }], turn: 3, step: 1 })), false, 'a card answer arrived');
  assert.equal(await pending(host.preStep({ agent, messages: [job], turn: 3, step: 2 })), false, 'a later step of the same turn');
  const other = fakeHost({ preset: 'ptc' });
  assert.equal(await pending(other.preStep({ agent: agentOf('a2'), messages: [job], turn: 1, step: 1 })), false, 'another mode');
  const child = agentOf('a3');
  child.session.parentSession = 'a1';
  child.session.header = { parentSession: 'a1' };
  assert.equal(await pending(host.preStep({ agent: child, messages: [job], turn: 1, step: 1 })), false, 'a subagent');
  settle();
  assert.equal(await pending(host.preStep({ agent: agentOf('a4'), messages: [job], turn: 1, step: 1 })), false, 'the card is answered');
}));

test('a display card or a card whose feature is off holds nothing', async () => {
  const prior = cardsRuntime.store;
  try {
    const host = fakeHost();
    cardsRuntime.store = { read: () => ({ turn: 1, versions: [{ id: 'd', rev: 1, phase: 'open', turn: 1, title: 'done', blocks: [] }] }), enabled: () => true };
    assert.equal(await pending(host.preStep({ agent: agentOf('b1'), messages: [job], turn: 2, step: 1 })), false, 'a display card');
    cardsRuntime.store = { read: () => ({ turn: 1, versions: [{ id: 'q', rev: 1, kind: 'question', phase: 'open', turn: 1 }] }), enabled: () => false };
    assert.equal(await pending(host.preStep({ agent: agentOf('b2'), messages: [job], turn: 2, step: 1 })), false, 'cards are off');
  } finally { cardsRuntime.store = prior; }
});

test('unloading the plugin releases every held wakeup', () => withCard(async () => {
  const host = fakeHost();
  const step = host.preStep({ agent: agentOf(), messages: [job], turn: 2, step: 1 });
  assert.equal(await pending(step), true);
  host.dispose();
  assert.equal((await step).kind, 'enter');
}));
