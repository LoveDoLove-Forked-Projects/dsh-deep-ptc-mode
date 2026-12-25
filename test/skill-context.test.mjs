import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAtCompaction } from '../lib/skill/skill-context.mjs';
import { applySkillCommand, blankSkillState } from '../lib/skill/skill-card.mjs';
import { SKILL_DISABLED_MARK, SKILL_KEPT_KIND } from '../lib/skill/skill-release.mjs';

const result = (seq, name) => ({ seq, type: 'tool/result', data: { callId: 'call-' + seq, name: 'skill', message: {
  role: 'tool', name: 'skill', content: [{ type: 'text', text: `<skill_content name="${name}">${name} body</skill_content>` }] } } });

// A session whose visible history holds the given skill results; `absorbed` were folded into the checkpoint.
function setup({ rows, events, deepPtc = true }) {
  const log = new Map(events.map(event => [event.seq, event]));
  const calls = [];
  const session = {
    id: 's1', header: { agentPreset: deepPtc ? 'deep-ptc' : 'standard' }, surface: { nodes: events.map(event => event.seq) },
    eventAt: seq => log.get(seq),
    append(type, data, opts) {
      const seq = 100 + calls.length;
      calls.push({ type, data, opts, seq });
      return { seq };
    },
  };
  let state = { ...blankSkillState({ agentPreset: 'deep-ptc' }), skills: rows };
  const saved = [];
  const projection = { stateOf: () => state };
  const save = (_session, next) => { saved.push(next); state = next; };
  const agent = { session, inbox: { nextStep: [] } };
  return { session, agent, calls, saved, projection, save, set: next => { state = next; }, get: () => state };
}

const row = (name, seqs, enabled = true) => ({ name, description: name + ' files', enabled, loadedTurn: 1, callId: '', seqs });
const ctx = (skills = {}) => ({
  logger: { warn() {} },
  get: name => name === 'skills' ? { get: async skill => skills[skill] } : undefined,
});
const store = { hidden: () => [] };

test('with nobody to ask, every loaded skill stays and nothing is rewritten', async () => {
  const t = setup({ rows: [row('office', [2])], events: [result(2, 'office')] });
  await decideAtCompaction(ctx(), { ...t, store, presence: { connected: () => false } }, { agent: t.agent, session: t.session });
  assert.equal(t.calls.length, 0);
  assert.equal(t.saved[0].decision.open, true, 'the question is posted before the wait');
  assert.equal(t.get().decision, null);
  assert.deepEqual(t.get().skills.map(skill => [skill.name, skill.enabled, skill.seqs]), [['office', true, [2]]]);
});

test('auto-keep skips the card, wait and receipt while restoring loaded skills (#115)', async () => {
  const t = setup({ rows: [row('office', [2], false), row('pdf', [3])], events: [result(2, 'office')] });
  const skills = { pdf: { name: 'pdf', content: 'current PDF', invocation: { modelInvocable: true } } };
  let auto = true;
  const runtime = { ...t, store, autoKeepSkills: () => auto, presence: { connected: () => assert.fail('must skip the wait') } };
  const input = { agent: t.agent, session: t.session };
  await decideAtCompaction(ctx(skills), runtime, input);
  assert.deepEqual(t.saved.map(state => state.decision), [null]);
  assert.deepEqual(t.calls.map(call => call.data.source.kind), [SKILL_KEPT_KIND]);
  assert.deepEqual(t.get().skills.map(skill => [skill.name, skill.enabled]), [['office', true], ['pdf', true]]);
  t.session.surface.nodes.push(t.calls[0].seq);
  auto = false;
  runtime.presence = { connected: () => false };
  await decideAtCompaction(ctx(skills), runtime, input);
  assert.equal(t.saved[1].decision.open, true);
});

