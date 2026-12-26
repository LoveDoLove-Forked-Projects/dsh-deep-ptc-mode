import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { readCardInput } from '../lib/cards/cards.mjs';
import { CARD_EXAMPLES_REGISTRATION } from '../lib/cards/card-skill.mjs';

function fixture({ commandResult = { ok: true }, prompt = true, fetch } = {}) {
  let plugin;
  const slots = new Map();
  const calls = [];
  const prompts = [];
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    fetch,
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = { uiConversation: { events: { register() {} } }, locale: { bind: () => key => key, register() {} }, effect: fn => fn(),
    configForms: { get() {}, whileServed: () => () => {} },
    remote: {
      commands: { async execute(...args) { calls.push(args); return commandResult; } },
      ...prompt ? { session: { async prompt(request) { prompts.push(request); return { ok: true }; } } } : {},
    },
    slots: { inject: (name, callback) => callback(), register: (slot, render) => { slots.set(slot.id ?? slot.key, { slot, render }); } },
  };
  ctx.inject = (deps, callback) => callback(ctx);
  plugin.apply(ctx);
  return { cards: slots.get('deep-ptc-cards'), live: slots.get('deep-ptc-cards'), dock: slots.get('deep-ptc-waiting'), calls, prompts };
}

// The built-in samples, as the tool would store them.
const samples = () => [...CARD_EXAMPLES_REGISTRATION.content.matchAll(/```json\n([\s\S]+?)\n```/gu)].map(match => {
  const { card, issues } = readCardInput(JSON.parse(match[1]));
  assert.equal(issues, undefined);
  return { id: JSON.parse(match[1]).id, ...card, phase: 'open' };
});
const sample = id => samples().find(card => card.id === id);

// Cards as versions posted in turn 1 (the current turn) unless a version says otherwise.
const stateOf = (cards, turn = 1) => ({ v: 2, seq: cards.length, turn,
  versions: cards.map((card, index) => ({ rev: index + 1, turn: 1, anchor: 1, ...card })) });
async function render(f, cards, extra = {}) {
  const injected = f.live.slot.inject('session-A');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(f.live.render, { ...injected, node: { data: { anchor: '1' } },
    turn: { turn: 1 }, useProjection: key => key === 'deepPtcCards' ? stateOf(cards) : undefined, ...extra })); });
  return view;
}
const byClass = (view, className) => view.root.findAll(node => node.props?.className === className);
const button = (view, label) => view.root.find(node => node.type === 'button' && node.props.children === label);

test('unsent text survives switching conversations, shares with the dock and never crosses a revision', async () => {
  const f = fixture();
  const question = { id: 'same', kind: 'question', title: 'Ask', phase: 'open',
    questions: [{ id: 'q', type: 'text', prompt: 'Why?' }] };
  const field = view => view.root.findByType('textarea').props;
  const enter = (view, value) => act(async () => field(view).onChange({ target: { value } }));
  let view = await render(f, [question]);
  await enter(view, 'A 的未发送内容\n第二行');
  await act(async () => view.unmount());
  view = await render(f, [question], f.live.slot.inject('session-B'));
  assert.equal(field(view).value, '');
  await enter(view, 'B only');
  await act(async () => view.unmount());
  view = await render(f, [question]);
  assert.equal(field(view).value, 'A 的未发送内容\n第二行');
  let dock;
  await act(async () => { dock = Renderer.create(React.createElement(f.dock.render, {
    ...f.dock.slot.inject('session-A'), useProjection: key => key === 'deepPtcCards' ? stateOf([question]) : undefined,
  })); });
  await act(async () => dock.root.findByProps({ className: 'dpt-wait-row' }).props.onClick());
  assert.equal(field(dock).value, field(view).value);
  await enter(dock, '编辑后');
  assert.equal(field(view).value, '编辑后');
  assert.equal(f.calls.length, 0);
  await act(async () => { dock.unmount(); view.unmount(); });
  view = await render(f, [{ ...question, rev: 2 }]);
  assert.equal(field(view).value, '');
  await act(async () => view.unmount());
  view = await render(f, [question], f.live.slot.inject('session-B'));
  assert.equal(field(view).value, 'B only');
  await act(async () => view.unmount());
});

