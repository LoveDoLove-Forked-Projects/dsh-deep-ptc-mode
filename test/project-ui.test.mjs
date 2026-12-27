import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';

function fixture({ formValue = {}, commandText = 'v2 · stack · +R3 ~R1', fetch } = {}) {
  let plugin;
  const slots = new Map();
  const calls = [];
  const prompts = [];
  const listeners = new Set();
  let snapshot = { status: 'ready', writable: true, revision: 1, value: { conversationCards: true, projectCards: true, ...formValue } };
  const form = {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    async mutate(ops) {
      const value = { ...snapshot.value };
      for (const op of ops) value[op.path[0]] = op.value;
      snapshot = { ...snapshot, revision: snapshot.revision + 1, value };
      for (const listener of listeners) listener();
      return true;
    },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    fetch,
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = { uiConversation: { events: { register() {} } }, locale: { bind: () => (key, values) => values ? `${key}${JSON.stringify(values)}` : key, register() {} }, effect: fn => fn(),
    configForms: { get: () => form, whileServed: (names, fn) => fn() },
    remote: {
      commands: { async execute(...args) { calls.push(args); return { ok: true, value: { result: { kind: 'success', text: commandText } } }; } },
      session: { async prompt(request) { prompts.push(request); return { ok: true }; } },
    },
    slots: { inject: (name, callback) => callback(), register: (slot, render) => {
      const key = `${slot.name}#${slot.id ?? slot.key}`;
      slots.set(key, { slot, render });
      return () => slots.delete(key);
    } },
  };
  ctx.inject = (deps, callback) => callback(ctx);
  plugin.apply(ctx);
  return { slots, calls, prompts, form };
}

const project = () => ({ v: 1, hash: 'h', fileVersion: 'alpha', path: 'D:\\repo\\PROJECT-CARDS.md', exists: true, warnings: [],
  cards: [
    { id: 'stack', kind: 'setting', category: 'stack', title: '技术栈', rev: 1, updated: '2026-11-17T12:00:00.000Z', items: [{ id: 'R1', text: 'React 18' }, { id: 'R2', text: 'Vite' }] },
    { id: 'features', kind: 'features', title: '已实现功能', rev: 2, updated: '2026-11-17T12:00:00.000Z', items: [{ id: 'F1', text: '卡片接口' }] },
    { id: 'requirements', kind: 'requirements', title: '用户要求', rev: 1, updated: '-', items: [{ id: 'Q1', text: '版本 1.9.9', status: 'active' }, { id: 'Q2', text: '旧', status: 'superseded', by: 'Q1' }] },
  ],
  proposals: [{ id: 'P1', anchor: 7, card: 'stack', title: '技术栈', reason: '润色', baseRev: 1, preview: [{ id: 'R1', text: 'React 18（函数组件）' }, { id: 'R3', text: 'TypeScript 严格模式' }] }],
  history: { stack: [{ rev: 0, title: '技术栈', items: [{ id: 'R1', text: 'React' }], updated: '2026-11-16T00:00:00.000Z' }] } });

async function renderView(f, state = project()) {
  // The view registers itself for a Deep PTC conversation on screen: report one through the header bridge.
  const bridge = f.slots.get('conversation.session.header.actions#deep-ptc-session');
  let header;
  await act(async () => { header = Renderer.create(React.createElement(bridge.render, { sessionId: 'deep', useProjection: () => 'deep-ptc', useSessionStatus: select => select(new Map()) })); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const entry = f.slots.get('conversation.view#deep-ptc-project');
  if (entry === undefined) return { header };
  const injected = entry.slot.inject('deep');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.render, { ...injected, useProjection: key => key === 'deepPtcProject' ? state : undefined })); });
  return { header, view, entry };
}
const buttons = (view, label) => view.root.findAll(node => node.type === 'button' && JSON.stringify(node.props.children ?? '').includes(label));

test('project UI offers only explicit attachment when no owner exists, with no model prompt', async () => {
  const f = fixture();
  const { header, view } = await renderView(f, { unbound:true, path:'', choices:[{id:'work-01', title:'Example'}] });
  try {
    assert.equal(buttons(view,'projectNewCard').length,0);
    await act(async () => view.root.findByType('input').props.onChange({target:{checked:true}}));
    await act(async () => buttons(view,'projectBind')[0].props.onClick());
    assert.match(f.calls.at(-1)[1], /"op":"bind-workspace".*"workspaceId":"work-01"/);
    assert.equal(f.prompts.length,0);
  } finally { await act(async () => { view.unmount(); header.unmount(); }); }
});

