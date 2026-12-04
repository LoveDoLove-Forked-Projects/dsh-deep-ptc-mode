import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';

function fixture() {
  let plugin;
  const slots = new Map();
  const calls = [];
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = { uiConversation: { events: { register() {} } }, locale: { bind: () => key => key, register() {} }, effect: fn => fn(),
    configForms: { get() {}, whileServed: () => () => {} },
    remote: { commands: { async execute(...args) { calls.push(args); return { ok: true, value: { result: { kind: 'success' } } }; } } },
    slots: { inject: (name, callback) => callback(), register: (slot, render) => { slots.set(slot.id ?? slot.key, { slot, render }); } },
  };
  ctx.inject = (deps, callback) => callback(ctx);
  plugin.apply(ctx);
  const skill = slots.get('deep-ptc-skills');
  assert.ok(skill, 'skill card slot registered');
  return { skill, slots, calls };
}

const viewOf = state => key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcSkills' ? state : undefined;

// The card asks only while a compaction waits for the answer.
const cardState = (open = true) => ({ v: 1, turn: 2, phase: 'idle', decision: open ? { id: 'c1', open: true } : null, skills: [
  { name: 'office', description: 'Create Office files.', enabled: true, loadedTurn: 2 },
  { name: 'research', description: 'Search the web.', enabled: false, loadedTurn: 1 },
] });

async function render(f, props) {
  let view;
  await act(async () => { view = Renderer.create(React.createElement(f.skill.render, props)); });
  return view;
}

const payload = call => JSON.parse(call[1].slice('/deep-ptc-skill-state '.length));

test('the skill card sits in the input dock and shows only while a compaction asks', async () => {
  const f = fixture();
  assert.equal(f.skill.slot.name, 'conversation.input.dock');
  assert.equal(f.slots.has('deep-ptc-skill-tail'), false, 'no card at the end of each turn');
  const injected = f.skill.slot.inject('session-A');
  const asking = await render(f, { ...injected, useProjection: viewOf(cardState()) });
  assert.match(JSON.stringify(asking.toJSON()), /Create Office files\./u);
  await act(async () => asking.unmount());
  const idle = await render(f, { ...injected, useProjection: viewOf(cardState(false)) });
  assert.equal(idle.toJSON(), null, 'without an open question the card stays away');
  await act(async () => idle.unmount());
  const answered = await render(f, { ...injected, useProjection: viewOf({ ...cardState(), decision: { id: 'c1', open: false } }) });
  assert.equal(answered.toJSON(), null);
  await act(async () => answered.unmount());
});

test('skill card renders descriptions, a closing summary, switches and the confirm button', async () => {
  const f = fixture();
  const injected = f.skill.slot.inject('session-A');
  const view = await render(f, { ...injected, useProjection: viewOf(cardState()) });
  const text = JSON.stringify(view.toJSON());
  assert.match(text, /Create Office files\./u);
  assert.match(text, /Search the web\./u);
  assert.match(text, /skillClosing/u, 'a skill that will leave is announced');
  const switches = view.root.findAllByProps({ role: 'switch' });
  assert.equal(switches.length, 2);
  assert.equal(switches[0].props['aria-checked'], true);
  assert.equal(switches[1].props['aria-checked'], false);
  await act(async () => { switches[0].props.onClick(); });
  const call = f.calls.at(-1);
  assert.equal(call[0], 'session-A');
  assert.match(call[1], /^\/deep-ptc-skill-state /u);
  assert.deepEqual(payload(call), { action: 'set', name: 'office', enabled: false });
  assert.equal(call[2].length, 0);
  const confirm = view.root.findAllByType('button').find(node => node.props.children === 'skillConfirm');
  await act(async () => { confirm.props.onClick(); });
  assert.deepEqual(payload(f.calls.at(-1)), { action: 'decide', id: 'c1' });
  await act(async () => view.unmount());
});

