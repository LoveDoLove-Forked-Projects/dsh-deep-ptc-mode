import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';

function setup(platform, localeId, presetEntries = new Map(), options = {}) {
  let plugin;
  let Card;
  let snapshot = { status: 'ready', writable: true, revision: 4,
    value: { environment: 'auto', wslDistribution: '', hostPlatform: platform } };
  const listeners = new Set();
  const localeListeners = new Set();
  let revision = 0;
  let dictionaries;
  const writes = [];
  const form = {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    async mutate(ops, revision) {
      writes.push({ ops, revision });
      snapshot = { ...snapshot, revision: snapshot.revision + 1,
        value: { ...snapshot.value, ...Object.fromEntries(ops.map(op => [op.path[0], op.value])) } };
      for (const listener of listeners) listener();
      return true;
    },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(name => {
      assert.ok(name === 'react' || name === 'react-dom', name); return React;
    }); } } },
    fetch: options.fetch ?? (async () => { throw new Error('fetch is not stubbed in this test'); }),
  });
  const ctx = {
    locale: {
      bind: () => key => dictionaries?.[localeId]?.[key] ?? key,
      register: (_, value) => { dictionaries = value; return () => {}; },
      getSnapshot: () => ({ revision }),
      subscribe(listener) { localeListeners.add(listener); return () => localeListeners.delete(listener); },
    },
    effect: callback => callback(),
    configForms: { get: () => form, whileServed: (_, register) => register(new Set(['deep-ptc-settings'])) },
    slots: {
      inject: (_, register) => register(),
      entries: name => presetEntries.get(name) ?? [],
      entriesOfSlot: name => presetEntries.get(name) ?? [],
      subscribe: () => () => {},
      register(slot, component) {
        if (slot.name === 'plugins.item') Card = component;
        if (presetEntries.has(slot.name)) {
          const { locale, inject, ...options } = slot;
          presetEntries.get(slot.name).push({ locale, inject, options, component });
        }
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  return { Card, form, writes, setSnapshot: value => { snapshot = value; for (const listener of listeners) listener(); },
    setLocale: id => { localeId = id; revision++; for (const listener of localeListeners) listener(); } };
}

test('settings follow DSH language changes while keeping the form and its saved status', async () => {
  const fixture = setup('win32', 'en');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(fixture.Card, { view: 'config' })); });
  try {
    assert.match(JSON.stringify(view.toJSON()), /Execution environment/u);
    await act(async () => view.root.findByType('select').props.onChange({ target: { value: 'wsl' } }));
    await act(async () => view.root.findByProps({ id: 'deep-ptc-distribution' }).props.onChange({ target: { value: 'Ubuntu' } }));
    await act(async () => fixture.setLocale('zh'));
    assert.match(JSON.stringify(view.toJSON()), /执行环境/u);
    assert.equal(view.root.findByProps({ id: 'deep-ptc-distribution' }).props.value, 'Ubuntu');
    assert.equal(fixture.writes.length, 0);
    await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.match(JSON.stringify(view.toJSON()), /已保存/u);
    await act(async () => fixture.setLocale('en'));
    assert.match(JSON.stringify(view.toJSON()), /Saved. New sessions/u);
    assert.equal(fixture.writes.length, 1);
  } finally {
    await act(async () => view.unmount());
  }
});

