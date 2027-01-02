import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { CLI_MEMBER_IDS, BUILTIN_MEMBERS } from '../lib/team/members.mjs';
import { groupCliNames } from '../src/client/group-members.js';
import { createGroupUi } from '../src/client/group-ui.js';
import { createModelConsole } from '../src/client/model-console.js';
import { createDictionaries } from '../src/client/i18n.js';

const h = React.createElement;
const { zh, en } = createDictionaries();
const props = { sessionId: 'main', useProjection: key => key === 'agentPreset' ? 'deep-ptc' : undefined, t: key => zh[key] };
const ui = { React, h, tf: (t, key) => t(key), projectionValue: (read, key) => read(key), useFeatures: () => ({ effective: () => true }) };
const click = node => act(async () => node.props.onClick());
const response = body => ({ ok: true, json: async () => body });
const route = { provider: 'deep-group-opencode', model: 'provider/model' };

test('the OpenCode model needs explicit execution permission and keeps its full provider/model id', async t => {
  let policy = { mode: 'inherit', permission: 'consult', routes: [], concurrency: 1 };
  const saves = [];
  t.mock.method(globalThis, 'fetch', async () => response({ ok: true, data: {
    main: route, policy, items: [], errors: [], hostLimit: 1,
    groups: [{ id: route.provider, name: 'OpenCode CLI · Deep PTC', entries: [
      { ...route, name: 'Model', consult: false, enabled: true, checked: policy.routes.length > 0 },
    ] }],
  } }));
  const { ModelPanel } = createModelConsole({ ...ui, commandError: () => '', HOST: {
    async runModels(sessionId, input) { saves.push({ sessionId, input }); policy = input; },
  } });
  let view;
  await act(async () => { view = Renderer.create(h(ModelPanel, props)); });
  t.after(() => act(async () => view.unmount()));
  await click(view.root.findByProps({ className: 'dpt-mc-switch' }));
  const list = () => view.root.findByProps({ className: 'dpt-mc-models' });
  const checkbox = () => list().findByType('input');
  assert.equal(checkbox().props.disabled, true);
  assert.equal(list().findByType('label').props.title, zh.mcNoConsult);
  assert.equal(saves.length, 0);
  await click(view.root.findByProps({ children: zh.mcExecute }));
  assert.equal(checkbox().props.disabled, false);
  assert.deepEqual(saves[0].input.routes, []);
  await act(async () => checkbox().props.onChange());
  assert.equal(saves[1].sessionId, 'main');
  assert.equal(saves[1].input.permission, 'execute');
  assert.deepEqual(saves[1].input.routes, [route]);
});

test('OpenCode distinguishes the desktop app, wakes into its own chat and limits CLI approval to one request', async t => {
  const actions = [];
  const opened = [];
  const { DeepGroupHeaderButton, CLI_IDS, MEMBER_TAB_KEY, GROUP_STORE } = createGroupUi({
    ...ui, openTab: async (id, match) => { opened.push([id, match({ textContent: 'OpenCode 对话' })]); return true; },
  });
  assert.deepEqual(CLI_IDS, CLI_MEMBER_IDS);
  for (const id of CLI_IDS) {
    assert.equal(groupCliNames()[id], BUILTIN_MEMBERS[id].label);
    assert.ok(zh[MEMBER_TAB_KEY[id]] && en[MEMBER_TAB_KEY[id]]);
  }
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (init?.body) actions.push(JSON.parse(init.body));
    return response({ ok: true });
  });
  GROUP_STORE.setClis([{ id: 'opencode', name: 'OpenCode', appOnly: true, available: false }]);
  const pending = { from: 'opencode', to: 'user', status: 'pending_auth', kind: 'cli_approval' };
  GROUP_STORE.setSnapshot('main', { cards: [
    { id: 'a', ...pending }, { id: 'b', ...pending, from: 'codex' },
    { id: 'c', ...pending, kind: 'task_delegation', to: 'codex' },
  ] });
  let view;
  await act(async () => { view = Renderer.create(h(DeepGroupHeaderButton, props)); });
  t.after(() => act(async () => view.unmount()));
  await click(view.root.findByProps({ className: 'dpt-dg-trigger' }));
  const row = () => view.root.findAllByType('li').find(n => n.findAllByProps({ children: 'OpenCode' }).length);
  assert.ok(row().findByProps({ children: zh.groupOpenCodeAppOnly }));
  assert.equal(row().findByType('button').props.disabled, true);
  const [openCode, codex, delegation] = view.root.findAllByType('article');
  assert.deepEqual(openCode.findAllByType('button').map(n => n.props.children), [zh.groupApproveOnce, zh.groupReject]);
  assert.ok(codex.findByProps({ children: zh.groupApproveSimilar }));
  assert.ok(delegation.findByProps({ children: zh.groupApproveSession }));
  await click(openCode.findByProps({ children: zh.groupApproveOnce }));
  assert.deepEqual(actions[0], { op: 'decide', sessionId: 'main', cardId: 'a', decision: 'once' });
  await act(async () => GROUP_STORE.setClis([{ id: 'opencode', name: 'OpenCode', available: true }]));
  assert.equal(row().findByType('button').props.disabled, false);
  await click(row().findByType('button'));
  assert.deepEqual(actions[1], { op: 'wake', sessionId: 'main', member: 'opencode' });
  assert.deepEqual(opened, [['main', true]]);
});