test('legacy sources require a selection and migration uses only the signed-in workspace snapshot', async () => {
  const f = fixture();
  const state = { workspaceId:'alpha', path:'workspace:alpha', migration:{generation:3,
    candidates:[{path:'legacy',token:'source-1',cards:[{title:'Old rules',items:['use tests']}]}]} };
  const { header, view } = await renderView(f,state);
  try {
    assert.equal(buttons(view,'projectMerge')[0].props.disabled,true);
    await act(async () => view.root.findByType('input').props.onChange({target:{checked:true}}));
    await act(async () => buttons(view,'projectMerge')[0].props.onClick());
    assert.match(f.calls.at(-1)[1], /"op":"migrate".*"path":"workspace:alpha".*"tokens":\["source-1"\].*"generation":3/);
    assert.equal(f.prompts.length,0);
  } finally { await act(async () => { view.unmount(); header.unmount(); }); }
});

test('Markdown import remains a preview until an explicit action, pinned to the original version', async () => {
  const f = fixture({ commandText:JSON.stringify({token:'digest',changes:[{title:'Test',items:['incoming']}],removed:[]}) });
  const { header, view } = await renderView(f,{...project(), workspaceId:'a', path:'workspace:a' });
  try {
    const picker = view.root.find(row=>row.type==='input' && row.props.type==='file');
    await act(async () => picker.props.onChange({target:{files:[{text:async ()=>'portable'}]}}));
    assert.match(f.calls.at(-1)[1], /"op":"import-preview"/);
    assert.match(JSON.stringify(view.toJSON()), /incoming/);
    await act(async () => buttons(view,'projectMerge')[0].props.onClick());
    assert.match(f.calls.at(-1)[1], /"op":"import".*"baseVersion":"alpha".*"source":"portable".*"token":"digest".*"mode":"merge"/);
    assert.equal(f.prompts.length,0);
  } finally { await act(async () => { view.unmount(); header.unmount(); }); }
});

test('the inline proposal group includes its guide proposals and excludes unrelated chats', async () => {
  const receipts = [];
  const f = fixture({ fetch: async (_, opts) => { receipts.push(JSON.parse(opts.body).key); return { ok: true }; } });
  const tail = f.slots.get('conversation.chat.node#deep-ptc-project-proposals');
  const state = project();
  state.guide = { childId: 'guide-child' };
  state.proposals[0].session = 'chat';
  state.proposals.push({ ...state.proposals[0], id: 'P2', session: 'guide-child' }, { ...state.proposals[0], id: 'P3', session: 'other' });
  let view;
  await act(async () => { view = Renderer.create(React.createElement(tail.render, {
    ...tail.slot.inject('chat'), node: { data: { anchor: '7' } }, useProjection: key => key === 'deepPtcProject' ? state : key === 'agentPreset' ? 'deep-ptc' : undefined, turn: 2, useChat: select => select({ timeline: { turnOrder: [1, 2] } }),
  })); });
  try {
    assert.equal(view.root.findAllByType('form').length, 2, 'every open proposal of this chat shows at once');
    assert.deepEqual(receipts, ['proposal:P1', 'proposal:P2']);
    assert.doesNotMatch(JSON.stringify(view.toJSON()), /"P3"/u, 'another chat\'s proposal stays out');
    await act(async () => view.root.findAllByProps({ role: 'radio' })[0].props.onClick());
    await act(async () => view.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }));
    assert.equal(f.calls.at(-1)[0], 'chat');
    assert.match(f.calls.at(-1)[1], /"proposal":"P1"/u);
    assert.equal(f.prompts[0].mode, 'steer');
  } finally { await act(async () => view.unmount()); }
});