test('task revision notes and editing mode stay with the right conversation even when React reuses the view', async () => {
  const f = fixture();
  const card = { kind: 'task-confirm', id: 'confirm', phase: 'open', title: 'Ship', items: [{ id: 'G1', section: 'goal', text: 'Check' }] };
  const page = id => React.createElement(f.live.render, { ...f.live.slot.inject(id), node: { data: { anchor: '1' } },
    useProjection: key => key === 'deepPtcCards' ? stateOf([card]) : undefined });
  let view;
  await act(async () => { view = Renderer.create(page('A')); });
  try {
    await act(async () => button(view, 'taskRevise').props.onClick());
    await act(async () => view.root.findByType('input').props.onChange({ target: { value: '先验证' } }));
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: '整体意见' } }));
    await act(async () => view.update(page('B')));
    assert.equal(view.root.findAllByType('textarea').length, 0);
    await act(async () => view.update(page('A')));
    assert.equal(view.root.findByType('input').props.value, '先验证');
    assert.equal(view.root.findByType('textarea').props.value, '整体意见');
    assert.equal(f.calls.length, 0);
    await act(async () => button(view, 'taskSendRevision').props.onClick());
    assert.deepEqual(JSON.parse(f.calls[0][1].slice('/deep-ptc-card-act '.length)).answers,
      { decision: 'revise', note: '整体意见', notes: { G1: '先验证' } });
  } finally { await act(async () => view.unmount()); }
});

test('failed submission keeps a custom answer; retry success clears it, including after remount', async () => {
  const commandResult = { ok: true, value: { result: { kind: 'error', text: 'retry later' } } };
  const f = fixture({ commandResult });
  const question = { kind: 'question', id: 'choice', title: 'Choose', phase: 'open',
    questions: [{ id: 'q', type: 'single', prompt: 'Pick', options: [{ value: 'a', label: 'A' }] }] };
  let view = await render(f, [question]);
  const submit = () => act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  const remount = async () => {
    await act(async () => view.unmount());
    view = await render(f, [question]);
  };
  try {
    await act(async () => view.root.findAllByProps({ role: 'radio' }).at(-1).props.onClick());
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'other text' } }));
    await submit();
    await remount();
    assert.equal(view.root.findByType('textarea').props.value, 'other text');
    commandResult.value.result = { kind: 'success', text: 'saved' };
    await submit();
    await remount();
    assert.equal(view.root.findAllByType('textarea').length, 0);
    assert.equal(f.calls.length, 2);
  } finally { await act(async () => view.unmount()); }
});

test('a host shutdown warning is visible and offers only a revision', async () => {
  const f = fixture();
  const view = await render(f, [{ kind: 'task-confirm', id: 'risk', title: 'Update', phase: 'open',
    requiresHostShutdown: true, items: [{ id: 'G1', section: 'goal', text: 'Install the update' }] }]);
  try {
    assert.equal(byClass(view, 'dpt-tk-host-warning')[0].props.role, 'alert');
    const submit = () => button(view, 'taskSendRevision');
    assert.equal(submit().props.disabled, true);
    assert.ok(!view.root.findAllByType('button').some(b => ['taskConfirm','taskKeep','taskBack'].includes(b.props.children)));
    const field = view.root.findByProps({ placeholder: 'taskReviseNote' });
    await act(async () => field.props.onChange({ target: { value: 'Prepare only' } }));
    await act(async () => submit().props.onClick());
    assert.match(JSON.stringify(f.calls), /revise/);
  } finally { await act(async () => view.unmount()); }
});

test('an unanswered historical decision keeps its label and has no button after reissue', async () => {
  const f = fixture();
  const original = samples().find(card => card.actions?.length);
  const cards = [{ ...original, phase: 'unanswered' }, { ...original, anchor: 2 }];
  const prior = await render(f, cards);
  const next = await render(f, cards, { node: { data: { anchor: '2' } } });
  try {
    assert.equal(byClass(prior, 'dpt-cc')[0].props['data-archived'], 'unanswered');
    assert.match(JSON.stringify(prior.toJSON()), /cardUnanswered/u);
    assert.equal(prior.root.findAllByType('button').filter(b => !b.props.disabled).length, 0);
    assert.equal(byClass(next, 'dpt-cc')[0].props['data-archived'], undefined);
    assert.ok(next.root.findAllByType('button').some(b => !b.props.disabled));
  } finally { await act(async () => { prior.unmount(); next.unmount(); }); }
});

test('a group reports each live decision, excluding display cards and superseded versions', async () => {
  const receipts = [];
  const f = fixture({ fetch: async (_, opts) => { receipts.push(JSON.parse(opts.body).key); return { ok: true }; } });
  const base = samples().find(card => card.actions?.length);
  const view = await render(f, ['a', 'b', 'a', 'display'].map(id =>
    ({ ...base, id, actions: id === 'display' ? [] : base.actions })));
  try { assert.deepEqual(receipts.sort(), ['card:a:3', 'card:b:2']); }
  finally { await act(async () => view.unmount()); }
});

