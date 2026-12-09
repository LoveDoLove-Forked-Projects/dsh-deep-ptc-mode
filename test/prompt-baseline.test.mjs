import test from 'node:test';
import assert from 'node:assert/strict';
import { BASELINE_EVENT, installPromptBaseline, joinSections } from '../lib/context/prompt-baseline.mjs';

function setup({ log = [], seriesStart = () => true } = {}) {
  const on = new Map();
  const saved = [];
  const ctx = { logger: { warn() {} }, on: (name, fn) => on.set(name, fn) };
  const session = { surface: { nodes: [] }, eventAt: seq => log[seq], get seq() { return log.length; } };
  const record = (target, type, data) => { saved.push(data); log.push({ type, data }); return true; };
  const baseline = installPromptBaseline(ctx, { enabled: target => target === session, record, seriesStart });
  const agent = { session };
  const assemble = async sections => {
    const result = { sections: sections.map(row => ({ ...row })), variables: { cwd: '/w' } };
    return on.get('system-prompt/assemble')({}, { agent }, async () => result);
  };
  const preStep = () => on.get('agent/pre-step')({ agent }, async () => 'next');
  const compacted = (data = {}) => on.get('session/event')(session, { type: 'compaction/end', data });
  return { session, saved, baseline, assemble, preStep, compacted, log };
}

const text = result => joinSections(result.sections);

test('the system prompt stays frozen until a compaction starts a new series', async () => {
  const t = setup();
  const first = await t.assemble([{ name: 'persona', text: 'You work in {{cwd}}.' }, { name: 'creative', text: '' }]);
  assert.equal(text(first), 'You work in /w.');
  assert.equal(t.saved.length, 1);

  const changed = await t.assemble([{ name: 'persona', text: 'You work in {{cwd}}.' }, { name: 'creative', text: 'Deep creative mode is on.' }]);
  assert.equal(text(changed), 'You work in /w.', 'the request still sends the baseline');
  assert.ok(changed.sections.every(row => row.interpolate === false));
  assert.deepEqual(t.baseline.view(t.session).live, { persona: 'You work in /w.', creative: 'Deep creative mode is on.' });

  await t.preStep();
  assert.equal(text(changed), 'You work in /w.', 'no compaction, no rewrite');
  t.compacted({ error: 'failed' });
  await t.preStep();
  assert.equal(text(changed), 'You work in /w.');

  t.compacted();
  await t.preStep();
  assert.equal(text(changed), 'You work in /w.\n\nDeep creative mode is on.', 'the rebase rewrites the step’s own sections');
  assert.equal(t.saved.length, 2);
  const view = t.baseline.view(t.session);
  assert.deepEqual(view.baseline, view.live);
  assert.notEqual(t.saved[0].id, t.saved[1].id);
});

test('a rebase waits for the request that starts a new series', async () => {
  let fresh = false;
  const t = setup({ seriesStart: () => fresh });
  await t.assemble([{ name: 'a', text: 'A' }]);
  const step = await t.assemble([{ name: 'a', text: 'A2' }]);
  t.compacted();
  await t.preStep();
  assert.equal(text(step), 'A');
  fresh = true;
  await t.preStep();
  assert.equal(text(step), 'A2');
});

test('a restarted host restores the saved baseline only when it matches the prompt it sent', async () => {
  const system = text => ({ type: 'system/message', data: { message: { content: [{ type: 'text', text }] } } });
  const saved = { type: BASELINE_EVENT, data: { id: 'kept', sections: [{ name: 'a', text: 'OLD' }] } };
  const restored = setup({ log: [system('OLD'), saved] });
  restored.session.surface.nodes.push(0);
  assert.equal(text(await restored.assemble([{ name: 'a', text: 'NEW' }])), 'OLD');
  assert.equal(restored.baseline.view(restored.session).id, 'kept');
  assert.equal(restored.saved.length, 0);

  const mismatch = setup({ log: [system('SOMETHING ELSE'), saved] });
  mismatch.session.surface.nodes.push(0);
  assert.equal(text(await mismatch.assemble([{ name: 'a', text: 'NEW' }])), 'NEW');
  assert.equal(mismatch.saved.length, 1);
});

test('a released session is assembled from the live sections again', async () => {
  const t = setup();
  await t.assemble([{ name: 'a', text: 'A' }]);
  t.baseline.release(t.session);
  assert.equal(t.baseline.view(t.session), undefined);
  // The next assembly starts a new baseline from what is live.
  assert.equal(text(await t.assemble([{ name: 'a', text: 'B' }])), 'B');
});

test('#80: the baseline waits for the tool catalog fold and freezes the folded text', async () => {
  const { sdkFoldRuntime } = await import('../lib/tools/sdk-fold.mjs');
  const token = {};
  sdkFoldRuntime.loading.add(token);
  try {
    const t = setup();
    const full = [{ name: 'persona', text: 'P' }, { name: 'tools:sdk', text: 'FULL CATALOG' }];
    const early = await t.assemble(full);
    assert.equal(text(early), 'P\n\nFULL CATALOG', 'sent as assembled while the fold loads');
    assert.equal(t.saved.length, 0, 'nothing frozen yet');
    assert.equal(t.baseline.view(t.session), undefined);

    sdkFoldRuntime.fold = assembly => ({ ...assembly, sections: assembly.sections.map(row => row.name === 'tools:sdk' && row.text === 'FULL CATALOG' ? { ...row, text: 'FOLDED' } : row) });
    sdkFoldRuntime.loading.delete(token);
    const later = await t.assemble(full);
    assert.equal(text(later), 'P\n\nFOLDED', 'the frozen prompt is the folded one, whatever order the listeners ran in');
    assert.deepEqual(t.saved[0].sections.map(row => row.text), ['P', 'FOLDED']);
    const again = await t.assemble(full);
    assert.equal(text(again), 'P\n\nFOLDED');
    assert.deepEqual(t.baseline.view(t.session).live, t.baseline.view(t.session).baseline, 'no flip-flop between folded and full');
  } finally {
    sdkFoldRuntime.loading.delete(token);
    sdkFoldRuntime.fold = undefined;
  }
});
