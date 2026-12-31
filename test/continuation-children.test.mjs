import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { installContinuation } from '../lib/tasks/continuation.mjs';
import { blankTask, foldTask, records, TASK_EVENT } from '../lib/tasks/task-state.mjs';

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = { id: 'parent' };
  const sent = [], handlers = {}, catalog = [];
  const parent = { session, status: 'idle', inbox: {}, followup: msg => sent.push(msg) };
  const services = {
    agents: new Map([[session.id, parent]]),
    sessionProjections: { getProjections: (s, keys) => {
      assert.deepEqual(keys, ['subagentCatalog']);
      return { values: { subagentCatalog: s === session ? catalog : [] } };
    } },
  };
  const ctx = {
    get: key => services[key], on: (name, fn) => { handlers[name] = fn; },
    effect: fn => { t.after(fn()); },
  };
  const task = foldTask(blankTask(), { type: TASK_EVENT, seq: 1,
    data: records.confirm([{ id: 'G1', section: 'goal', text: 'Review' }], 'new') });
  const { maybeContinue } = installContinuation(ctx, { read: () => task, applies: s => s === session, blocked: () => false });
  const child = id => {
    const agent = { session: { id }, status: 'running' };
    catalog.push({ id, mode: 'continuable' });
    services.agents.set(id, agent);
    return agent;
  };
  const end = (s = session, kind = 'completed') => handlers['session/event'](s, { type: 'turn/end', data: { reason: { kind } } });
  const advance = async () => { t.mock.timers.tick(701); await flush(); };
  return { end, child, handlers, session, parent, task, services, sent, advance, kick: () => maybeContinue(session, undefined, 'Resume now.') };
}

test('#122: concurrent children, repeated settlement signals and caller delivery yield one round', async t => {
  const c = fixture(t);
  const a = c.child('a'), b = c.child('b');
  c.end();
  await c.advance();
  assert.equal(c.sent.length, 0);
  a.status = 'idle';
  c.end(a.session);
  c.handlers['subagent/end']({ id: 'a' });
  await c.advance();
  assert.equal(c.sent.length, 0);
  c.services.agents.delete('b');
  c.handlers['subagent/end']({ id: 'b' });
  c.handlers['session/disposed'](b.session);
  await c.advance();
  await c.advance();
  assert.equal(c.sent.length, 1);
});

test('#122: parent delivery owns the next turn and cancels the deferred fallback', async t => {
  const c = fixture(t);
  const a = c.child('a');
  c.end();
  await c.advance();
  a.status = 'idle';
  c.end(a.session);
  c.handlers['session/event'](c.session, { type: 'turn/start' });
  await c.advance();
  assert.equal(c.sent.length, 0);
  c.end();
  await c.advance();
  assert.equal(c.sent.length, 1);
});

for (const [name, invalidate] of Object.entries({
  hold: c => { c.task.hold = {}; },
  pause: c => { c.task.paused = true; },
  edit: c => { c.task.editing = { seq: 2 }; },
  revision: c => { ++c.task.rev; },
  pending: c => { c.parent.inbox.hasPending = true; },
  interruption: c => c.end(c.session, 'interrupted'),
  disposal: c => c.handlers['session/disposed'](c.session),
  replacement: c => c.services.agents.set(c.session.id, { ...c.parent, session: { ...c.session } }),
})) test('#122: a deferred resume cannot override ' + name, async t => {
  const c = fixture(t);
  const a = c.child('a');
  assert.equal(await c.kick(), false);
  invalidate(c);
  a.status = 'idle';
  c.handlers['subagent/end']({ id: 'a' });
  await c.advance();
  assert.equal(c.sent.length, 0);
});

test('manual resume supersedes a timer, retains its lead and rechecks a late child', async t => {
  const c = fixture(t);
  c.end();
  const result = c.kick();
  const a = c.child('a');
  assert.equal(await result, false);
  await c.advance();
  assert.equal(c.sent.length, 0);
  a.status = 'idle';
  c.handlers['session/disposed'](a.session);
  await c.advance();
  assert.equal(c.sent.length, 1);
  assert.match(c.sent[0].content[0].text, /Resume now/u);
});

test('a new turn cancels an in-flight manual resume even if the task rev stays the same', async t => {
  const c = fixture(t);
  const result = c.kick();
  c.handlers['session/event'](c.session, { type: 'turn/start' });
  assert.equal(await result, false);
  assert.equal(c.sent.length, 0);
});

test('a late turn/end or disposal from an old session cannot steal a replacement timer', async t => {
  const c = fixture(t);
  const old = { id: c.session.id };
  c.end();
  c.end(old);
  c.handlers['session/disposed'](old);
  await c.advance();
  assert.equal(c.sent.length, 1);
});

test('settlement in the same microtask as resume retains the deferred timer', async t => {
  const c = fixture(t);
  const a = c.child('a');
  const result = c.kick();
  a.status = 'idle';
  c.handlers['subagent/end']({ id: 'a' });
  assert.equal(await result, false);
  await c.advance();
  assert.equal(c.sent.length, 1);
});

test('unrelated sessions, historical children and unavailable catalogs do not block', async t => {
  const c = fixture(t);
  c.services.agents.set('other', { status: 'running' });
  c.child('past').status = 'idle';
  c.child('removed');
  c.services.agents.delete('removed');
  assert.equal(await c.kick(), true);
  c.services.sessionProjections.getProjections = () => { throw Error('projection unavailable'); };
  assert.equal(await c.kick(), true);
  delete c.services.sessionProjections;
  assert.equal(await c.kick(), true);
});