test('every built-in sample renders with all of its blocks', async () => {
  const f = fixture();
  const cards = samples();
  const view = await render(f, cards);
  try {
    assert.equal(byClass(view, 'dpt-cc').length, cards.length);
    const text = JSON.stringify(view.toJSON());
    for (const card of cards) assert.ok(text.includes(card.title), card.title);
    for (const className of ['dpt-cc-stats', 'dpt-cc-rows', 'dpt-cc-track', 'dpt-cc-bars', 'dpt-cc-chart', 'dpt-cc-donut',
      'dpt-cc-steps', 'dpt-cc-table', 'dpt-cc-tags', 'dpt-cc-text', 'dpt-cc-callout', 'dpt-cc-options', 'dpt-cc-input']) {
      assert.ok(byClass(view, className).length > 0, className);
    }
    // Chart values are printed, so colour never carries them alone.
    assert.match(text, /238 KB/u);
    assert.match(text, /57\.8%/u, 'donut legend prints shares');
    assert.match(text, /1,840 \/ 2,310/u, 'progress prints value / max');
  } finally { await act(async () => view.unmount()); }
});

test('cards stay in the history: earlier versions render archived, the newest in the latest turn is live', async () => {
  const f = fixture();
  const card = { id: 'srv', title: '开发服务器', subtitle: '运行中', phase: 'open', actions: [{ id: 'stop', label: '停止', reply: true }] };
  const state = { v: 2, seq: 3, turn: 2, versions: [
    { ...card, rev: 1, turn: 1, subtitle: '启动中' },
    { ...card, rev: 2, turn: 2 },
    { id: 'gone', rev: 3, anchor: 1, turn: 1, title: '旧通知', subtitle: 's', phase: 'dismissed' }] };
  const mount = async turn => {
    let view;
    await act(async () => { view = Renderer.create(React.createElement(f.cards.render, { ...f.cards.slot.inject('session-A'),
      node: { data: { anchor: String(turn) } }, turn: { turn }, useProjection: key => key === 'deepPtcCards' ? state : undefined })); });
    return view;
  };
  const earlier = await mount(1);
  try {
    const archived = byClass(earlier, 'dpt-cc')[0];
    assert.equal(archived.props['data-archived'], 'superseded');
    assert.match(JSON.stringify(earlier.toJSON()), /启动中/u, 'the earlier turn shows the card as it was');
    assert.equal(earlier.root.findAll(node => node.type === 'button' && node.props.children === '停止').length, 0, 'an archive has no buttons');
    const stub = byClass(earlier, 'dpt-cc-stub')[0];
    assert.match(JSON.stringify(stub.props.children), /cardClosedStub/u, 'a closed card collapses to one line');
    await act(async () => stub.props.onClick());
    assert.equal(byClass(earlier, 'dpt-cc').length, 2, 'the closed card can be read again');
  } finally { await act(async () => earlier.unmount()); }
  const latest = await render(f, [], { node: { data: { anchor: '2' } }, useProjection: key => key === 'deepPtcCards' ? state : undefined });
  try {
    assert.equal(byClass(latest, 'dpt-cc')[0].props['data-archived'], undefined);
    assert.equal(button(latest, '停止').props.disabled, false);
  } finally { await act(async () => latest.unmount()); }
  const none = await mount(5);
  assert.equal(none.toJSON(), null, 'a turn without cards draws nothing');
  await act(async () => none.unmount());
});

test('a question card collects every answer and sends it as one command', async () => {
  const f = fixture();
  const question = { id: 'deploy', kind: 'question', title: '选择部署方案', subtitle: '决定下一步', phase: 'open', questions: [
    { id: 'plan', prompt: '用哪种方案？', type: 'single', options: [{ value: 'vps', label: 'VPS' }, { value: 'k8s', label: 'K8s' }], recommended: 'vps' },
    { id: 'extra', prompt: '附加项', type: 'multi', options: [{ value: 'mon', label: '监控' }, { value: 'bak', label: '备份' }] },
    { id: 'note', prompt: '补充说明', type: 'text', optional: true }] };
  const view = await render(f, [question]);
  try {
    const submit = () => view.root.find(node => node.type === 'button' && node.props.type === 'submit');
    assert.equal(submit().props.disabled, true, 'a required question is still open');
    assert.match(JSON.stringify(view.toJSON()), /questionRemaining/u);
    const boxes = view.root.findAll(node => node.props?.role === 'checkbox');
    await act(async () => boxes[1].props.onClick());
    await act(async () => view.root.find(node => node.type === 'textarea').props.onChange({ target: { value: '周五前' } }));
    assert.equal(submit().props.disabled, false);
    await act(async () => view.root.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }));
    const payload = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length));
    assert.deepEqual(payload, { codedReceipt: true, sessionId: 'session-A', via: 'chat', id: 'deploy', action: 'answer', rev: 1, answers: { plan: 'vps', extra: ['bak'], note: '周五前' } });
    assert.equal(f.prompts.length, 0, 'the server hands the decision to the model; the client sends no chat message (decision 11)');
  } finally { await act(async () => view.unmount()); }
  const answered = await render(f, [{ ...question, phase: 'answered', result: { answers: { plan: 'k8s', extra: ['mon'] } } }]);
  try {
    const text = JSON.stringify(answered.toJSON());
    assert.match(text, /questionAnswered/u);
    assert.ok(text.includes('K8s') && !text.includes('"VPS"'), 'an answered question shows only what was chosen');
    assert.equal(answered.root.findAll(node => node.type === 'button' && node.props.type === 'submit').length, 0);
  } finally { await act(async () => answered.unmount()); }
});