test('bulk actions send one command and are disabled when they would change nothing', async () => {
  const f = fixture();
  const injected = f.skill.slot.inject('session-B');
  let view = await render(f, { ...injected, useProjection: viewOf(cardState()) });
  const button = label => view.root.findAllByType('button').find(node => node.props.children === label);
  await act(async () => { button('skillCloseAll').props.onClick(); });
  assert.deepEqual(payload(f.calls.at(-1)), { action: 'all', enabled: false });
  await act(async () => view.unmount());

  const allOn = { ...cardState(), skills: cardState().skills.map(row => ({ ...row, enabled: true })) };
  view = await render(f, { ...injected, useProjection: viewOf(allOn) });
  assert.equal(button('skillKeepAll').props.disabled, true);
  assert.equal(button('skillCloseAll').props.disabled, false);
  await act(async () => view.unmount());
});

test('long skill lists are folded until the user expands them', async () => {
  const f = fixture();
  const skills = Array.from({ length: 6 }, (_, index) => ({ name: `skill-${index}`, description: '', enabled: true, loadedTurn: 1 }));
  const view = await render(f, { ...f.skill.slot.inject('s'), useProjection: viewOf({ ...cardState(), skills }) });
  assert.equal(view.root.findAllByProps({ role: 'switch' }).length, 4);
  const more = view.root.findAllByType('button').find(node => node.props.className === 'dpt-link');
  await act(async () => { more.props.onClick(); });
  assert.equal(view.root.findAllByProps({ role: 'switch' }).length, 6);
  await act(async () => view.unmount());
});

test('the card can appear after the projection becomes available without changing hook order', async () => {
  const f = fixture();
  const injected = f.skill.slot.inject('session-D');
  let state;
  const projection = key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcSkills' ? state : undefined;
  const props = { ...injected, useProjection: projection };
  const view = await render(f, props);
  assert.equal(view.toJSON(), null);
  state = cardState();
  await act(async () => { view.update(React.createElement(f.skill.render, props)); });
  assert.equal(view.root.findAllByProps({ role: 'switch' }).length, 2);
  await act(async () => view.unmount());
});

test('non-Deep-PTC sessions never read the skill projection', async () => {
  const f = fixture();
  let skillProjectionRead = false;
  const view = await render(f, { ...f.skill.slot.inject('session-E'),
    useProjection: key => {
      if (key === 'agentPreset') return 'standard';
      if (key === 'deepPtcSkills') { skillProjectionRead = true; throw new Error('must not read'); }
      return undefined;
    } });
  assert.equal(view.toJSON(), null);
  assert.equal(skillProjectionRead, false);
  await act(async () => view.unmount());
});

test('the card is empty without skills, and a broken projection is not hidden as "no skills"', async () => {
  const f = fixture();
  const injected = f.skill.slot.inject('session-C');
  const view = await render(f, { ...injected, useProjection: viewOf({ ...cardState(), skills: [] }) });
  assert.equal(view.toJSON(), null);
  await act(async () => view.unmount());
  const throwing = key => {
    if (key === 'agentPreset') return 'deep-ptc';
    if (key === 'deepPtcSkills') throw new Error('unavailable');
    return undefined;
  };
  assert.throws(() => Renderer.create(React.createElement(f.skill.render, { ...injected, useProjection: throwing })), /unavailable/u);
});

test('the session bridge renders nothing visible and reads only the preset for other modes', async () => {
  const f = fixture();
  const bridge = f.slots.get('deep-ptc-session');
  assert.equal(bridge.slot.name, 'conversation.session.header.actions');
  let sessionsRead = false;
  let view;
  await act(async () => { view = Renderer.create(React.createElement(bridge.render, { sessionId: 'other',
    useProjection: key => key === 'agentPreset' ? 'standard' : assert.fail(`read ${key}`),
    useSessionStatus: select => select(new Map()),
    useSessions: () => { sessionsRead = true; return {}; } })); });
  const json = view.toJSON();
  assert.equal(json.props.hidden, true, 'only the hidden marker is rendered');
  assert.equal(sessionsRead, false, 'other modes never read the subagent catalog');
  await act(async () => view.unmount());
});

