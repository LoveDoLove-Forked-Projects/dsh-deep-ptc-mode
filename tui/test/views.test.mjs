import assert from 'node:assert/strict';
import test from 'node:test';
import { briefView, cardsView, composeView, isPending, projectView, sleepView, skillsView } from '../lib/views.js';

const item = (id, section, text, extra = {}) => ({ id, section, text, basis: 'user', status: 'open', ...extra });

test('the brief view marks the pending item, the acceptance progress and the change proposal', () => {
  const state = { rev: 4, items: [
    item('G1', 'goal', '第一件事', { basis: 'confirmed' }),
    item('G2', 'goal', '第二件事'),
    item('C1', 'constraint', '只改客户端', { basis: 'confirmed' }),
    item('A1', 'acceptance', '打开检查', { basis: 'confirmed', status: 'done' }),
    item('A2', 'acceptance', '第二条验收'),
    item('K1', 'context', '背景'),
  ], proposal: { id: 'p5', kind: 'revoke', target: 'G2', title: '不做第二件事', rows: [
    { id: 'G2', section: 'goal', text: '第二件事', action: 'remove' },
    { id: 'C1', section: 'constraint', text: '只改客户端', action: 'remove', because: '只服务第二件事' },
  ] } };
  const view = briefView(state, 's1');
  assert.equal(view.available, true);
  assert.equal(view.rev, 4);
  assert.equal(view.title, '第一件事');
  assert.equal(view.pending.id, 'G2');
  assert.equal(view.pending.options.length, 0);
  assert.deepEqual(view.acceptance, { done: 1, total: 2, open: ['A2'] });
  assert.equal(view.proposal.rows[1].because, '只服务第二件事');
  assert.deepEqual(view.groups.map(group => group.section), ['goal', 'constraint', 'acceptance', 'context']);
  assert.equal(briefView(undefined, 's1').available, false);
});

test('a revising brief has no pending item, and isPending ignores done and confirmed rows', () => {
  const state = { rev: 1, revising: { item: { id: 'G1' }, feedback: 'x' }, items: [item('G1', 'goal', 'A')] };
  assert.equal(briefView(state, 's').pending, undefined);
  assert.equal(isPending({ status: 'done', basis: 'user' }), false);
  assert.equal(isPending({ status: 'open', basis: 'confirmed' }), false);
  assert.equal(isPending({ status: 'open', basis: 'inferred' }), true);
});

test('the project view keeps this session proposals and reports stale ones', () => {
  const state = { path: 'D:\\p\\PROJECT-CARDS.md', exists: true, cards: [{ id: 'c1', kind: 'setting', title: '技术栈', items: ['a', 'b'] }],
    proposals: [
      { id: 'P1', card: 'c1', title: '运行时', session: 's1', review: { options: [{ value: 'v1', label: 'A' }] } },
      { id: 'P2', card: 'c1', title: '外来的', session: 'other' },
    ] };
  const view = projectView(state, 's1');
  assert.equal(view.cards[0].count, 2);
  assert.deepEqual(view.proposals.map(p => p.id), ['P1']);
  assert.deepEqual(view.pending.options.map(o => o.value), ['v1']);
  assert.equal(projectView(undefined, 's1').available, false);
});

test('the card view keeps the latest version of each card and surfaces the newest interactive one', () => {
  const state = { versions: [
    { id: 'q1', rev: 1, kind: 'question', phase: 'open', questions: [{ id: 'a', prompt: '选择', options: [{ value: 'x', label: 'X' }] }], posted: 30 },
    { id: 'c1', rev: 1, kind: 'card', phase: 'open', blocks: [{ type: 'choice', name: 'mode', label: '模式', options: [{ value: 'fast', label: '快' }] }], actions: [{ id: 'go', label: '开始' }], posted: 20 },
    { id: 'q2', rev: 1, kind: 'question', phase: 'open', questions: [{}], posted: 40 },
    { id: 'q2', rev: 2, kind: 'question', phase: 'answered', posted: 41 },
  ] };
  const view = cardsView(state);
  assert.equal(view.latest.id, 'q1', 'the newest interactive open version wins; a later answered version closes its card');
  assert.equal(view.all.length, 3);
  assert.equal(view.all.find(card => card.id === 'q2').rev, 2);
  assert.equal(view.all.find(card => card.id === 'q2').interactive, false);
  assert.equal(cardsView(undefined).available, false);
});

test('sleep, skills and the composed waiting count', () => {
  assert.deepEqual(sleepView({ on: true, phase: 'running', objective: '做完了' }), { available: true, on: true, phase: 'running', objective: '做完了', answered: 0, rounds: 0 });
  assert.deepEqual(skillsView({ phase: 'deciding', skills: [{ name: 'a' }, { name: 'b', decision: 'keep' }] }).skills.map(s => s.decision), ['', 'keep']);
  const view = composeView({
    deepPtcBrief: { rev: 1, items: [item('G1', 'goal', 'A')] },
    deepPtcProject: { path: 'p', exists: true, cards: [], proposals: [{ id: 'P1', card: 'c1', title: 'T', session: '' }] },
    deepPtcCards: { versions: [{ id: 'q1', rev: 1, phase: 'open', questions: [{}], posted: 1 }] },
  }, 's1');
  assert.equal(view.waiting, 3);
  assert.equal(view.balance.available, false);
  assert.match(view.balance.note, /2\.7\.4/u);
});

test('a settled review keeps its marker and is no longer the pending card', () => {
  const view = briefView({ rev: 2, items: [item('G1', 'goal', '做导出')], messages: [], reviewSettled: { rev: 2, at: 1 } });
  assert.equal(view.reviewSettled.rev, 2);
  assert.equal(view.pending.id, 'G1', 'the item stays in the brief for the re-ask');
});