test('an option that pauses renders its mark in the chat and in the dock, and can be sent (#117)', async () => {
  const f = fixture();
  for (const type of ['single', 'multi']) {
    const question = { id: 'start-' + type, kind: 'question', title: '开始吗', phase: 'open', questions: [
      { id: 'q', prompt: '现在开始？', type, options: [{ value: 'now', label: '现在开始' }, { value: 'later', label: '稍后', effect: 'pause' }] }] };
    const after = { id: 'next', kind: 'question', title: '下一张卡', phase: 'open', questions: [{ id: 'n', prompt: '名字', type: 'text' }] };
    const view = await render(f, [question, after]);
    try {
      assert.deepEqual(view.root.findAll(node => node.props?.['data-effect'] === 'pause').map(node => node.props.children), ['cardEffectPause']);
      assert.match(JSON.stringify(view.toJSON()), /下一张卡/u, 'cards after it are shown too');
      const role = type === 'multi' ? 'checkbox' : 'radio';
      await act(async () => view.root.findAll(node => node.props?.role === role)[1].props.onClick());
      await act(async () => view.root.findAll(node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} }));
      const sent = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length));
      assert.deepEqual(sent.answers, { q: type === 'multi' ? ['later'] : 'later' });
    } finally { await act(async () => view.unmount()); }
    let dock;
    await act(async () => { dock = Renderer.create(React.createElement(f.dock.render, { ...f.dock.slot.inject('session-A'),
      useProjection: key => key === 'deepPtcCards' ? stateOf([question]) : undefined })); });
    await act(async () => { for (const node of dock.root.findAll(item => item.type === 'button' && item.props['aria-expanded'] === false)) node.props.onClick(); });
    try { assert.match(JSON.stringify(dock.toJSON()), /cardEffectPause/u); } finally { await act(async () => dock.unmount()); }
  }
});

test('a card that cannot render hides only itself (#117)', async t => {
  const f = fixture();
  t.mock.method(console, 'error', () => {});
  const broken = { id: 'broken', kind: 'question', title: '坏卡', phase: 'open', questions: [{ id: 'q', type: 'single', prompt: '缺少选项' }] };
  const after = { id: 'next', kind: 'question', title: '下一张卡', phase: 'open', questions: [{ id: 'n', prompt: '名字', type: 'text' }] };
  const view = await render(f, [broken, after]);
  try {
    const text = JSON.stringify(view.toJSON());
    assert.match(text, /下一张卡/u);
    assert.doesNotMatch(text, /坏卡/u);
  } finally { await act(async () => view.unmount()); }
});

test('every option question offers 其他 and sends the written answer', async () => {
  const f = fixture();
  const question = { id: 'pick', kind: 'question', title: '选择方案', phase: 'open', questions: [
    { id: 'plan', prompt: '用哪种方案？', type: 'single', options: [{ value: 'vps', label: 'VPS' }, { value: 'k8s', label: 'K8s' }] }] };
  const view = await render(f, [question]);
  try {
    const radios = view.root.findAll(node => node.type === 'button' && node.props?.role === 'radio');
    assert.equal(radios.length, 3, 'two options plus 其他');
    const submit = () => view.root.find(node => node.type === 'button' && node.props.type === 'submit');
    assert.equal(submit().props.disabled, true, 'choosing 其他 alone is not an answer');
    await act(async () => radios[2].props.onClick());
    await act(async () => view.root.find(node => node.type === 'textarea').props.onChange({ target: { value: '自建机房' } }));
    assert.equal(submit().props.disabled, false, 'the written answer completes the question');
    await act(async () => view.root.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }));
    const payload = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length));
    assert.deepEqual(payload.answers, { plan: { custom: '自建机房' } });
    assert.equal(f.prompts.length, 0, 'the server hands the decision to the model; the client sends no chat message (decision 11)');
  } finally { await act(async () => view.unmount()); }
});