test('a released skill leaves a marker in place; a kept one stays untouched', async () => {
  const t = setup({ rows: [row('office', [2]), row('pdf', [3])], events: [result(2, 'office'), result(3, 'pdf')] });
  const presence = { connected: () => true, delivered: () => true };
  const pending = decideAtCompaction(ctx(), { ...t, store, presence, pollMs: 5 }, { agent: t.agent, session: t.session });
  await new Promise(resolve => setTimeout(resolve, 20));
  const id = t.get().decision.id;
  t.set(applySkillCommand(applySkillCommand(t.get(), JSON.stringify({ action: 'set', name: 'office', enabled: false })), JSON.stringify({ action: 'decide', id })));
  await pending;
  assert.equal(t.calls.length, 2, 'one release marker and one confirmed selection receipt');
  assert.equal(t.calls[1].type, 'user/message');
  assert.equal(t.calls[1].data.source.kind, 'deep-ptc-skill-decision');
  const line = t.calls[1].data.content[0].text.split('\n')[1];
  assert.deepEqual(JSON.parse(line.slice('[Deep PTC result] '.length)), {
    v: 1, kind: 'skill-retention', id, event: 'confirmed', via: 'dock', kept: ['pdf'], released: ['office'],
  });
  assert.equal(t.calls[0].type, 'tool/result');
  assert.ok(t.calls[0].data.message.content[0].text.startsWith(SKILL_DISABLED_MARK));
  assert.match(t.calls[0].data.message.content[0].text, /ref=s2/u);
  assert.deepEqual(t.calls[0].opts, { surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, sourceEventSeqs: [2] });
  assert.deepEqual(t.get().skills.map(skill => skill.name), ['pdf']);
  assert.equal(t.get().decision, null);
});

test('a kept skill the checkpoint absorbed is added again in its current version', async () => {
  const t = setup({ rows: [row('office', [2])], events: [] });
  const skills = { office: { name: 'office', content: 'current office body', invocation: { modelInvocable: true } } };
  await decideAtCompaction(ctx(skills), { ...t, store, presence: { connected: () => false } }, { agent: t.agent, session: t.session });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].type, 'user/message');
  assert.equal(t.calls[0].opts.surfaceOp, 'append');
  assert.equal(t.calls[0].data.source.kind, SKILL_KEPT_KIND);
  assert.match(t.calls[0].data.content[0].text, /current office body/u);
  assert.deepEqual(t.get().skills[0].seqs, [t.calls[0].seq]);
});

test('older copies of a kept skill give way to markers; a skill that is gone is dropped', async () => {
  const t = setup({ rows: [row('office', [2, 4]), row('retired', [])], events: [result(2, 'office'), result(4, 'office')] });
  await decideAtCompaction(ctx(), { ...t, store, presence: { connected: () => false } }, { agent: t.agent, session: t.session });
  assert.deepEqual(t.calls.map(call => call.opts.surfaceOp.startSeq), [2]);
  assert.deepEqual(t.get().skills.map(skill => [skill.name, skill.seqs]), [['office', [4]]]);
});

test('a card that never reaches the screen keeps every skill after the delivery window', async () => {
  const t = setup({ rows: [row('office', [2], false)], events: [result(2, 'office')] });
  const presence = { connected: () => true, delivered: () => false };
  await decideAtCompaction(ctx(), { ...t, store, presence, deliveryMs: 10, pollMs: 5 }, { agent: t.agent, session: t.session });
  assert.equal(t.calls.length, 0);
  assert.equal(t.get().skills[0].enabled, true);
});

test('a message from the user ends the wait and keeps every skill', async () => {
  const t = setup({ rows: [row('office', [2])], events: [result(2, 'office')] });
  t.agent.inbox.nextStep.push({ source: { kind: 'user' } });
  const presence = { connected: () => true, delivered: () => true };
  await decideAtCompaction(ctx(), { ...t, store, presence, pollMs: 5 }, { agent: t.agent, session: t.session });
  assert.equal(t.calls.length, 0);
  assert.equal(t.get().decision, null);
});

test('a non-Deep-PTC session and a session without skills are left alone', async () => {
  for (const t of [setup({ rows: [row('office', [2])], events: [result(2, 'office')], deepPtc: false }), setup({ rows: [], events: [] })]) {
    await decideAtCompaction(ctx(), { ...t, store, presence: { connected: () => true } }, { agent: t.agent, session: t.session });
    assert.equal(t.calls.length, 0);
    assert.equal(t.saved.length, 0);
  }
});