test('DSH preset surfaces translate only the Deep PTC display copy and keep the real selection ID', async () => {
  // The host publishes a language-neutral status line (presetDescription in lib/model.mjs).
  const row = { id: 'deep-ptc', name: 'Deep PTC', description: 'Deep PTC · WSL (Ubuntu)' };
  const safe = { ...row, description: 'Deep PTC · 安全模式 Safe mode: tool-jobs (m): boom' };
  const official = { id: 'ptc', name: 'Official PTC', description: 'Official description' };
  const snapshots = [{ options: [official, row] }, { options: [official, safe] }];
  const picks = [];
  const specs = [
    ['conversation.hero.agentPreset', undefined, 'useAgentPresetSeat'],
    ['conversation.session.header.actions', 'agent-preset', 'useAgentPresets'],
  ];
  const entries = new Map([...specs.map(([name, id, hook]) => [name, [{
    options: { id }, locale: 'settings.agentPreset',
    inject: () => ({ select: preset => picks.push(preset) }),
    component: props => React.createElement('div', null,
      ...props[hook](state => state.options).map(preset => React.createElement('button',
        { key: preset.id, title: preset.description, onClick: () => props.select(preset.id) }, preset.name))),
  }]]), ['settings.section', []]]);
  const fixture = setup('win32', 'en', entries);
  const views = [];
  try {
    for (const [index, [name, , hook]] of specs.entries()) {
      const [base, localized] = entries.get(name);
      assert.equal(localized.options.priority, -1);
      assert.equal(localized.inject, base.inject);
      await act(async () => views.push(Renderer.create(React.createElement(localized.component,
        { ...localized.inject(), [hook]: select => select(snapshots[index]) }))));
    }
    // Deep PTC has its own settings page; the Agent presets entry is never shadowed.
    assert.deepEqual(entries.get('settings.section').map(entry => entry.options.id), ['deep-ptc']);
    const titles = () => views.map(view => view.root.findAllByType('button').map(node => [node.props.children, node.props.title]));
    let [env, safeMode] = titles();
    assert.deepEqual(env[0], ['Official PTC', 'Official description']);
    assert.equal(env[1][0], 'Deep PTC Mode');
    assert.match(env[1][1], /Current environment: WSL \(Ubuntu\)/u);
    assert.match(safeMode[1][1], /Safe mode: tool-jobs \(m\): boom/u);
    await act(async () => views[0].root.findAllByType('button')[1].props.onClick());
    assert.deepEqual(picks, ['deep-ptc']);
    await act(async () => fixture.setLocale('zh'));
    [env, safeMode] = titles();
    assert.equal(env[1][0], '深度 PTC 模式');
    assert.match(env[1][1], /当前环境：WSL \(Ubuntu\)/u);
    assert.match(safeMode[1][1], /当前为安全模式：tool-jobs \(m\): boom/u);
    assert.deepEqual(row, { id: 'deep-ptc', name: 'Deep PTC', description: 'Deep PTC · WSL (Ubuntu)' });
  } finally {
    await act(async () => { for (const view of views) view.unmount(); });
  }
});

test('Windows settings save WSL and distribution atomically through the revisioned host form', async () => {
  const fixture = setup('win32');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(fixture.Card, { view: 'config' })); });
  const options = view.root.findAllByType('option');
  assert.equal(options.find(option => option.props.value === 'zsh').props.disabled, true);
  assert.equal(options.find(option => option.props.value === 'wsl').props.disabled, false);
  await act(async () => { view.root.findByType('select').props.onChange({ target: { value: 'wsl' } }); });
  await act(async () => { view.root.findByProps({ id: 'deep-ptc-distribution' }).props.onChange({ target: { value: ' Ubuntu ' } }); });
  await act(async () => { await view.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  assert.equal(fixture.writes.length, 1);
  assert.equal(fixture.writes[0].revision, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.writes[0].ops)), [
    { op: 'set', path: ['environment'], value: 'wsl' },
    { op: 'set', path: ['wslDistribution'], value: 'Ubuntu' },
    { op: 'set', path: ['shellExecutable'], value: '' },
  ]);
  await act(async () => { view.unmount(); });
});

test('PowerShell can select a discovered executable without writing the discovery list', async () => {
  const fixture = setup('win32');
  fixture.setSnapshot({ status: 'ready', writable: true, revision: 4, value: {
    environment: 'powershell', wslDistribution: '', hostPlatform: 'win32', shellExecutable: '',
    shellChoices: [{ id: 'path:C:\\PowerShell\\7\\pwsh.exe', label: 'PowerShell 7', path: 'C:\\PowerShell\\7\\pwsh.exe', family: 'powershell' }],
  } });
  let view;
  await act(async () => { view = Renderer.create(React.createElement(fixture.Card, { view: 'config' })); });
  assert.equal(view.root.findAllByProps({ id: 'deep-ptc-plugin-lab' }).length, 0);
  const shell = view.root.findByProps({ id: 'deep-ptc-shell' });
  assert.equal(shell.props.value, '');
  await act(async () => { shell.props.onChange({ target: { value: 'path:C:\\PowerShell\\7\\pwsh.exe' } }); });
  await act(async () => { await view.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.writes[0].ops)).map(op => op.path[0]), ['environment', 'wslDistribution', 'shellExecutable']);
  assert.equal(fixture.writes[0].ops[2].value, 'path:C:\\PowerShell\\7\\pwsh.exe');
  assert.equal(fixture.writes[0].ops.some(op => op.path[0] === 'shellChoices'), false);
  await act(async () => { view.unmount(); });
});

test('macOS offers native Zsh and Bash, and excludes Windows-only selections', async () => {
  const fixture = setup('darwin');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(fixture.Card, { view: 'config' })); });
  const options = view.root.findAllByType('option');
  assert.equal(options.find(option => option.props.value === 'wsl').props.disabled, true);
  assert.equal(options.find(option => option.props.value === 'powershell').props.disabled, true);
  assert.equal(options.find(option => option.props.value === 'zsh').props.disabled, false);
  assert.equal(options.find(option => option.props.value === 'bash').props.disabled, false);
  await act(async () => { view.unmount(); });
});

