// The task system and waiting cards in the browser client: the task dock above the composer, the
// waiting dock, the chat timeline nodes and the read-only assignment a subagent receives.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { blankTask, foldTask, taskView } from '../lib/tasks/task-state.mjs';
import { LEDGER_EVENT, blankLedger, foldLedger, records } from '../lib/interaction/ledger-state.mjs';
import { readQuestionInput } from '../lib/cards/card-questions.mjs';

function fixture({ formValue = {} } = {}) {
  let plugin;
  const slots = new Map();
  const definitions = new Map();
  const calls = [];
  const snapshot = { status: 'ready', writable: true, revision: 1, value: { ...formValue } };
  const form = { getSnapshot: () => snapshot, subscribe: () => () => {}, async mutate() { return true; } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = { uiConversation: { events: { register(d) { definitions.set(d.kind, d); } } }, locale: { bind: () => (key, values) => values ? key + JSON.stringify(values) : key, register() {} }, effect: fn => fn(),
    configForms: { get: () => form, whileServed: (names, fn) => fn() },
    remote: {
      commands: { async execute(...args) { calls.push(args); return { ok: true, value: { result: { kind: 'success', text: 'ok' } } }; } },
      session: { async prompt() { return { ok: true }; } },
    },
    slots: { inject: (name, callback) => callback(), register: (slot, render) => {
      const key = slot.name + '#' + (slot.id ?? slot.key);
      slots.set(key, { slot, render });
      return () => slots.delete(key);
    } },
  };
  ctx.inject = (deps, callback) => callback(ctx);
  plugin.apply(ctx);
  return { slots, calls, definitions, setFeatures(value) { snapshot.value = value; } };
}

const textOf = node => typeof node === 'string' ? node : (node.children ?? []).map(textOf).join('');
const shown = view => JSON.stringify(view.toJSON());
const assignment = '[Deep PTC task assignment]\nVerify the importer\n- G1 goal: Run the smoke test\n- A1 acceptance: Report the exit code';
const confirmedTask = (delegated = false) => {
  const state = foldTask({ ...blankTask(), ...delegated ? { delegated: true } : {} }, { type: 'user/message', seq: 3, surfaceOp: 'append',
    data: { source: { kind: 'agent-message' }, content: [{ type: 'text', text: assignment }] } });
  return delegated ? state : { ...state, delegated: undefined };
};

test('automatic task appears in chat and the dock edits a draft before one explicit submission', async () => {
  const f = fixture();
  const entry = f.slots.get('conversation.input.dock#deep-ptc-task');
  const inline = f.slots.get('conversation.chat.node#deep-ptc-active-task');
  const state = taskView({ ...confirmedTask(true), delegated: false });
  state.versions[0].via = 'auto';
  const useProjection = key => key === 'deepPtcTask' ? state : undefined;
  const render = () => React.createElement(entry.render, { ...entry.slot.inject('s1'), useProjection });
  let dock, chat;
  await act(async () => {
    chat = Renderer.create(React.createElement(inline.render, { node: { data: { anchor: '3' } }, useProjection }));
    dock = Renderer.create(render());
  });
  try {
    assert.match(shown(chat), /taskAuto|自动通过|Automatically activated/u);
    const grid = chat.root.findByProps({ className: 'dpt-cards' });
    assert.equal(grid.children.length, 1, '#123: the six-column grid has one full-width card');
    const card = grid.children[0];
    assert.equal(card.props.className, 'dpt-cc dpt-tb');
    assert.match(textOf(card.findByType('header')), /v1/u);
    assert.match(textOf(card.findByType('details')), /Report the exit code/u);
    assert.equal(card.findAllByProps({ className: 'dpt-tb-body' }).length, 2);
    assert.equal(chat.root.findAllByType('button').length, 0);
    assert.equal(f.calls.length, 0);
    const click = re => act(async () => dock.root.findAllByType('button').find(b => re.test(textOf(b))).props.onClick());
    await click(/editStart|^修改$|^Edit$/u);
    assert.match(f.calls[0][1], /"op":"edit"/u);
    state.editing = { seq: 11 };
    ++state.rev;
    await act(async () => dock.update(render()));
    const field = dock.root.findAllByType('textarea')[0];
    await act(async () => field.props.onChange({ target: { value: 'Run only B' } }));
    assert.match(textOf(dock.root.findByType('del')), /Run the smoke test/u);
    assert.equal(f.calls.length, 1);
    await click(/editApply|确认修改并继续|Apply and continue/u);
    const sent = JSON.parse(f.calls[1][1].slice(f.calls[1][1].indexOf('{')));
    assert.equal(sent.op, 'apply-edit');
    assert.equal(sent.editId, 11);
    assert.equal(sent.items[0].text, 'Run only B');
    assert.equal(sent.sessionId, 's1');
  } finally { await act(async () => { dock.unmount(); chat.unmount(); }); }
});

test('the confirmed task docks above the composer as one read-only line that opens its items', async () => {
  const f = fixture();
  const entry = f.slots.get('conversation.input.dock#deep-ptc-task');
  assert.ok(entry, 'the task sits in the composer dock beside the host plan');
  assert.ok(entry.slot.order > 0 && entry.slot.order < 10, 'between the todo plan and the goal');
  const render = state => React.createElement(entry.render, { ...entry.slot.inject?.('s1'), useProjection: key => key === 'deepPtcTask' ? state : undefined });
  let view;
  await act(async () => { view = Renderer.create(render(taskView(blankTask()))); });
  try {
    assert.equal(view.toJSON(), null, 'no confirmed task, no dock');
    // A subagent's card from its parent is confirmed as it arrives and shows in the subagent's view too.
    await act(async () => view.update(render(taskView(confirmedTask(true)))));
    assert.match(shown(view), /dpt-taskdock-text[^}]*Run the smoke test/u, 'the head names the task by its first goal');
    assert.match(shown(view), /taskChecks[^"]*\\"done\\":0,\\"total\\":2/u, 'no check done of the goal and the acceptance item');
    assert.equal(view.root.findAllByType('button').length, 1, 'one line: the head only');
    await act(async () => view.root.findByProps({ className: 'dpt-taskdock-head' }).props.onClick());
    assert.match(shown(view), /Run the smoke test/u);
    assert.match(shown(view), /Report the exit code/u);
    assert.equal(view.root.findAllByType('button').length, 1, 'the items are read-only: the task changes only through its cards');
  } finally { await act(async () => view.unmount()); }
});

test('the task dock follows the task system switch', async () => {
  const f = fixture({ formValue: { taskSystem: false } });
  const entry = f.slots.get('conversation.input.dock#deep-ptc-task');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.render, { useProjection: key => key === 'deepPtcTask' ? taskView(confirmedTask()) : undefined })); });
  try { assert.equal(view.toJSON(), null); } finally { await act(async () => view.unmount()); }
});

