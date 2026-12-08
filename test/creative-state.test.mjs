import test from 'node:test';
import assert from 'node:assert/strict';
import { CREATIVE_COMMAND, CREATIVE_EVENT, blankCreative, creativeOn, creativeSubagent, foldCreative, installRoot, isCreativeTool, parseCreative } from '../lib/creative/creative-state.mjs';
import { createCompatibilityState } from '../lib/tools/tool-policy.mjs';

function fakeHost() {
  const commands = new Map();
  const effects = [];
  const appends = [];
  let registered;
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return { presetForSession: session => session?.preset };
      return undefined;
    },
    effect(callback) { const dispose = callback(); effects.push(dispose); return dispose; },
    logger: { warn() {} },
    sessionProjections: { async register(definition) {
      const states = new Map();
      registered = {
        definition, states,
        stateOf(session) {
          if (!states.has(session)) states.set(session, definition.init(session.header));
          return states.get(session);
        },
        dispose() {},
      };
      return registered;
    } },
    commands: { register(definition) { commands.set(definition.name, definition); } },
  };
  const append = (session, type, data) => {
    appends.push({ session, type, data });
    if (registered) for (const [key, state] of registered.states) registered.states.set(key, registered.definition.apply(state, { type, data, ignorable: true }));
  };
  return { ctx, commands, effects, appends, get projection() { return registered; } };
}

const session = (id, preset = 'deep-ptc', header = {}) => ({ id, preset, header: { agentPreset: preset, ...header } });
const run = (host, target, action) => host.commands.get(CREATIVE_COMMAND).handler({ agent: { session: target }, rawInput: JSON.stringify({ action }) });

test('two Deep PTC conversations toggle independent flags; subagents and other modes are refused', async () => {
  // The projection applies the appended record the way the host does.
  const host2 = fakeHost();
  const records = async () => (s, e, d) => {
    host2.appends.push({ session: s, type: e, data: d });
    const projection = host2.projection;
    const state = projection.stateOf(s);
    projection.states.set(s, projection.definition.apply(state, { type: e, data: d, ignorable: true }));
  };
  await installRoot(host2.ctx, records, { attempts: 1, backoffMs: 0 });
  const a = session('a');
  const b = session('b');
  const standard = session('c', 'standard');
  const sub = session('s', 'deep-ptc', { parentSession: 'a' });
  host2.projection.stateOf(sub);
  assert.equal(creativeOn(a), false);
  assert.equal(run(host2, a, 'on').kind, 'success');
  assert.equal(creativeOn(a), true);
  assert.equal(creativeOn(b), false);
  assert.equal(run(host2, b, 'on').kind, 'success');
  assert.equal(creativeOn(b), true);
  assert.equal(run(host2, a, 'off').kind, 'success');
  assert.equal(creativeOn(a), false);
  assert.equal(creativeOn(b), true, 'b keeps its own choice');
  assert.equal(run(host2, standard, 'on').kind, 'error');
  assert.equal(run(host2, sub, 'on').kind, 'error');
  assert.equal(creativeSubagent(sub), true);
  host2.effects.forEach(effect => effect?.());
  assert.equal(creativeOn(a), false, 'the layer is gone after dispose');
});

test('the state and its record shape are narrow and stable', () => {
  assert.deepEqual(blankCreative(), { v: 1, on: false, subagent: false });
  assert.deepEqual(parseCreative({ v: 1, on: true }), { v: 1, on: true, subagent: false });
  assert.deepEqual(parseCreative({ v: 1, on: true, subagent: true }), { v: 1, on: true, subagent: true });
  assert.throws(() => parseCreative({ v: 2, on: true }), /Invalid/u);
  const state = blankCreative();
  assert.equal(foldCreative(state, { type: 'other', data: { v: 1, on: true }, ignorable: true }), state);
  assert.deepEqual(foldCreative(state, { type: CREATIVE_EVENT, data: { v: 1, on: true, subagent: true }, ignorable: true }), { v: 1, on: true, subagent: false });
  assert.equal(isCreativeTool('cordis_inspect_list'), true);
  assert.equal(isCreativeTool('cordis_inspect_query'), true);
  assert.equal(isCreativeTool('bash'), false);
  assert.equal(isCreativeTool('plugin_manager'), false);
});

test('the tool catalog hides creative tools until the conversation opts in, and refuses a direct call', async () => {
  const host = fakeHost();
  const records = async () => (s, e, d) => {
    const projection = host.projection;
    const state = projection.stateOf(s);
    projection.states.set(s, projection.definition.apply(state, { type: e, data: d, ignorable: true }));
  };
  await installRoot(host.ctx, records, { attempts: 1, backoffMs: 0 });
  try {
    const on = session('on');
    const off = session('off');
    assert.equal(run(host, on, 'on').kind, 'success');
    const definitions = [
      { name: 'bash', description: 'shell', parameters: {} },
      { name: 'cordis_inspect_list', description: 'inspect the host', parameters: {} },
    ];
    const tools = { definitions: () => definitions, get: name => definitions.find(def => def.name === name) };
    const state = createCompatibilityState(tools, [], { read: () => undefined }, {});
    assert.deepEqual(state.sdkDefinitions({ session: off }).map(def => def.name), ['bash']);
    assert.deepEqual(state.sdkDefinitions({ session: on }).map(def => def.name).sort(), ['bash', 'cordis_inspect_list']);
    assert.match(state.guard({ agent: { session: off }, name: 'cordis_inspect_list' }), /creative mode is off/u);
    assert.equal(state.guard({ agent: { session: on }, name: 'cordis_inspect_list' }), undefined);
    assert.equal(state.search({ session: off }, { query: 'inspect' }).total, 0);
    assert.equal(state.search({ session: on }, { query: 'inspect' }).total, 1);
  } finally {
    host.effects.forEach(effect => effect?.());
  }
});

test('a transient projection registration failure is retried instead of disabling the mode', async () => {
  const host = fakeHost();
  const original = host.ctx.sessionProjections.register;
  let attempts = 0;
  host.ctx.sessionProjections.register = async definition => {
    attempts += 1;
    if (attempts < 3) throw new Error('transient');
    return original(definition);
  };
  const records = async () => (s, e, d) => {
    const projection = host.projection;
    const current = projection.stateOf(s);
    projection.states.set(s, projection.definition.apply(current, { type: e, data: d, ignorable: true }));
  };
  await installRoot(host.ctx, records, { attempts: 3, backoffMs: 0 });
  try {
    assert.equal(attempts, 3);
    const a = session('a');
    assert.equal(run(host, a, 'on').kind, 'success');
    assert.equal(creativeOn(a), true);
  } finally {
    host.effects.forEach(effect => effect?.());
  }
});