test('the line chart shows a tooltip for the nearest point', async () => {
  const f = fixture();
  const view = await render(f, [{ id: 'l', title: 'L', phase: 'open', blocks: [{ type: 'line', unit: 's', points: [1, 5, 3], labels: ['a', 'b', 'c'] }] }]);
  try {
    const chart = byClass(view, 'dpt-cc-chart')[0];
    await act(async () => chart.props.onPointerMove({ clientX: 50, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) } }));
    assert.match(JSON.stringify(view.toJSON()), /b · 5 s/u);
  } finally { await act(async () => view.unmount()); }
});

test('a choice and a reply button send the pick to the command, which tells the model', async () => {
  const f = fixture();
  const view = await render(f, [sample('deploy-plan')]);
  try {
    const options = view.root.findAll(node => node.props?.role === 'radio');
    assert.deepEqual(options.map(node => node.props['aria-checked']), [false, true, false, false], 'the recommended option is preselected, then 其他');
    await act(async () => options[2].props.onClick());
    await act(async () => button(view, '用这个方案').props.onClick());
    assert.equal(f.calls.at(-1)[1], '/deep-ptc-card-act {"id":"deploy-plan","action":"act","rev":1,"key":"go","values":{"plan":"k8s"},"sessionId":"session-A","via":"chat","codedReceipt":true}');
    assert.equal(f.prompts.length, 0, 'the server hands the decision to the model; the client sends no chat message (decision 11)');
  } finally { await act(async () => view.unmount()); }
});

test('a choice no command reads takes a written answer through 其他', async () => {
  const f = fixture();
  const card = { id: 'region', title: '选地域', phase: 'open', blocks: [
    { type: 'choice', name: 'region', label: '地域', options: [{ value: 'cn', label: '国内' }, { value: 'us', label: '海外' }] }],
    actions: [{ id: 'ok', label: '确认', reply: true }] };
  let view = await render(f, [card]);
  try {
    const radios = view.root.findAll(node => node.props?.role === 'radio');
    assert.equal(radios.length, 3, 'two options plus 其他');
    await act(async () => radios[2].props.onClick());
    await act(async () => view.root.find(node => node.type === 'textarea').props.onChange({ target: { value: '自建机房' } }));
    await act(async () => view.unmount());
    view = await render(f, [card]);
    assert.equal(view.root.findByType('textarea').props.value, '自建机房');
    await act(async () => button(view, '确认').props.onClick());
    const payload = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length));
    assert.deepEqual(payload.values, { region: '自建机房' });
    assert.equal(f.prompts.length, 0, 'the server hands the decision to the model; the client sends no chat message (decision 11)');
  } finally { await act(async () => view.unmount()); }
});

test('a choice a button command reads keeps the listed options only', async () => {
  const f = fixture();
  const card = { id: 'plan', title: '选方案', phase: 'open', blocks: [
    { type: 'choice', name: 'plan', options: [{ value: 'vps', label: 'VPS' }, { value: 'k8s', label: 'K8s' }] }],
    actions: [{ id: 'go', label: '部署', run: { command: 'deploy {plan}' } }] };
  const view = await render(f, [card]);
  try {
    assert.equal(view.root.findAll(node => node.props?.role === 'radio').length, 2, 'no 其他 where a command substitutes the value');
  } finally { await act(async () => view.unmount()); }
});

test('multiple choice, fields and missing values', async () => {
  const f = fixture();
  const card = { id: 'x', title: '提醒', phase: 'open', blocks: [
    { type: 'field', name: 'time', label: '时间', kind: 'time' },
    { type: 'choice', name: 'deps', multiple: true, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], value: ['a'] }],
    actions: [{ id: 'set', label: '设定', reply: true }, { id: 'up', label: '升级', run: { command: 'npm i {deps} {time}' } }] };
  const view = await render(f, [card]);
  try {
    assert.equal(button(view, '升级').props.disabled, true, 'a button waits for the values it uses');
    assert.equal(button(view, '设定').props.disabled, false);
    const input = view.root.find(node => node.type === 'input');
    await act(async () => input.props.onChange({ target: { value: '07:45' } }));
    const boxes = view.root.findAll(node => node.props?.role === 'checkbox');
    await act(async () => boxes[1].props.onClick());
    assert.equal(button(view, '升级').props.disabled, false);
    await act(async () => button(view, '设定').props.onClick());
    assert.deepEqual(JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length)).values, { time: '07:45', deps: ['a', 'b'] });
    assert.equal(f.prompts.length, 0, 'the server hands the decision to the model; the client sends no chat message (decision 11)');
  } finally { await act(async () => view.unmount()); }
});

