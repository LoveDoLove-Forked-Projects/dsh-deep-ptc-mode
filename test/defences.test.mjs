// Failures that must stay inside Deep PTC: a host that throws synchronously from appendPluginRecord
// (#49 ended the whole host from a timer), and hooks a reloaded layer must not lose.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guarded, quietly, warnWith } from '../lib/core/quiet.mjs';
import { createApi } from '../lib/creative/virtual-dsh.mjs';
import { ledgerRuntime as cardsRuntime } from '../lib/interaction/ledger.mjs';
import { install as installSleep } from '../lib/sleep/sleep-context.mjs';
import { taskRuntime } from '../lib/tasks/task-tool.mjs';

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
  let state = { on: true, phase: 'running' };
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); if (typeof dispose === 'function') disposers.push(dispose); return dispose; },
    on(name, listener) { (listeners.get(name) ?? listeners.set(name, new Set()).get(name)).add(listener); return () => listeners.get(name).delete(listener); },
    sessionProjections: { async register(definition) { return { stateOf: () => ({ ...definition.init(), ...state }), dispose() {} }; } },
    commands: { register() {} },
    systemPrompt: { context() {}, section() { return () => {}; } },
    get: name => (name === 'agentPresets' ? { presetForSession: () => 'deep-ptc' } : undefined),
  };
  return {
    ctx, warnings, install: () => installSleep(ctx, async () => records),
    setState: next => { state = { ...state, ...next }; },
    emit: (name, ...args) => { for (const listener of listeners.get(name) ?? []) listener(...args); },
    dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose(); },
  };
}

test('disposing an older deep sleep layer keeps the hooks of the layer installed after it', async () => {
  const first = sleepHost(() => {});
  const second = sleepHost(() => {});
  await first.install();
  const hooksOfFirst = taskRuntime.sleep;
  await second.install();
  const hooksOfSecond = taskRuntime.sleep;
  assert.notEqual(hooksOfFirst, hooksOfSecond);
  first.dispose();
  assert.equal(taskRuntime.sleep, hooksOfSecond, 'the reload keeps its own hooks');
  second.dispose();
  assert.equal(taskRuntime.sleep, undefined);
});