test('a disabled task system offers only discard and preserves unsaved rows on re-enable', async () => {
  const f = fixture();
  const entry = f.slots.get('conversation.input.dock#deep-ptc-task');
  const state = taskView({ ...confirmedTask(true), delegated: false, editing: { seq: 12 } });
  const render = () => React.createElement(entry.render, { ...entry.slot.inject('s1'),
    useProjection: key => key === 'deepPtcTask' ? state : undefined });
  let dock;
  await act(async () => { dock = Renderer.create(render()); });
  const toggle = value => act(async () => { f.setFeatures(value); dock.update(render()); });
  try {
    await act(async () => dock.root.findAllByType('textarea')[0].props.onChange({ target: { value: 'Local edit' } }));
    await toggle({ taskSystem: false });
    assert.equal(dock.root.findAllByType('textarea').length, 0);
    assert.match(textOf(dock.root.findByType('button')), /editDiscard|放弃修改|Discard edits/u);
    await toggle({ taskSystem: true });
    assert.equal(dock.root.findAllByType('textarea')[0].props.value, 'Local edit');
    await toggle({ questionCards: false });
    assert.equal(f.calls.length, 0);
    await act(async () => dock.root.findByType('button').props.onClick());
    assert.match(f.calls[0][1], /"op":"discard-edit"/u);
    assert.match(f.calls[0][1], /"editId":12/u);
  } finally { await act(async () => dock.unmount()); }
});