test('a successful delivery across client versions sends no duplicate text', async () => {
  for (const text of ['Choice sent to the model. / 已把选择发给模型。', '[dpt:delivered:choice] sent']) {
    const f = fixture({ commandResult: { ok: true, value: { result: { kind: 'success', text } } } });
    const view = await render(f, [sample('deploy-plan')]);
    try {
      await act(async () => button(view, '用这个方案').props.onClick());
      assert.equal(f.calls.length, 1);
      assert.equal(f.prompts.length, 0);
    } finally { await act(async () => view.unmount()); }
  }
});

test('a refused command shows its reason and sends nothing to the model', async () => {
  const f = fixture({ commandResult: { ok: true, value: { result: { kind: 'error', text: '方案: not one of the options' } } } });
  const view = await render(f, [sample('deploy-plan')]);
  try {
    await act(async () => button(view, '用这个方案').props.onClick());
    assert.match(JSON.stringify(view.toJSON()), /not one of the options/u);
    assert.equal(f.prompts.length, 0);
  } finally { await act(async () => view.unmount()); }
});

test('a failed card shows its errors; folded legacy rows and unknown blocks still render', async () => {
  const f = fixture();
  const view = await render(f, [
    { id: 'a', title: 'A', phase: 'failed', subtitle: 's', actions: [{ id: 'stop', label: '停', run: { command: 'x' } }], result: { command: 'failed', errors: ['command (WSL Bash): boom'] } },
    { id: 'b', title: 'B', phase: 'open', blocks: [{ type: 'rows', items: [{ label: 'k', value: 'v' }] }] },
    { id: 'c', title: 'C', phase: 'open', subtitle: 's', blocks: [{ type: 'future-chart' }] },
  ]);
  try {
    const text = JSON.stringify(view.toJSON());
    assert.match(text, /command \(WSL Bash\): boom/u);
    assert.match(text, /cardFailed/u);
    assert.equal(byClass(view, 'dpt-cc-rows').length, 1);
    assert.ok(text.includes('"C"'), 'an unknown block is skipped, not fatal');
  } finally { await act(async () => view.unmount()); }
});

test('two explorers browse locally with a shared scale, sortable table and no model call', async () => {
  const f = fixture();
  const view = await render(f, [sample('test-explorer'), sample('scenarios')]);
  try {
    assert.deepEqual(byClass(view, 'dpt-cc').map(row => row.props['data-size']), ['half', 'half']);
    await act(async () => button(view, '明细').props.onClick());
    const filter = view.root.findByProps({ type: 'search' });
    await act(async () => filter.props.onChange({ target: { value: 'UTF-16' } }));
    assert.equal(view.root.findByType('tbody').findAllByType('tr').length, 2);
    const column = view.root.findAllByType('th')[0];
    await act(async () => column.findByType('button').props.onClick());
    assert.equal(column.props['aria-sort'], 'ascending');
    const slider = view.root.findByProps({ type: 'range' });
    await act(async () => slider.props.onChange({ target: { value: '2' } }));
    assert.equal(slider.props['aria-valuetext'], '4 路');
    assert.equal(byClass(view, 'dpt-cc-bar')[1].props.style.width, '40%');
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.prompts, []);
  } finally { await act(async () => view.unmount()); }
});

test('the layout pairs compact cards, pairs tiny ones by default and never leaves a lone narrow card', async () => {
  const f = fixture();
  const stat = (id, extra = {}) => ({ id, title: id, phase: 'open', blocks: [{ type: 'stats', items: [{ label: 'a', value: '1' }] }], ...extra });
  const rows = (id, n) => ({ id, title: id, phase: 'open', blocks: [{ type: 'rows', items: Array.from({ length: n }, (_, i) => ({ label: `k${i}`, value: 'v' })) }] });
  const table = { id: 'table', title: 'table', phase: 'open', blocks: [{ type: 'table', columns: ['a', 'b', 'c', 'd'], rows: [['1', '2', '3', '4']] }] };
  const sizes = async cards => {
    const view = await render(f, cards);
    try { return byClass(view, 'dpt-cc').map(node => node.props['data-size'] ?? 'full'); } finally { await act(async () => view.unmount()); }
  };
  assert.deepEqual(await sizes([rows('a', 3), rows('b', 4)]), ['half', 'half'], 'two compact cards share a row');
  assert.deepEqual(await sizes([stat('a'), stat('b'), stat('c')]), ['half', 'half', 'full'], 'the third card owns the last row');
  assert.deepEqual(await sizes([rows('a', 3), table, rows('b', 3)]), ['full', 'full', 'full'], 'a narrow card with no partner takes the full width');
  assert.deepEqual(await sizes([rows('a', 3), rows('b', 3), rows('c', 3)]), ['half', 'half', 'full']);
  assert.deepEqual(await sizes([stat('a', { size: 'half' })]), ['full'], 'an explicit half alone would leave a gap');
  assert.deepEqual(await sizes(['a','b','c','d'].map(id => stat(id))), ['half','half','half','half']);
  assert.deepEqual(await sizes(['a','b','c'].map(id => stat(id, { size: 'third' }))), ['third','third','third']);
  assert.deepEqual(await sizes([stat('a'), stat('b', { size: 'full' }), stat('c')]), ['full','full','full']);
  assert.deepEqual(await sizes([rows('a', 7), rows('b', 2)]), ['full', 'full'], 'long rows are wide content');
});