test('OpenCode chat sends the selected mode and model, and stops an active turn', async t => {
  const { GroupChatView, GROUP_STORE } = createGroupUi(ui);
  const actions = [];
  const catalog = { models: [{ id: route.model, name: 'Model' }], defaultPermission: 'build', permissions: [{ id: 'build' }, { id: 'plan' }] };
  const state = member => ({ members: { opencode: { awake: true, ...member } } });
  GROUP_STORE.setSnapshot('main', state());
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/options?')) return response({ catalog });
    if (!init?.body) return response({});
    const body = JSON.parse(init.body);
    actions.push(body);
    return response({ state: state(body) });
  });
  let view;
  await act(async () => { view = Renderer.create(h(GroupChatView, { ...props, member: 'opencode' })); });
  t.after(() => act(async () => view.unmount()));
  const permission = view.root.findByProps({ 'data-dpt-group-perm': 'opencode' });
  assert.ok(permission.findByProps({ children: zh.groupPerm_build }));
  await click(permission);
  await click(view.root.findAllByProps({ role: 'menuitemradio' })
    .find(n => n.findAllByProps({ children: zh.groupPerm_openCodePlan }).length));
  assert.equal(actions[0].permission, 'plan');
  const input = view.root.findByProps({ className: 'dpt-dg-composer-input' });
  await act(async () => input.props.onChange({ target: { value: '请先分析' } }));
  await click(view.root.findByProps({ children: zh.projectSend }));
  assert.deepEqual(actions[1], { op: 'send', member: 'opencode', sessionId: 'main', permission: 'plan',
    model: route.model, effort: '', text: '请先分析' });
  await act(async () => GROUP_STORE.setStream('main', 'opencode', { id: 'running', text: '分析中' }));
  await click(view.root.findByProps({ children: zh.cardStopDefault }));
  assert.deepEqual(actions[2], { op: 'interrupt', sessionId: 'main', member: 'opencode' });
});

test('OpenCode reloads effort choices only on model changes and ignores a late previous response', async t => {
  const { GroupChatView, GROUP_STORE } = createGroupUi(ui);
  const models = ['provider/a', 'provider/b', 'provider/c'];
  const state = model => ({ members: { opencode: { awake: true, model } } });
  const catalog = model => response({ catalog: {
    defaultModel: models[0], permissions: [{ id: 'build' }, { id: 'plan' }],
    models: models.map(id => ({ id, name: id, effortsKnown: id === model,
      efforts: id === model ? [{ id: 'low', name: 'Low' }, { id: 'high', name: id + ' High' }] : [] })),
  } });
  const actions = [], probes = [];
  const slow = Promise.withResolvers();
  GROUP_STORE.setSnapshot('main', state(models[0]));
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/options?')) {
      probes.push(init.signal);
      return probes.length === 2 ? slow.promise : catalog(models[probes.length - 1]);
    }
    if (!init?.body) return response({});
    const body = JSON.parse(init.body);
    actions.push(body);
    return response({ state: state(body.model) });
  });
  let view;
  await act(async () => { view = Renderer.create(h(GroupChatView, { ...props, member: 'opencode' })); });
  t.after(() => act(async () => view.unmount()));
  const input = view.root.findByProps({ className: 'dpt-dg-composer-input' });
  await act(async () => input.props.onChange({ target: { value: '提交前请先检查' } }));
  const send = () => view.root.findByProps({ children: zh.projectSend });
  assert.equal(send().props.disabled, false);
  await click(view.root.findByProps({ 'data-dpt-group-model': 'opencode' }));
  const option = id => view.root.findAllByProps({ role: 'menuitemradio' }).find(n => n.findAllByProps({ children: id }).length);
  await click(option(models[1]));
  assert.equal(probes.length, 2);
  assert.equal(actions[0].effort, '');
  assert.equal(option(models[0]).props.disabled, true);
  assert.equal(send().props.disabled, true);
  // Another client selected C while our request for B was still in flight.
  await act(async () => GROUP_STORE.setSnapshot('main', state(models[2])));
  assert.equal(probes[1].aborted, true);
  await act(async () => slow.resolve(catalog(models[1])));
  const effort = view.root.findByProps({ children: models[2] + ' High' });
  assert.equal(effort.props.disabled, false);
  await click(effort);
  assert.equal(actions[1].model, models[2]);
  assert.equal(actions[1].effort, 'high');
  assert.equal(send().props.disabled, false);
  assert.equal(probes.length, 3);
});