test('the project view joins the conversation tabs for Deep PTC and lists every card kind', async () => {
  const f = fixture();
  const { header, view, entry } = await renderView(f);
  try {
    assert.ok(entry, 'the view is registered while a Deep PTC conversation is on screen');
    assert.equal(entry.slot.order, 50);
    assert.equal(entry.slot.label(), 'projectTab');
    assert.equal(f.calls[0][1], '/deep-ptc-project {"op":"refresh","serverNotice":true}', 'the view refreshes its mirror on open');
    const text = JSON.stringify(view.toJSON());
    for (const word of ['技术栈', '已实现功能', '用户要求', 'R1', 'F1', 'projectStatusSuperseded', 'projectProposals']) assert.ok(text.includes(word), word);
    assert.equal(buttons(view, 'projectEdit').length, 1, 'only the user\'s setting card is editable');
    const groups = view.root.findAll(node => node.type === 'section' && node.props.className === 'dpt-pv-group').map(node => node.props['aria-label']);
    assert.deepEqual(groups, ['projectPastTasks', 'projectProposals', 'projectCat_stack', 'projectRecords'], 'past tasks, then setting cards by category, then the model records');
    assert.ok(buttons(view, 'projectQuestion').length >= 3, 'model-kept entries can be questioned');
  } finally {
    await act(async () => view?.unmount());
    await act(async () => header.unmount());
  }
});

test('approve, submit, polish and question each tell the model what happened', async () => {
  const f = fixture();
  const { header, view } = await renderView(f);
  try {
    await act(async () => buttons(view, 'projectApprove')[0].props.onClick());
    assert.equal(f.calls.at(-1)[1], '/deep-ptc-project {"op":"approve","proposal":"P1","serverNotice":true}');
    assert.match(f.prompts.at(-1).content[0].text, /^projectMsgApprove\{"id":"P1","title":"技术栈","change":"v2：\+R3 ~R1"\}$/u);

    await act(async () => buttons(view, 'projectEdit')[0].props.onClick());
    const area = view.root.findAll(node => node.type === 'textarea')[0];
    await act(async () => area.props.onChange({ target: { value: 'React 19' } }));
    const form = view.root.find(node => node.type === 'form');
    await act(async () => form.props.onSubmit({ preventDefault() {} }));
    const sent = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-project '.length));
    assert.deepEqual(sent, { serverNotice: true, op: 'submit', path: project().path, baseVersion: 'alpha', card: 'stack', title: '技术栈', category: 'stack', items: [{ id: 'R1', text: 'React 19' }, { id: 'R2', text: 'Vite' }], baseRev: 1 });
    assert.match(f.prompts.at(-1).content[0].text, /^projectMsgSubmit/u);

    // Polishing never writes and never waits: it starts a polish job for this draft and returns.
    await act(async () => buttons(view, 'projectEdit')[0].props.onClick());
    await act(async () => buttons(view, 'projectPolishNow')[0].props.onClick());
    const polishRequest = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-project '.length));
    assert.equal(polishRequest.op, 'polish');
    assert.equal(polishRequest.by, 'subagent', 'a subagent polishes by default, so the conversation is not interrupted');
    assert.match(polishRequest.draftId, /^d-[a-z0-9]+$/u);
    assert.deepEqual(polishRequest.items, [{ id: 'R1', text: 'React 18' }, { id: 'R2', text: 'Vite' }]);
    await act(async () => buttons(view, 'projectCancel')[0].props.onClick());

    const question = buttons(view, 'projectQuestion')[0];
    await act(async () => question.props.onClick());
    const input = view.root.find(node => node.type === 'input' && node.props.placeholder === 'projectQuestionPlaceholder');
    await act(async () => input.props.onChange({ target: { value: '没有测试' } }));
    await act(async () => view.root.findAll(node => node.type === 'form').at(-1).props.onSubmit({ preventDefault() {} }));
    assert.match(f.prompts.at(-1).content[0].text, /^projectMsgQuestion\{"title":"已实现功能","id":"F1","text":"卡片接口","question":"没有测试"\}$/u);
  } finally {
    await act(async () => view.unmount());
    await act(async () => header.unmount());
  }
});

