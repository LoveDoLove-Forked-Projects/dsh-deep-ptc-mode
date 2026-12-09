// The shared layer pieces (lib/layer.mjs) keep the behaviour each layer had when it wrote them itself.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRuntime, registerProjection, startLayer } from '../lib/core/layer.mjs';

function host({ refusals = 0, failApply } = {}) {
  const disposers = [];
  const warnings = [];
  let calls = 0;
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    effect(register) { const dispose = register(); disposers.push(dispose); return dispose; },
    sessionProjections: { async register(definition) {
      calls += 1;
      if (calls <= refusals) throw new Error(`refused ${calls}`);
      return { key: definition.key, disposed: false, dispose() { this.disposed = true; } };
    } },
    plugin(plugin) {
      const done = Promise.resolve().then(() => { if (failApply) throw new Error(failApply); return plugin.apply(ctx); });
      return { await: () => done };
    },
  };
  return { ctx, warnings, disposers, calls: () => calls, dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose(); } };
}

test('startLayer logs the layer\'s own message and never rejects', async () => {
  const failing = host({ failApply: 'no commands service' });
  await assert.doesNotReject(startLayer(failing.ctx, { name: 'x', apply() {} }, 'Deep PTC: conversation cards are off (%s)'));
  assert.deepEqual(failing.warnings, [['Deep PTC: conversation cards are off (%s)', 'no commands service']]);
  const working = host();
  assert.equal(await startLayer(working.ctx, { name: 'x', apply: () => 'installed' }, 'unused (%s)'), 'installed');
  assert.deepEqual(working.warnings, []);
});

test('registerProjection disposes with the layer, and retries only when asked', async () => {
  const once = host();
  const projection = await registerProjection(once.ctx, { key: 'k' });
  once.dispose();
  assert.equal(projection.disposed, true);

  const refusedOnce = host({ refusals: 1 });
  await assert.rejects(registerProjection(refusedOnce.ctx, { key: 'k' }), /refused 1/u, 'one attempt by default');

  const flaky = host({ refusals: 2 });
  const retries = [];
  const kept = await registerProjection(flaky.ctx, { key: 'k' }, { attempts: 4, backoffMs: 1, dispose: false,
    onRetry: (error, attempt, attempts, wait) => retries.push([error.message, attempt, attempts, wait]) });
  assert.deepEqual(retries, [['refused 1', 1, 4, 1], ['refused 2', 2, 4, 2]], 'the wait grows with each attempt');
  flaky.dispose();
  assert.equal(kept.disposed, false, 'dispose: false leaves it to the caller');

  const hopeless = host({ refusals: 9 });
  await assert.rejects(registerProjection(hopeless.ctx, { key: 'k' }, { attempts: 3, backoffMs: 0 }), /refused 3/u, 'the last refusal is thrown');
});

test('bindRuntime resets the bridge only while it still holds this install\'s values', () => {
  const bridge = { read: () => 'blank', append: undefined };
  const older = host();
  const newer = host();
  const read1 = () => 1;
  const read2 = () => 2;
  bindRuntime(older.ctx, bridge, { read: read1, append: 'a1' }, { read: () => 'blank', append: undefined });
  bindRuntime(newer.ctx, bridge, { read: read2, append: 'a2' }, { read: () => 'blank', append: undefined });
  older.dispose();
  assert.equal(bridge.read, read2, 'a reload keeps its own values');
  newer.dispose();
  assert.equal(bridge.read(), 'blank');
  assert.equal(bridge.append, undefined);
  const plain = {};
  const solo = host();
  bindRuntime(solo.ctx, plain, { api: 'x' });
  solo.dispose();
  assert.deepEqual(plain, { api: undefined }, 'by default every key goes back to undefined');
});