test('the waiting dock lists every card that waits, names a question for the parent, and opens it in place', async () => {
  const f = fixture();
  const entry = f.slots.get('conversation.input.dock#deep-ptc-waiting');
  assert.ok(entry);
  let state = foldLedger(blankLedger(), { type: 'turn/start', seq: 1, data: { turn: 1 } });
  const question = readQuestionInput({ title: 'Which fixture?', questions: [{ id: 'dir', prompt: 'Which fixture directory?', options: [{ value: 'small', label: 'Small' }, { value: 'full', label: 'Full' }] }] }).card;
  state = foldLedger(state, { type: LEDGER_EVENT, seq: 2, data: records.show(state, 'q1', question, { to: 'parent' }) });
  state = foldLedger(state, { type: LEDGER_EVENT, seq: 3, data: records.show(state, 'shown', { title: 'Results', blocks: [{ type: 'text', text: 'done' }] }) });
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.render, { ...entry.slot.inject('s1'), useProjection: key => key === 'deepPtcCards' ? state : undefined })); });
  try {
    const rows = view.root.findAll(node => node.type === 'button' && node.props.className === 'dpt-wait-row');
    assert.equal(rows.length, 1, 'a display card does not wait');
    assert.match(textOf(rows[0]), /waitKind_parent/u);
    assert.match(textOf(rows[0]), /Which fixture\?/u);
    await act(async () => rows[0].props.onClick());
    assert.match(shown(view), /Which fixture directory\?/u);
  } finally { await act(async () => view.unmount()); }
});

test('display and approval nodes share the chat timeline and settle at the original event sequence', () => {
  const f = fixture();
  for (const [kind, type, first, update] of [
    ['deep-ptc-task-brief', 'brief', { rev: 1, anchor: 1 }, { rev: 2, anchor: 1 }],
    ['deep-ptc-cards', 'cards', { op: 'show', rev: 3, group: 'call' }, { op: 'show', rev: 4, group: 'call' }],
    ['deep-ptc-project-proposals', 'project', { inlineNew: true, proposals: [{ id: 'P1' }] }, null],
  ]) {
    const def = f.definitions.get(kind);
    const event = { type: 'plugin:dsh-deep-ptc-mode/' + type, seq: 12, data: first };
    const start = { event, location: { kind: 'session' } };
    const { id } = def.match[event.type](event);
    if (update) assert.equal(def.match[event.type]({ ...event, seq: 21, data: update }).id, id);
    const node = def.buildViewNode({ start, matches: [start], id, key: kind + ':' + id });
    assert.equal(node.target, 'chat');
    assert.equal(node.anchorSeq, 12);
    assert.equal(node.data.anchor, id);
    assert.equal(node.visibility, 'visible');
  }
});

test('an agent relay renders a read-only assignment and the subagent keeps the host’s input box', async () => {
  const f = fixture();
  assert.equal(f.slots.get('conversation.composer#undefined'), undefined);
  const definition = f.definitions.get('deep-ptc-assignment');
  const event = { type: 'user/message', seq: 13, data: { source: { kind: 'agent-message' }, content: [
    { type: 'text', text: 'Agent main sent a message: ' },
    { type: 'text', text: assignment },
  ] } };
  const match = definition.match[event.type](event);
  assert.equal(match.id, '13');
  assert.equal(definition.match[event.type]({ ...event, data: { ...event.data, source: { kind: 'user' } } }), null);
  const start = { event, location: { kind: 'session' } };
  const node = definition.buildViewNode({ start, matches: [start], id: match.id, key: 'assignment-13' });
  const entry = f.slots.get('conversation.chat.node#deep-ptc-assignment');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.render, { node })); });
  try {
    assert.match(shown(view), /Verify the importer/u);
    assert.match(shown(view), /Run the smoke test/u);
    assert.equal(view.root.findAllByType('button').length, 0);
  } finally { await act(async () => view.unmount()); }
});
