import assert from 'node:assert/strict';
import test from 'node:test';
import { installCardUnanswered } from '../lib/interaction/card-unanswered.mjs';
import { cardsRuntime } from '../lib/cards/cards-context.mjs';
import { briefRuntime } from '../lib/tasks/brief-context.mjs';
import { projectRuntime } from '../lib/project/project-context.mjs';
import { CARDS_EVENT, blankCards, cardsDigest, foldCardsState, records } from '../lib/interaction/card-state.mjs';
import { readQuestionInput } from '../lib/cards/card-questions.mjs';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function host(calls, preset = 'deep-ptc') {
  const listeners = new Map();
  const ctx = {
    logger: { warn() {} },
    effect(register) { register(); return () => {}; },
    on(name, listener) { listeners.set(name, listener); return () => listeners.delete(name); },
    get(name) {
      if (name === 'commands') return { execute: async (_agent, line) => { calls.push(line); return { kind: 'success' }; } };
      if (name === 'agents') return { get: id => id === 's1' ? { session: { id: 's1' } } : undefined };
      if (name === 'agentPresets') return { presetForSession: () => preset };
      return undefined;
    },
  };
  installCardUnanswered(ctx);
  return { listeners, emit: (session, event) => listeners.get('session/event')?.(session, event) };
}

const message = (source, surfaceOp = 'append') => ({ type: 'user/message', data: { source: { kind: source } }, ...(surfaceOp === undefined ? {} : { surfaceOp }) });

function openQuestion() {
  let state = foldCardsState(blankCards(), { type: 'turn/start', data: { turn: 1 } });
  state = foldCardsState(state, { type: CARDS_EVENT, data: records.show(state, 'q', readQuestionInput({ title: 'Plan', questions: [{ prompt: 'Which?' }] }).card) });
  return state;
}

const briefState = () => ({ rev: 3, items: [{ id: 'G1', section: 'goal', text: '导出', status: 'open', basis: 'inferred' }], messages: [], turn: 1, updatedTurn: 1 });
const projectState = () => ({ proposals: [{ id: 'P1', session: 's1' }, { id: 'P2', session: 'other', chat: 'other' }] });

function installBridges(cards = openQuestion()) {
  cardsRuntime.store = { read: () => cards };
  briefRuntime.api = { read: () => briefState() };
  projectRuntime.api = { stateOf: () => projectState() };
}

function restoreBridges() {
  cardsRuntime.store = undefined;
  briefRuntime.api = undefined;
  projectRuntime.api = undefined;
}

test('a real user message settles the open card, the waiting brief card and this conversation\'s proposals', async () => {
  const calls = [];
  const { emit } = host(calls);
  installBridges();
  try {
    assert.equal(cardsDigest(openQuestion()).find(card => card.id === 'q').interactive, true);
    emit({ id: 's1', header: {} }, message('user'));
    await flush();
    assert.deepEqual(calls.map(line => line.split(' ')[0]), ['/deep-ptc-card-act', '/deep-ptc-brief', '/deep-ptc-project']);
    assert.match(calls[0], /"id":"q".*"action":"unanswer"/u);
    assert.match(calls[0], /"rev":1/u);
    assert.match(calls[1], /"op":"unanswer"/u);
    assert.match(calls[2], /"proposal":"P1"/u);
    assert.doesNotMatch(calls[2], /"proposal":"P2"/u, 'another conversation\'s proposal stays');
  } finally { restoreBridges(); }
});

test('the plugin\'s own source and a rewritten message are not the user\'s own words', async () => {
  const calls = [];
  const { emit } = host(calls);
  installBridges();
  try {
    emit({ id: 's1', header: {} }, message('card'));
    await flush();
    emit({ id: 's1', header: {} }, message('user', { op: 'replace', startSeq: 1, endSeq: 1 }));
    await flush();
    assert.equal(calls.length, 0, 'a card answer and a rewritten message settle nothing');
  } finally { restoreBridges(); }
});

test('cards are a Deep PTC conversation\'s; other presets settle nothing', async () => {
  const calls = [];
  installBridges();
  try {
    const { emit } = host(calls, 'standard');
    emit({ id: 's1', header: {} }, message('user'));
    await flush();
    assert.equal(calls.length, 0);
  } finally { restoreBridges(); }
});
