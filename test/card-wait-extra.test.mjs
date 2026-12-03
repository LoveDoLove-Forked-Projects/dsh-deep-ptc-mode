import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { installCardWait } from '../lib/card-wait.mjs';

// The host stand-in from test/card-wait.test.mjs, kept separate so this file documents #69 alone.
function fakeHost() {
  const events = new EventEmitter();
  const listeners = new Map();
  return { listeners, ctx: {
    on: (name, listener) => { listeners.set(name, listener); events.on(name, listener); return () => events.off(name, listener); },
    effect: fn => fn(),
  } };
}
const waitingAgent = () => ({ id: 'a1', session: { id: 's1' }, inbox: { nextStep: [] } });


// --- #69: a card that never reaches the screen must not hold the turn forever ---

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a card the view never reported drawing ends the turn instead of hanging (#69)', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => true, 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  await assert.rejects(post(root, {}, () => {}), error => error.code === 'CARD_NOT_DELIVERED');
});

test('once the view reports the card drawn, the wait for the answer is unbounded again', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  let open = true;
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => open, 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  let resumed = false;
  const posted = post(root, {}, () => { resumed = true; });
  waits.received('s1', 'brief:2');
  await sleep(90);
  assert.equal(resumed, false, 'a drawn card may be answered however late');
  open = false;
  waits.changed();
  await posted;
  assert.equal(resumed, true);
});

test('a receipt for another card does not release this card\'s delivery window', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => true, 'brief:3');
  waits.received('s1', 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  await assert.rejects(post(root, {}, () => {}), error => error.code === 'CARD_NOT_DELIVERED');
});

test('without a connected view the wait keeps its old, unbounded meaning', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25, clientCount: () => 0 });
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  let open = true;
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => open, 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  let resumed = false;
  const posted = post(root, {}, () => { resumed = true; });
  await sleep(90);
  assert.equal(resumed, false, 'DSH Go and headless runs can never send a receipt');
  open = false;
  waits.changed();
  await posted;
  assert.equal(resumed, true);
});

test('a delivery counter that never cleared stops blocking the wait', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 500, leakMs: 15 });
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  let open = true;
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => open, 'brief:2');
  waits.delivering('s1');   // a click that never cleared
  open = false;
  const post = host.listeners.get('tools/post-execute');
  let resumed = false;
  const posted = post(root, {}, () => { resumed = true; });
  await sleep(90);
  await posted;
  assert.equal(resumed, true, 'the leaked delivery no longer holds the turn');
});


test('a session recovers after one card never arrived (#69)', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
  const agent = waitingAgent();
  const post = host.listeners.get('tools/post-execute');
  // First card: the conversation view never reports drawing it, so the turn ends instead of hanging.
  const first = { agent, callId: 'root1', signal: new AbortController().signal };
  waits.add({ agent, callId: 'n1', rootCallId: 'root1', parent: {} }, () => true, 'brief:1');
  await assert.rejects(post(first, {}, () => {}), error => error.code === 'CARD_NOT_DELIVERED');
  // The next card in the same session: delivered, and it waits for the answer as before.
  const second = { agent, callId: 'root2', signal: new AbortController().signal };
  let open = true;
  waits.add({ agent, callId: 'n2', rootCallId: 'root2', parent: {} }, () => open, 'brief:2');
  let resumed = false;
  const posted = post(second, {}, () => { resumed = true; });
  waits.received('s1', 'brief:2');
  await sleep(80);
  assert.equal(resumed, false, 'the next card in the same session is not poisoned by the failure');
  open = false;
  waits.changed();
  await posted;
  assert.equal(resumed, true, 'and it ends as soon as the answer arrives');
});

