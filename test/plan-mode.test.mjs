import assert from 'node:assert/strict';
import test from 'node:test';
import { liveParts, setManaged } from '../lib/context/context-parts.mjs';
import { planningPrompt, planBlocksExecution } from '../lib/core/plan-mode.mjs';
import { nativeInstructions, stateFor } from '../lib/native/model-input.mjs';
import { apply, install } from '../lib/tasks/task-context.mjs';
import { blankTask, foldTask, records, TASK_EVENT, TASK_KEY } from '../lib/tasks/task-state.mjs';
import { taskRuntime } from '../lib/tasks/task-tool.mjs';

test('plan mode suppresses all three task prompts per agent without spending reminders or changing the gate', async t => {
  const session = { id: 'plan', header: { agentPreset: 'deep-ptc' } };
  const sent = [];
  const agent = { session, followup: message => sent.push(message), ctx: { get: () => ({ get: () => ({ active: false }) }) } };
  const other = { session: { id: 'other', header: session.header } };
  const prompts = new Map(), handlers = new Map();
  let plan = { active: true }, task = blankTask();
  const services = {
    agentPresets: { serviceFor: (scope, name) => scope === agent && name === 'planMode'
      ? { get: selected => selected === agent ? plan : undefined } : undefined },
    agents: { get: id => id === session.id ? agent : other },
  };
  const ctx = {
    get: key => services[key],
    effect(run) { const dispose = run(); if (dispose) t.after(dispose); },
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    plugin: row => ({ await: async () => { if (row.name === 'deep-ptc-task-prompt') await row.apply(ctx); } }),
    sessionProjections: { register: row => ({ dispose() {}, stateOf: s => row.key === TASK_KEY && s === session ? task : undefined }) },
    systemPrompt: { section: row => { prompts.set(row.name, row); }, context: row => { prompts.set(row.name, row); } },
  };
  const run = name => handlers.get('tools/pre-execute').reduceRight((next, fn) =>
    () => fn({ name, agent }, next), () => ({ kind: 'allow' }))().kind;
  await install(ctx, async () => () => {});
  await apply(ctx);
  const user = { seq: 1, type: 'user/message', data: { role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: 'Review the module' }] } };
  task = foldTask(task, user);
  for (const fn of handlers.get('session/event')) fn(session, user);
  const section = prompts.get('deep-ptc:task');
  const render = () => [...prompts.values()].map(row => row.text({ agent }));
  assert.equal(prompts.size, 3);
  assert.match(section.text({ agent: other }), /make task your first work tool/);
  for (const state of [{ active: true }, { active: false, pending: true }]) {
    plan = state;
    assert.deepEqual(render(), ['', '', '']);
    assert.deepEqual(liveParts({ agent }), []);
    assert.equal(run('read'), 'allow');
    assert.equal(run('exit_plan_mode'), 'allow');
    assert.equal(run('write'), 'deny');
    assert.equal(run('bash'), 'deny');
  }
  plan = { active: true, pending: false };
  assert.match(section.text({ agent }), /make task your first work tool/);
  assert.equal(planBlocksExecution(ctx, agent), true, 'exit has not committed yet');
  plan = { active: false };
  const [guide, state, reminder] = render();
  assert.match(guide, /make task your first work tool/);
  assert.match(state, /No task card yet/);
  assert.match(reminder, /task action=file now/);
  setManaged(session, true);
  assert.deepEqual(liveParts({ agent }).map(row => row.name), ['deep-ptc:task-reminder', 'deep-ptc:task-state']);
  assert.equal(run('write'), 'deny', 'leaving plan mode does not activate a task');

  task = foldTask(task, { seq: 2, type: TASK_EVENT,
    data: records.confirm([{ id: 'G1', section: 'goal', text: 'Review the module' }], 'new') });
  plan = { active: true };
  assert.equal(await taskRuntime.kick(session), false);
  assert.equal(taskRuntime.canGroup(session), false);
  assert.equal(sent.length, 0);
  plan = { active: false };
  assert.equal(taskRuntime.canGroup(session), true);
  assert.equal(await taskRuntime.kick(session), true);
  assert.equal(sent.length, 1);
});

test('older hosts retain direct plan controller support, and missing services preserve task prompts', () => {
  const agent = { ctx: { get: name => name === 'planMode' ? { get: () => ({ active: true }) } : undefined } };
  assert.equal(planningPrompt({}, agent), true);
  assert.equal(planningPrompt({}, {}), false);
  const broken = { agentPresets: { serviceFor() { throw Error('reloading'); } } };
  assert.equal(planningPrompt(broken, agent), false);
  assert.throws(() => planBlocksExecution(broken, agent), /reloading/);
});

test('native threads get the current plan instruction on every turn, including resumes', () => {
  const snapshot = planning => stateFor({}, {}, 'main', { instructions: 'delegate' }, planning);
  assert.doesNotMatch(nativeInstructions('main', true), /host\.task/);
  assert.match(nativeInstructions('main', false), /host\.task/);
  assert.match(snapshot(true).modeInstructions, /read-only/);
  assert.doesNotMatch(JSON.stringify(snapshot(true)), /"delegate"/);
  assert.equal(snapshot(false).planMode, false);
  assert.match(snapshot(false).modeInstructions, /plan mode is off/);
});
