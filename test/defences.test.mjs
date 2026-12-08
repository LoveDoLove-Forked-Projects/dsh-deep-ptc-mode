// Failures that must stay inside Deep PTC: a host that throws synchronously from appendPluginRecord
// (#49 ended the whole host from a timer), and hooks a reloaded layer must not lose.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guarded, quietly, warnWith } from '../lib/core/quiet.mjs';
import { createApi } from '../lib/creative/virtual-dsh.mjs';
import { cardsRuntime } from '../lib/cards/cards-context.mjs';
import { install as installSleep } from '../lib/sleep/deep-sleep.mjs';
import { SLEEP_EVENT } from '../lib/sleep/deep-sleep-state.mjs';

const refused = () => { throw new Error('session "x" cannot append outside a SessionStore'); };

test('quietly catches a synchronous throw as well as a rejection; guarded catches a synchronous throw', async () => {
  const seen = [];
  assert.equal(await quietly(refused, error => seen.push(error.message)), undefined);
  assert.equal(await quietly(async () => { throw new Error('later'); }, error => seen.push(error.message)), undefined);
  assert.equal(await quietly(() => 7), 7);
  assert.equal(guarded(refused, error => seen.push('sync')), undefined);
  assert.equal(guarded(() => 'ok'), 'ok');
  assert.doesNotThrow(() => guarded(refused, () => { throw new Error('the report throws too'); }));
  assert.deepEqual(seen, ['session "x" cannot append outside a SessionStore', 'later', 'sync']);
  const lines = [];
  warnWith({ warn: (...args) => lines.push(args) }, 'a write failed')(new Error('boom'));
  assert.deepEqual(lines, [['Deep PTC: %s (%s)', 'a write failed', 'boom']]);
});

test('a status push the host refuses synchronously neither escapes the timer nor repeats (#49)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-ptc-defence-'));
  const warnings = [];
  const api = createApi({ stateFile: join(dir, 'state.json'), logger: { warn: (...args) => warnings.push(args) } });
  const pushes = [];
  api.watch(() => 'old', session => { pushes.push(session.id); if (session.id === 'refused') refused(); });
  try {
    assert.doesNotThrow(() => api.subscribe({ id: 'refused' }), 'subscribe runs the first tick at once');
    assert.doesNotThrow(() => api.subscribe({ id: 'fine' }));
    // The refused session left the watchers after its first push; the second tick pushes only to the other.
    assert.deepEqual(pushes, ['refused', 'fine']);
  } finally {
    api.close();
  }
});

function sleepHost(records) {
  const listeners = new Map();
  const disposers = [];
  const warnings = [];
  let state = { v: 1, on: true, phase: 'running', rounds: 0 };
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); if (typeof dispose === 'function') disposers.push(dispose); return dispose; },
    on(name, listener) { (listeners.get(name) ?? listeners.set(name, new Set()).get(name)).add(listener); return () => listeners.get(name).delete(listener); },
    sessionProjections: { async register(definition) { return { stateOf: () => ({ ...definition.init(), ...state }), dispose() {} }; } },
    commands: { register() {} },
    systemPrompt: { context() {} },
    get: name => (name === 'agentPresets' ? { presetForSession: () => 'deep-ptc' } : undefined),
  };
  return {
    ctx, warnings, install: () => installSleep(ctx, async () => records),
    setState: next => { state = { ...state, ...next }; },
    emit: (name, ...args) => { for (const listener of listeners.get(name) ?? []) listener(...args); },
    dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose(); },
  };
}

test('deep sleep writes its records quietly: a refused write never reaches the event, the goal or the card', async () => {
  const writes = [];
  const host = sleepHost((session, type, record) => { writes.push(type); refused(); });
  await host.install();
  const session = { id: 's1', header: {} };
  // A goal round while the run goes is recorded; the refusal stays inside.
  assert.doesNotThrow(() => host.emit('session/event', session, { type: 'user/message', data: { source: { kind: 'goal', round: 3 } } }));
  host.setState({ phase: 'confirming' });
  assert.doesNotThrow(() => cardsRuntime.sleep.dismiss({ session }));
  await new Promise(done => setImmediate(done));
  assert.deepEqual(writes, [SLEEP_EVENT, SLEEP_EVENT]);
  assert.equal(host.warnings.length, 2, 'each refused write is logged');
  assert.match(host.warnings[0][1], /deep sleep record was not written/u);
  host.dispose();
});

test('disposing an older deep sleep layer keeps the hooks of the layer installed after it', async () => {
  const first = sleepHost(() => {});
  const second = sleepHost(() => {});
  await first.install();
  const hooksOfFirst = cardsRuntime.sleep;
  await second.install();
  const hooksOfSecond = cardsRuntime.sleep;
  assert.notEqual(hooksOfFirst, hooksOfSecond);
  first.dispose();
  assert.equal(cardsRuntime.sleep, hooksOfSecond, 'the reload keeps its own hooks');
  second.dispose();
  assert.equal(cardsRuntime.sleep, undefined);
});