test('a failing bridge leaves the conversation header intact', async () => {
  const f = fixture();
  const bridge = f.slots.get('deep-ptc-session');
  const warn = console.warn;
  const error = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    let view;
    await act(async () => { view = Renderer.create(React.createElement(bridge.render, { sessionId: 'deep',
      useProjection: () => 'deep-ptc', useSessionStatus: () => { throw new Error('status unavailable'); } })); });
    assert.equal(view.toJSON(), null);
    await act(async () => view.unmount());
  } finally {
    console.warn = warn;
    console.error = error;
  }
});

test('a skill switch leaves no command row in the conversation, but a failed switch is still shown', async () => {
  const f = fixture();
  const row = f.slots.get('deep-ptc-skill-state');
  assert.equal(row.slot.name, 'conversation.chat.commandview');
  let view;
  await act(async () => { view = Renderer.create(React.createElement(row.render, {
    node: { name: 'deep-ptc-skill-state', outcome: { kind: 'success', text: 'Skill card updated' } } })); });
  const hidden = view.toJSON();
  assert.equal(hidden.props.hidden, true);
  assert.equal(hidden.props['data-dpt-hidden-command'], 'deep-ptc-skill-state');
  assert.doesNotMatch(JSON.stringify(hidden), /Skill card updated/u);
  await act(async () => view.update(React.createElement(row.render, { node: { name: 'deep-ptc-skill-state', outcome: null } })));
  assert.equal(view.toJSON().props.hidden, true, 'a running switch is not shown either');
  await act(async () => view.update(React.createElement(row.render, {
    node: { name: 'deep-ptc-skill-state', outcome: { kind: 'error', text: 'No conversation is active' } } })));
  assert.match(JSON.stringify(view.toJSON()), /No conversation is active/u);
  await act(async () => view.unmount());
  assert.equal(f.slots.has('deep-ptc-reset-tools'), false, 'the explicit reset keeps its host row');
});

test('Deep PTC skills show their summary in the display language; other skills keep the catalog text', async () => {
  let plugin;
  let dictionaries;
  const slots = new Map();
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: definition => { plugin = definition.factory(() => React); } } },
  });
  const ctx = { uiConversation: { events: { register() {} } }, locale: { bind: () => key => key, register(_ns, value) { dictionaries = value; } }, effect: fn => fn(),
    configForms: { get() {}, whileServed: () => () => {} }, remote: { commands: { async execute() { return { ok: true }; } } },
    slots: { inject: (name, callback) => callback(), register: (slot, render) => { slots.set(slot.id ?? slot.key, { slot, render }); } } };
  ctx.inject = (deps, callback) => callback(ctx);
  plugin.apply(ctx);
  const skill = slots.get('deep-ptc-skills');
  const state = { v: 1, turn: 2, phase: 'idle', decision: { id: 'c1', open: true }, skills: [
    { name: 'deep-ptc-windows-wsl', description: 'Work across Windows and WSL: path mapping…', enabled: true, loadedTurn: 2 },
    { name: 'office', description: 'Create Office files.', enabled: true, loadedTurn: 2 }] };
  for (const [language, expected] of [['zh', /Windows 与 WSL 双环境/u], ['en', /Windows and WSL: path mapping and non-ASCII paths/u]]) {
    const t = key => dictionaries[language][key] ?? key;
    let view;
    await act(async () => { view = Renderer.create(React.createElement(skill.render, { ...skill.slot.inject('session-A'), t, useProjection: viewOf(state) })); });
    const text = JSON.stringify(view.toJSON());
    assert.match(text, expected, language);
    assert.match(text, /Create Office files\./u, 'a skill from elsewhere keeps its own description');
    await act(async () => view.unmount());
  }
});