test('cards posted mid-turn show at their transcript position immediately', async () => {
  const f = fixture();
  const question = { id: 'pick', kind: 'question', title: '选目录', phase: 'open', questions: [{ id: 'folder', prompt: '哪个目录？', type: 'single',
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] };
  const display = { id: 'stats', title: '结果', phase: 'open', blocks: [{ type: 'text', text: 'ok' }] };
  const mount = async state => {
    let view;
    await act(async () => { view = Renderer.create(React.createElement(f.live.render, { ...f.live.slot.inject('session-A'), node: { data: { anchor: '1' } },
      useProjection: key => key === 'deepPtcCards' ? state : key === 'agentPreset' ? 'deep-ptc' : undefined })); });
    return view;
  };
  const running = await mount({ ...stateOf([question, display]), ended: 0 });
  try {
    const text = JSON.stringify(running.toJSON());
    assert.equal(running.root.findAllByType('form').length, 1);
    assert.match(text, /选目录/u, 'the question shows while the turn runs');
    assert.match(text, /结果/u, 'every card of the running turn shows at once, display cards too');
  } finally { await act(async () => running.unmount()); }
  const ended = await mount({ ...stateOf([question]), ended: 1 });
  try { assert.equal(ended.root.findAllByType('form').length, 1, 'an unanswered question stays in the transcript'); }
  finally { await act(async () => ended.unmount()); }
});

test('a brief clarification accepts a free interpretation without choosing one of the suggested answers', async () => {
  const f = fixture();
  const card = { id: 'scope', kind: 'question', review: 'brief', title: 'Export scope', phase: 'open',
    questions: [{ id: 'scope', prompt: 'Which records?', type: 'single', recommended: 'page',
      options: [{ value: 'one', label: 'One' }, { value: 'page', label: 'Page' }, { value: 'all', label: 'All' }] }] };
  const view = await render(f, [card]);
  try {
    assert.equal(button(view, 'questionSubmit').props.disabled, true);
    assert.equal(view.root.findAllByProps({ role: 'radio' }).length, 4);
    await act(async () => view.root.findAllByProps({ role: 'radio' }).at(-1).props.onClick());
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'Checked rows across pages' } }));
    await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.deepEqual(JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-card-act '.length)).answers, { scope: { custom: 'Checked rows across pages' } });
  } finally { await act(async () => view.unmount()); }
});

test('a pressed card shows the outcome and no buttons, even when the action asked to be kept', async () => {
  const f = fixture();
  const card = { id: 'rerun', title: '跑测试', subtitle: '上一轮失败 2 项', phase: 'stopped',
    actions: [{ id: 'rerun', label: '只重跑失败的', reply: true, keep: true }],
    result: { action: 'rerun', label: '只重跑失败的', at: 1 } };
  const view = await render(f, [card]);
  try {
    assert.equal(byClass(view, 'dpt-cc-btn').length, 0, 'no button is left after the press');
    assert.match(JSON.stringify(view.toJSON()), /cardChose/u, 'the card says what was chosen');
  } finally { await act(async () => view.unmount()); }
});

test('a successful card submit stays locked while the ledger projection has not settled', async () => {
  const f = fixture();
  const question = { id: 'slow', kind: 'question', title: 'Slow projection', phase: 'open',
    questions: [{ id: 'q', type: 'text', prompt: 'Why?', recommended: 'preset text' }] };
  const view = await render(f, [question]);
  const field = () => view.root.findByType('textarea');
  try {
    assert.equal(field().props.value, 'preset text');
    await act(async () => field().props.onChange({ target: { value: 'sent answer' } }));
    await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.equal(f.calls.length, 1);
    assert.equal(field().props.disabled, true, 'the accepted card cannot be edited before its ledger projection arrives');
    assert.notEqual(field().props.value, 'sent answer', 'the sent text does not come back as an editable draft');
  } finally { await act(async () => view.unmount()); }
});

