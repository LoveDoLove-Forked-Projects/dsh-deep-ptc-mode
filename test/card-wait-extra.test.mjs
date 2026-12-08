import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { installCardWait } from '../lib/interaction/card-wait.mjs';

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

test('the pending-card sentinel error does not release the card wait', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  waits.viewing('s1');
  waits.received('s1', 'brief:2');
  const abort = new AbortController();
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: abort.signal };
  const child = { agent, name: 'ui_card', callId: 'child', rootCallId: root.callId, parent: root };
  let open = true;
  waits.add(child, () => open, 'brief:2');
  const result = { isError: true, content: [{ type: 'text', text: 'Awaiting a card decision. Resume in the next model step.' }] };
  let resumed = false;
  const posted = host.listeners.get('tools/post-execute')(root, result, () => { resumed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resumed, false, 'the step stays open while the card waits');
    open = false;
    waits.changed();
    await posted;
    assert.equal(resumed, true);
  } finally { abort.abort(); }
});


// --- #69: a card that never reaches the screen must not hold the turn forever ---

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a failed root releases its guard and preserves the error with or without a receipt', async () => {
  for (const shown of [false, true]) {
    const host = fakeHost(), agent = waitingAgent();
    const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
    waits.viewing('s1');
    const abort = new AbortController();
    const root = { agent, callId: 'root', signal: abort.signal };
    const child = { agent, name: 'ask_user', callId: 'child', rootCallId: root.callId, parent: root };
    waits.add(child, () => true, 'brief:2');
    if (shown) waits.received('s1', 'brief:2');
    const result = { isError: true, content: 'original' };
    const done = host.listeners.get('tools/post-execute')(root, result, () => result);
    try {
      assert.equal(await Promise.race([done, sleep(80)]), result);
      assert.equal(host.listeners.get('tools/pre-execute')(child, () => 'allow'), 'allow');
    } finally { abort.abort(); }
  }
});

test('a card the view never reported drawing ends the turn instead of hanging (#69)', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  waits.viewing('s1');
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => true, 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  await assert.rejects(post(root, {}, () => {}), error => error.code === 'CARD_NOT_DELIVERED');
});

test('once the view reports the card drawn, the wait for the answer is unbounded again', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
  waits.viewing('s1');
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
  waits.viewing('s1');
  const agent = waitingAgent();
  const root = { agent, callId: 'root', signal: new AbortController().signal };
  waits.add({ agent, callId: 'n', rootCallId: 'root', parent: {} }, () => true, 'brief:3');
  waits.received('s1', 'brief:2');
  const post = host.listeners.get('tools/post-execute');
  await assert.rejects(post(root, {}, () => {}), error => error.code === 'CARD_NOT_DELIVERED');
});

test('without a connected view the wait keeps its old, unbounded meaning', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 25 });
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
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 10, leakMs: 30 });
  waits.viewing('s1');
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

test('only reconnecting the waiting session starts its delivery clock', async () => {
  const host = fakeHost(), agent = waitingAgent();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
  const root = { agent, callId: 'root' };
  waits.add(root, () => true, 'brief:1');
  waits.viewing('elsewhere');
  const result = host.listeners.get('tools/post-execute')(root, {}, () => 'ok').catch(e => e.code);
  assert.equal(await Promise.race([result, sleep(60)]), undefined);
  waits.viewing('s1');
  assert.equal(await result, 'CARD_NOT_DELIVERED');
});

test('a receipt never covers another batch member, revision or unkeyed card', async () => {
  for (const key of ['card:b:2', 'card:a:2', undefined]) {
    const host = fakeHost(), agent = waitingAgent();
    const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
    const root = { agent, callId: 'root' };
    waits.viewing('s1');
    waits.add(root, () => true, key);
    waits.add(root, () => true, 'card:a:1');
    waits.received('s1', 'card:a:1');
    await assert.rejects(host.listeners.get('tools/post-execute')(root, {}, () => {}), { code: 'CARD_NOT_DELIVERED' });
  }
});

test('an updated review needs a new receipt even if the previous item was delivered early', async () => {
  const host = fakeHost(), agent = waitingAgent();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
  const root = { agent, callId: 'root' };
  let rev = 1;
  waits.viewing('s1');
  waits.received('s1', 'brief:1');
  waits.add(root, () => true, () => 'brief:' + rev);
  const result = host.listeners.get('tools/post-execute')(root, {}, () => 'ok').catch(e => e.code);
  assert.equal(await Promise.race([result, sleep(60)]), undefined);
  rev++;
  waits.changed();
  assert.equal(await result, 'CARD_NOT_DELIVERED');
});

test('background work has no delivery clock and direct pipeline failures release root guards', async () => {
  const host = fakeHost(), agent = waitingAgent();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
  const root = { agent, callId: 'root' };
  waits.viewing('s1');
  let working = true;
  waits.add(root, () => working, null);
  const result = host.listeners.get('tools/post-execute')(root, {}, () => 'ok').catch(e => e.code);
  assert.equal(await Promise.race([result, sleep(60)]), undefined);
  working = false;
  waits.changed();
  assert.equal(await result, 'ok');
  waits.add(root, () => true, 'brief:1');
  host.listeners.get('tools/result')(root, { isError: true });
  assert.equal(await host.listeners.get('tools/post-execute')(root, {}, () => 'clean'), 'clean');
});


test('a session recovers after one card never arrived (#69)', async () => {
  const host = fakeHost();
  const waits = installCardWait(host.ctx, () => () => {}, { deadlineMs: 20 });
  waits.viewing('s1');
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