test('the project cards switch removes the view; the empty state offers a guided setup', async () => {
  const off = fixture({ formValue: { projectCards: false } });
  const hidden = await renderView(off);
  assert.equal(hidden.view, undefined, 'no view while project cards are off');
  await act(async () => hidden.header.unmount());

  const f = fixture();
  const { header, view } = await renderView(f, { v: 1, hash: '', path: 'D:\\repo\\PROJECT-CARDS.md', exists: false, cards: [], warnings: [], proposals: [], history: {} });
  try {
    assert.match(JSON.stringify(view.toJSON()), /projectEmptyTitle/u);
    const commands = f.calls.length;
    await act(async () => buttons(view, 'projectPanelGuideFirst')[0].props.onClick());
    assert.equal(f.calls.length, commands + 1, 'one ask command: the server tells the model in its structured form');
    assert.match(JSON.stringify(f.calls.at(-1)), /\\"op\\":\\"ask\\",\\"kind\\":\\"guide-first\\"/u, 'a request for the main conversation, not a hidden panel conversation');
    // This fixture's server does not answer `notified`, so the view falls back to its text message.
    assert.equal(f.prompts.at(-1).mode, 'steer', 'it reaches the model at once, even mid-task');
    assert.equal(f.prompts.at(-1).content[0].text, 'projectMsgGuideFirst', 'the guidance happens in the main conversation');
  } finally {
    await act(async () => view.unmount());
    await act(async () => header.unmount());
  }
});

test('an incoming edit preserves the draft and merges untouched rows on request', async () => {
  const f = fixture();
  const initial = project();
  const { header, view, entry } = await renderView(f, initial);
  try {
    await act(async () => buttons(view, 'projectEdit')[0].props.onClick());
    await act(async () => view.root.findAllByType('textarea')[0].props.onChange({ target: { value: 'Local draft' } }));
    await act(async () => view.update(React.createElement(entry.render, { ...entry.slot.inject('other'), useProjection: () => initial })));
    assert.equal(view.root.findAllByProps({ placeholder: 'projectItemPlaceholder' }).length, 0);
    await act(async () => view.update(null));
    const latest = { ...initial, fileVersion: 'beta', cards: initial.cards.map(card => card.id === 'stack'
      ? { ...card, rev: 2, category: 'conventions', items: [card.items[0], { ...card.items[1], text: 'External update' }] }
      : card) };
    await act(async () => view.update(React.createElement(entry.render, { ...entry.slot.inject('deep'), useProjection: () => latest })));
    assert.equal(view.root.findAllByType('textarea')[0].props.value, 'Local draft');
    assert.equal(buttons(view, 'projectSubmit')[0].props.disabled, true);
    await act(async () => buttons(view, 'projectDraftRebase')[0].props.onClick());
    assert.deepEqual(view.root.findAllByType('textarea').map(node => node.props.value), ['Local draft', 'External update']);
    await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    const sent = JSON.parse(f.calls.at(-1)[1].slice('/deep-ptc-project '.length));
    assert.equal(sent.baseVersion, 'beta');
    assert.equal(sent.baseRev, 2);
    assert.equal(sent.category, 'conventions');
  } finally {
    await act(async () => view.unmount());
    await act(async () => header.unmount());
  }
});

test('cards take their grid width, and the conversation cards switch hides them', async () => {
  const f = fixture();
  const tail = f.slots.get('conversation.chat.node#deep-ptc-cards');
  const cards = [
    { id: 'a', title: 'A', subtitle: 's', phase: 'open', size: 'half' },
    { id: 'b', title: 'B', subtitle: 's', phase: 'open', size: 'half' },
    { id: 'c', title: 'C', subtitle: 's', phase: 'open' },
  ];
  let view;
  await act(async () => { view = Renderer.create(React.createElement(tail.render, { ...tail.slot.inject('s'), node: { data: { anchor: '7' } },
    turn: { turn: 1 }, useProjection: key => key === 'deepPtcCards' ? { v: 2, seq: 3, turn: 1, versions: cards.map((card, index) => ({ rev: index + 1, anchor: 7, turn: 1, ...card })) } : undefined })); });
  assert.deepEqual(view.root.findAll(node => node.props?.className === 'dpt-cc').map(node => node.props['data-size']), ['half', 'half', undefined]);
  await act(async () => { await f.form.mutate([{ op: 'set', path: ['conversationCards'], value: false }]); });
  assert.equal(view.toJSON(), null);
  await act(async () => view.unmount());
});