test('a stale draft keeps its original revision fence when another window updates settings', async () => {
  const fixture = setup('win32');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(fixture.Card, { view: 'config' })); });
  await act(async () => { view.root.findByType('select').props.onChange({ target: { value: 'powershell' } }); });
  await act(async () => { fixture.setSnapshot({ status: 'ready', writable: true, revision: 8,
    value: { environment: 'wsl', wslDistribution: 'Ubuntu', hostPlatform: 'win32' } }); });
  await act(async () => { await view.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  assert.equal(fixture.writes[0].revision, 4);
  await act(async () => { view.unmount(); });
});
test('optional bundled skills are searchable by their translated summary and have independent controls', async () => {
  const skills = ['deep-ptc-clean-code', 'deep-ptc-code-video-3d', 'a', 'b', 'c', 'd', 'e'].map(name =>
    ({ name, source: 'plugin', modelInvocable: true, hidden: false, description: 'English catalog description' }));
  const writes = [];
  const fetch = async (url, init) => {
    if (init?.body) writes.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ origin: 'live', skills }) };
  };
  const entries = new Map([['settings.section', []]]);
  setup('win32', 'zh', entries, { fetch });
  const entry = entries.get('settings.section').find(row => row.options.id === 'deep-ptc');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.component, {})); });
  try {
    const search = value => act(async () => view.root.findByProps({ className: 'dpt-skill-filter' }).props.onChange({ target: { value } }));
    const toggle = name => view.root.findByProps({ role: 'switch', 'aria-label': name });
    await search('镜头运动');
    assert.equal(view.root.findAllByProps({ className: 'dpt-skill-row' }).length, 1);
    const video = toggle('deep-ptc-code-video-3d');
    assert.equal(video.props.disabled, false);
    await act(async () => video.props.onClick());
    assert.deepEqual(writes, [{ name: 'deep-ptc-code-video-3d', hidden: true }]);
    await search('重构');
    assert.equal(toggle('deep-ptc-clean-code').props['aria-checked'], true);
  } finally { await act(async () => view.unmount()); }
});

test('CLI auxiliary calls are opt-in and do not change subagent permissions or host routes', async () => {
  const entries = new Map([['settings.section', []]]);
  const fixture = setup('win32', 'zh', entries);
  const [entry] = entries.get('settings.section');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.component, {})); });
  try {
    await act(async () => view.root.findByProps({ id: 'deep-ptc-settings-tab-group' }).props.onClick());
    const toggle = label => view.root.findByProps({ id: 'deep-ptc-settings-panel-group' })
      .findByProps({ role: 'switch', 'aria-label': label });
    const zh = '允许 CLI 处理纯文本辅助任务';
    assert.equal(toggle(zh).props['aria-checked'], false);
    await act(async () => toggle(zh).props.onClick());
    await act(async () => fixture.setLocale('en'));
    assert.equal(toggle('Allow isolated CLI text jobs').props['aria-checked'], true);
    assert.deepEqual(fixture.writes.map(({ ops }) => [ops[0].path[0], ops[0].value]), [['nativeText', true]]);
  } finally { await act(async () => view.unmount()); }
});

test('skill retention is opt-in and only writes the profile preference (#115)', async () => {
  const entries = new Map([['settings.section', []]]);
  const fixture = setup('win32', 'zh', entries);
  const [entry] = entries.get('settings.section');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.component, {})); });
  try {
    await act(async () => view.root.findByProps({ id: 'deep-ptc-settings-tab-skills' }).props.onClick());
    const toggle = label => view.root.findByProps({ id: 'deep-ptc-settings-panel-skills' })
      .findByProps({ role: 'switch', 'aria-label': label });
    const zh = '自动保留全部已加载的 Skill';
    const en = 'Automatically keep all loaded skills';
    assert.equal(toggle(zh).props['aria-checked'], false);
    await act(async () => toggle(zh).props.onClick());
    await act(async () => fixture.setLocale('en'));
    assert.equal(toggle(en).props['aria-checked'], true);
    await act(async () => toggle(en).props.onClick());
    assert.equal(toggle(en).props['aria-checked'], false);
    assert.deepEqual(fixture.writes.map(({ ops }) => [ops[0].path[0], ops[0].value]), [['autoKeepSkills', true], ['autoKeepSkills', false]]);
  } finally { await act(async () => view.unmount()); }
});

