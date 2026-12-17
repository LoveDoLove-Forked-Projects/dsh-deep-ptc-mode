// Real team service, journal fold and dispatch pump. Host persistence and executors are controllable.
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { blankTeam, foldTeam, TEAM_EVENT } from '../lib/team/team-state.mjs';
import { createTeamService } from '../lib/team/team-service.mjs';
import { createDispatcher } from '../lib/group-system/dispatcher.mjs';
import { agents } from '../lib/group-system/rules.mjs';

export async function world(t, opts = {}) {
  const session = { id: 'main' };
  const events = opts.events ?? [];
  let state = events.reduce(foldTeam, blankTeam());
  const live = { now: 1000, active: true, durable: true, task: { enabled: true, status: 'confirmed', version: 1, rev: 1 },
    execution: { state: 'ready' }, group: { contextEpoch: 0, cards: [] }, quotas: {},
    members: Object.fromEntries(agents.map(id => [id, { awake: true, status: 'idle' }])) };
  let driver, seq = 0;
  const calls = [], interrupted = [], warnings = [], timers = new Map();
  const store = { read: () => state, async append(_, data) {
    const e = { type: TEAM_EVENT, data: JSON.parse(JSON.stringify(data)) };
    events.push(e);
    state = foldTeam(state, e);
    await opts.flush?.(data, live);
    return live.durable;
  } };
  const service = createTeamService({ store, git: false, now: () => live.now, cliMembers: () => live.members,
    quotas: () => live.quotas, readExecution: () => live.execution, readTask: () => live.task,
    runtime: { ready: () => true, group: () => live.group, busy: (_,id) => live.members[id]?.status === 'running' },
    onChange: s => driver?.signal(s) });
  const actor = id => service.actorFor(session, id);
  const write = (id, op, args = {}) => service.write(session, actor(id), { op, opId: 'op-' + events.length + '-' + (++seq), ...args });
  const ok = async (...args) => {
    const res = await write(...args);
    assert.equal(res.ok, true, JSON.stringify(res.error));
    return res.result;
  };
  const read = async (id, op = 'overview', args = {}) => (await service.read(session, actor(id), { op, ...args })).data;
  const bounds = () => ({ expectRev: state.system?.plan?.rev ?? 0, taskVersion: live.task.version, leaderRev: state.leaderRev });
  const publish = async (plan, auth = true) => {
    const input = { plan, ...bounds() };
    const preview = await ok(state.leader, 'plan.preview', input);
    const result = await ok(state.leader, 'plan.commit', { ...input, token: preview.token });
    if (auth && result.status === 'pending') await ok('user', 'plan.authorize', bounds());
    return result;
  };
  const signal = () => driver?.signal(session);
  const settle = async () => { for (let n = 0; n < 5; n++) await tick(); };
  const dispose = () => { driver?.dispose(); live.active = false; service.dispose(); };
  if (!events.length) await ok('user', 'leader.set', { leader: 'codex', leaderRev: 0 });
  const create = (owner, reviewers = [], more = {}) => ok('codex','item.create', {
    title: 'Work ' + owner, leaderRev: state.leaderRev, owner, reviewers, ...more });
  const doItem = (who, op, id, more = {}) => ok(who, op, { itemId: id, expectRev: state.items[id]?.rev, ...more });
  driver = createDispatcher({ service, active: () => live.active, warn: m => warnings.push(m),
    interrupt: (_, d) => interrupted.push(d), timer: (cb, delay) => { timers.set(cb, delay); return cb; }, cancel: cb => timers.delete(cb),
    execute: async (_, d, hooks) => {
      if (opts.execute) return opts.execute({ d, hooks, live, calls });
      const data = hooks.prepare();
      assert.ok(data);
      hooks.started();
      calls.push(data);
      hooks.accepted('native');
      return { ok: true };
    } });
  t.after(dispose);
  return { session, state: () => state, events, service, live, calls, interrupted, warnings, timers,
    ok, write, create, doItem, read, publish, signal, settle, dispose, bounds };
}

export const first = { id: 'build', when: { open: 'W1' }, action: { start: 'W1', target: 'codex' } };
export const review = { id: 'check', when: { submitted: 'W1' }, action: { review: 'W1', target: 'claude' } };
export const revise = { id: 'fix', when: { changesRequested: 'W1' }, action: { revise: 'W1', target: 'codex' }, loop: 'L1' };
export const loop = { id: 'L1', item: 'W1', limit: 2, onExhausted: 'leaderDecision' };
export const ample = { level: 'ample', until: 2_000_000, value: 80, unit: 'percent' };