test('a settled projection clears drafts outside the rendered anchor', async () => {
  const f = fixture();
  const open = { id: 'outside', kind: 'question', title: 'Outside this anchor', phase: 'open',
    questions: [{ id: 'q', type: 'text', prompt: 'Why?' }] };
  let view = await render(f, [open]);
  await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'stale text' } }));
  await act(async () => view.unmount());
  const settled = { ...open, phase: 'answered', result: { answers: { q: { custom: 'answered elsewhere' } } } };
  await act(async () => {
    view = Renderer.create(React.createElement(f.live.render, { ...f.live.slot.inject('session-A'), node: { data: { anchor: '2' } }, turn: { turn: 1 },
      useProjection: key => key === 'deepPtcCards' ? stateOf([settled]) : undefined }));
  });
  await act(async () => view.unmount());
  view = await render(f, [open]);
  try {
    assert.equal(view.root.findByType('textarea').props.value, '', 'opening the old revision again cannot resurrect a settled draft');
  } finally { await act(async () => view.unmount()); }
});

test('a successful waiting-dock submit stays locked while the ledger projection has not settled', async () => {
  const f = fixture();
  const question = { id: 'dock-slow', kind: 'question', title: 'Dock slow projection', phase: 'open',
    questions: [{ id: 'q', type: 'text', prompt: 'Why?', recommended: 'dock preset' }] };
  let dock;
  await act(async () => {
    dock = Renderer.create(React.createElement(f.dock.render, { ...f.dock.slot.inject('session-A'),
      useProjection: key => key === 'deepPtcCards' ? stateOf([question]) : undefined }));
  });
  try {
    await act(async () => dock.root.findByProps({ className: 'dpt-wait-row' }).props.onClick());
    const field = () => dock.root.findByType('textarea');
    await act(async () => field().props.onChange({ target: { value: 'dock sent' } }));
    await act(async () => dock.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.equal(f.calls.length, 1);
    assert.equal(field().props.disabled, true);
  } finally { await act(async () => dock.unmount()); }
});

test('a submitted revision locks chat and dock across remounts without locking another session', async () => {
  const f = fixture();
  const card = { id: 'same', kind: 'question', phase: 'open', title: 'Test',
    questions: [{ id: 'q', type: 'text', prompt: 'Why?' }] };
  const field = view => view.root.findByType('textarea').props;
  const state = { ...stateOf([card]), sessionId: 'session-A' };
  const useProjection = key => key === 'deepPtcCards' ? state : undefined;
  let a = await render(f, [card], { useProjection });
  let dock;
  await act(async () => { dock = Renderer.create(React.createElement(f.dock.render, {
    ...f.dock.slot.inject('session-A'), useProjection })); });
  await act(async () => dock.root.findByProps({ className: 'dpt-wait-row' }).props.onClick());
  await act(async () => field(a).onChange({ target: { value: 'A only' } }));
  const stale = field(dock).onChange;
  await act(async () => {
    for (const view of [a, dock]) view.root.findByType('form').props.onSubmit({ preventDefault() {} });
  });
  assert.equal(f.calls.length, 1);
  assert.equal(field(dock).disabled, true);
  await act(async () => stale({ target: { value: 'late event' } }));
  await act(async () => a.unmount());
  a = await render(f, [card], { useProjection });
  assert.equal(field(a).disabled, true);
  assert.equal(field(a).value, '');
  const b = await render(f, [card], f.live.slot.inject('session-B'));
  assert.equal(field(b).disabled, false);
  assert.equal(field(b).value, '');
  const mixed = await render(f, [card], { ...f.live.slot.inject('session-B'), useProjection });
  assert.equal(mixed.root.findAllByType('textarea').length, 0);
  await act(async () => { a.unmount(); b.unmount(); mixed.unmount(); dock.unmount(); });
});

test('many chat anchors share one ledger scan per snapshot', async () => {
  const f = fixture();
  const state = stateOf(Array.from({ length: 150 }, (_, i) => ({
    id: 'card-' + i, anchor: i + 1, phase: 'dismissed', title: 'Past' })));
  let reads = 0;
  const rows = state.versions;
  Object.defineProperty(state, 'versions', { get() { reads++; return rows; } });
  const views = [];
  for (let i = 1; i <= 20; i++) views.push(await render(f, [], {
    node: { data: { anchor: String(i) } }, useProjection: key => key === 'deepPtcCards' ? state : undefined }));
  assert.ok(reads <= 4, 'ledger reads: ' + reads);
  await act(async () => { for (const view of views) view.unmount(); });
});