test('the settings page has both card switches', async () => {
  const f = fixture();
  const page = f.slots.get('settings.section#deep-ptc');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(page.render, {})); });
  try {
    const switches = view.root.findAll(node => node.props?.role === 'switch' && ['cardsSwitch', 'projectSwitch'].includes(node.props['aria-label']));
    assert.deepEqual(switches.map(node => node.props['aria-checked']), [true, true]);
    await act(async () => switches[1].props.onClick());
    assert.equal(f.form.getSnapshot().value.projectCards, false);
  } finally { await act(async () => view.unmount()); }
});

test('a proposal appears inline and stays as a read-only card after approval', async () => {
  const f = fixture();
  const live = f.slots.get('conversation.chat.node#deep-ptc-project-proposals');
  assert.ok(live, 'the live approval slot is registered');
  const state = project();
  state.proposals[0].session = 'chat';
  state.turn = 2;
  state.settled = [];
  const injected = live.slot.inject('chat');
  const projectionFor = value => key => key === 'agentPreset' ? 'deep-ptc'
    : key === 'deepPtcCards' ? { v: 2, seq: 1, turn: 2, versions: [] }
    : key === 'deepPtcProject' ? value : undefined;
  let view;
  await act(async () => { view = Renderer.create(React.createElement(live.render, { ...injected, node: { data: { anchor: '7' } }, useProjection: projectionFor(state) })); });
  try {
    assert.equal(view.root.findAllByProps({ role: 'radio' }).length, 3);
    await act(async () => view.root.findAllByProps({ role: 'radio' })[0].props.onClick());
    await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.match(f.calls.at(-1)[1], /"op":"approve"/u);
    const settled = { ...state, proposals: [], settled: [{ v: 1, id: 'P1', anchor: 7, card: 'stack', title: '技术栈', outcome: 'approved',
      created: false, change: 'v2 · stack · +R3 ~R1', turn: 2,
      before: [{ id: 'R1', text: 'React 18' }, { id: 'R2', text: 'Vite' }],
      after: [{ id: 'R1', text: 'React 18（函数组件）' }, { id: 'R3', text: 'TypeScript 严格模式' }] }] };
    await act(async () => { view.update(React.createElement(live.render, { ...injected, node: { data: { anchor: '7' } }, useProjection: projectionFor(settled) })); });
    assert.equal(view.root.findAllByProps({ role: 'radio' }).length, 0);
    assert.match(JSON.stringify(view.toJSON()), /projectProposalApproved/u, 'the settled proposal folds to its outcome');
    await act(async () => view.root.findByProps({ className: 'dpt-cc-pill', 'aria-expanded': false }).props.onClick());
    const shown = JSON.stringify(view.toJSON());
    assert.match(shown, /projectProposalApproved/u);
    assert.match(shown, /TypeScript/u);
    assert.match(shown, /R2/u, 'removed entries stay visible in the record');
  } finally { await act(async () => view.unmount()); }
});

test('a settled proposal stays in its turn as a read-only history card', async () => {
  const f = fixture();
  const tail = f.slots.get('conversation.chat.node#deep-ptc-project-proposals');
  const state = { ...project(), proposals: [], settled: [{ v: 1, id: 'P9', anchor: 7, card: 'stack', title: '技术栈', outcome: 'rejected',
    created: false, turn: 2, before: [{ id: 'R1', text: 'React 18' }], after: [{ id: 'R1', text: 'React 19' }] }] };
  let view;
  await act(async () => { view = Renderer.create(React.createElement(tail.render, { ...tail.slot.inject('deep'), node: { data: { anchor: '7' } },
    turn: 2, useProjection: key => key === 'deepPtcProject' ? state : undefined,
    useChat: select => select({ timeline: { turnOrder: [1, 2] } }) })); });
  try {
    assert.equal(view.root.findAllByProps({ role: 'radio' }).length, 0);
    await act(async () => view.root.findByProps({ className: 'dpt-cc-pill', 'aria-expanded': false }).props.onClick());
    const shown = JSON.stringify(view.toJSON());
    assert.match(shown, /projectProposalRejected/u);
    assert.match(shown, /React 18/u);
    assert.match(shown, /React 19/u);
  } finally { await act(async () => view.unmount()); }
});