test('the skill manager lists skills and switches model visibility', async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/deep-ptc/skills/list') return { ok: true, json: async () => ({ origin: 'live', skills: [
      { name: 'deep-ptc-cards', description: 'Cards for results', feature: 'conversationCards', locked: true, source: 'plugin', modelInvocable: true, hidden: false },
      { name: 'dsh-doc', description: 'DSH documentation', source: 'bundled', modelInvocable: true, hidden: true },
      { name: 'user-gesture-only', description: 'Only the user can invoke it', source: 'runtime', modelInvocable: false, hidden: false },
    ] }) };
    if (url === '/deep-ptc/skills/set') return { ok: true, json: async () => ({ name: 'dsh-doc', hidden: false }) };
    return { ok: false, json: async () => ({}) };
  };
  const entries = new Map([['settings.section', []]]);
  const fixture = setup('win32', 'zh', entries, { fetch });
  const entry = entries.get('settings.section').find(row => row.options.id === 'deep-ptc');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.component, {})); });
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    const text = JSON.stringify(view.toJSON());
    assert.match(text, /Skill 管理/u);
    assert.match(text, /deep-ptc-cards/u);
    assert.match(text, /dsh-doc/u);
    assert.match(text, /DSH 内置/u);
    assert.match(text, /仅用户可调用/u);
    const switches = view.root.findAllByType('button').filter(node => node.props.role === 'switch' && node.props['aria-label']);
    const doc = switches.find(node => node.props['aria-label'] === 'dsh-doc');
    const cards = switches.find(node => node.props['aria-label'] === 'deep-ptc-cards');
    assert.equal(doc.props['aria-checked'], false, 'a hidden skill starts off');
    assert.equal(cards.props['aria-checked'], true);
    assert.equal(cards.props.disabled, true);
    await act(async () => { fixture.setSnapshot({ status: 'ready', revision: 5, writable: true,
      value: { hostPlatform: 'win32', conversationCards: false } }); });
    assert.equal(cards.props['aria-checked'], false);
    assert.equal(cards.props.disabled, true);
    await act(async () => { cards.props.onClick(); });
    assert.equal(calls.filter(call => call.url.endsWith('/set')).length, 0);
    await act(async () => { fixture.setSnapshot({ status: 'ready', revision: 6, writable: true,
      value: { hostPlatform: 'win32', conversationCards: true } }); });
    assert.equal(cards.props['aria-checked'], true);
    await act(async () => { doc.props.onClick(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    const saved = calls.find(call => call.url === '/deep-ptc/skills/set');
    assert.ok(saved, 'the switch saves through the plugin route');
    assert.deepEqual(JSON.parse(saved.init.body), { name: 'dsh-doc', hidden: false });
  } finally {
    await act(async () => { view.unmount(); });
  }
});

test('the settings page switches between basic, skill, card and Deep Group modules', async () => {
  const entries = new Map([['settings.section', []]]);
  const fixture = setup('win32', 'zh', entries, {
    fetch: async () => ({ ok: true, json: async () => ({ skills: [], origin: 'builtin' }) }),
  });
  const [entry] = entries.get('settings.section');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(entry.component, {})); });
  try {
    const tabs = () => view.root.findAll(node => node.props.role === 'tab');
    const panels = () => view.root.findAll(node => node.props.role === 'tabpanel');
    assert.deepEqual(tabs().map(tab => tab.props.children), ['基础设置', 'Skill 管理', '卡片功能管理', 'Deep Group']);
    assert.deepEqual(tabs().map(tab => tab.props['aria-selected']), [true, false, false, false]);
    assert.deepEqual(panels().map(panel => panel.props.hidden), [false, true, true, true]);
    assert.ok(panels()[0].findAllByType('select').length > 0, 'the basic module holds the environment form');
    await act(async () => tabs()[1].props.onClick());
    assert.deepEqual(tabs().map(tab => tab.props['aria-selected']), [false, true, false, false]);
    assert.deepEqual(panels().map(panel => panel.props.hidden), [true, false, true, true]);
    assert.ok(panels()[1].findAllByType('p').length > 0, 'the skill module keeps its own content mounted');
    await act(async () => tabs()[2].props.onClick());
    assert.deepEqual(panels().map(panel => panel.props.hidden), [true, true, false, true]);
    assert.equal(panels()[2].findAllByProps({ role: 'switch' }).length, 9, 'the card module holds the feature tree: cards, questions, tasks, confirmation policy, deep sleep, proposals, mobile, notice answers, project cards');
    await act(async () => tabs()[3].props.onClick());
    assert.deepEqual(panels().map(panel => panel.props.hidden), [true, true, true, false]);
    assert.equal(panels()[3].findAllByProps({ className: 'dpt-ratings' }).length,1);
    await act(async () => tabs()[0].props.onKeyDown({ key: 'ArrowRight', preventDefault() {} }));
    assert.deepEqual(tabs().map(tab => tab.props['aria-selected']), [false, true, false, false]);
  } finally { await act(async () => view.unmount()); }
});