test('a failed probe or missing choices cannot upgrade OpenCode Plan or switch providers on send', async t => {
  const { GroupChatView, GROUP_STORE } = createGroupUi(ui);
  const state = (model, permission) => ({ members: { opencode: { awake: true, model, permission } } });
  GROUP_STORE.setSnapshot('main', state('old/model', 'plan'));
  const actions = [];
  let offline = true;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/options?')) {
      if (offline) throw new Error('offline');
      return response({ catalog: { models: [{ id: 'new/model', name: 'New' }], permissions: [{ id: 'build' }] } });
    }
    if (!init?.body) return response({});
    const body = JSON.parse(init.body);
    actions.push(body);
    return response({ state: state(body.model, body.permission) });
  });
  let view;
  await act(async () => { view = Renderer.create(h(GroupChatView, { ...props, member: 'opencode' })); });
  t.after(() => act(async () => view.unmount()));
  const input = view.root.findByProps({ className: 'dpt-dg-composer-input' });
  const send = () => view.root.findByProps({ children: zh.projectSend });
  await act(async () => input.props.onChange({ target: { value: '请分析' } }));
  assert.ok(view.root.findByProps({ children: zh.mcFailed }));
  assert.ok(view.root.findByProps({ children: zh.groupPerm_openCodePlan }));
  assert.equal(send().props.disabled, true);
  offline = false;
  await click(view.root.findByProps({ 'data-dpt-group-model': 'opencode' }));
  await click(view.root.findByProps({ children: zh.projectRefresh }));
  assert.ok(view.root.findByProps({ children: zh.groupSelectionMissing }));
  assert.ok(view.root.findByProps({ children: 'old/model' }));
  assert.equal(send().props.disabled, true);
  await act(async () => input.props.onKeyDown({ key: 'Enter', preventDefault() {} }));
  await click(view.root.findByProps({ role: 'menuitemradio' }));
  assert.equal(actions.length, 0);
  assert.equal(send().props.disabled, true);
  const modes = view.root.findByProps({ 'data-dpt-group-perm-menu': 'opencode' });
  assert.equal(modes.findByProps({ role: 'menuitemradio' }).props['aria-checked'], false);
  await click(modes.findByProps({ role: 'menuitemradio' }));
  assert.deepEqual(actions, [{ op: 'configure', member: 'opencode', model: 'new/model', permission: 'build', effort: '', sessionId: 'main' }]);
  assert.equal(send().props.disabled, false);
  assert.equal(input.props.value, '请分析');
});

test('partial catalogs preserve saved grants, refresh is single-flight and stale requests abort on close', async t => {
  const policy = { mode: 'selected', permission: 'execute', routes: [route], concurrency: 1 };
  const data = { main: route, policy, groups: [], items: [], errors: [], hostLimit: 2 };
  const saves = [], refreshes = [], gate = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('refresh=1')) { refreshes.push(init.signal); await gate.promise; }
    return response({ ok: true, data });
  });
  const { ModelPanel } = createModelConsole({ ...ui, commandError: () => '', HOST: {
    async runModels(sessionId, input) { saves.push(input); },
  } });
  let view;
  await act(async () => { view = Renderer.create(h(ModelPanel, props)); });
  t.after(() => act(async () => view.unmount()));
  const toggle = () => view.root.findByProps({ className: 'dpt-mc-switch' });
  await click(toggle());
  assert.match(view.root.findByProps({ role: 'alert' }).findByType('p').children[0], /provider\/model/);
  await act(async () => view.root.findByType('select').props.onChange({ target: { value: '2' } }));
  assert.deepEqual(saves[0].routes, [route]);
  await click(view.root.findByProps({ children: zh.mcRemoveMissing }));
  assert.deepEqual(saves[1].routes, []);
  const retry = view.root.findByProps({ children: zh.projectRefresh }).props.onClick;
  await act(async () => { void retry(); void retry(); });
  assert.equal(refreshes.length, 1);
  await click(toggle());
  assert.equal(refreshes[0].aborted, true);
  gate.resolve();
});
