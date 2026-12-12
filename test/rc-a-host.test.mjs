import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { offer, sessionKind, workspace } from '../lib/core/rc-host.mjs';
import { supportsHost } from '../lib/core/rc-version.mjs';
import { bindingOf, bindingsOf, rememberRoot } from '../lib/tools/bindings.mjs';
import { lookupOf, usable } from '../lib/skill/skill-scope.mjs';
import { isSubagentSession } from '../lib/core/session-kind.mjs';

test('RC-only compatibility is narrower than the host semver floor', () => {
  for (const v of ['0.3.0-rc.1','0.3.0-rc.12','1.0.0-rc.2']) assert.ok(supportsHost(v));
  for (const v of [undefined, '0.2.2-rc.5','0.3.0-rc.0','0.3.0','0.4.0-alpha.4','0.4.0-beta.1','1.0.0','0.3.0-rc.1.evil']) assert.equal(supportsHost(v), false);
});

test('explicit origin wins over a parent; ambiguous historical sessions get no main-only access', () => {
  for (const origin of ['side','subagent','rewind']) {
    const session = { header: { origin, parentSession: 'p' } };
    assert.equal(sessionKind(session), origin);
    assert.equal(isSubagentSession(session), origin === 'subagent');
  }
  assert.equal(sessionKind({ header: {} }), 'main');
  assert.equal(sessionKind({ header: { parentSession:'p' } }), 'unknown');
  assert.equal(sessionKind({ header: { origin:'future' } }), 'unknown');
});

test('current local directory, remote selection and lost projection never reuse header.cwd', async () => {
  const session = { header:{ cwd: resolve('old') } };
  const dirs = { get: () => resolve('current'), ensure: () => { throw Error('local only'); } };
  const ctx = { get: k => k === 'workingDirectory' ? dirs : k === 'toolExecHosts' ? { allowHostSwitch:false } : undefined };
  assert.deepEqual(workspace(ctx, session), { kind:'local', cwd:resolve('current') });
  dirs.host = () => ({ id:'ssh1', cwd:'/work' });
  assert.deepEqual(workspace(ctx, session), { kind:'remote', host:'ssh1', cwd:'/work' });
  const lookup = await lookupOf(ctx, { session });
  assert.equal(lookup.host, 'ssh1');
  assert.ok(!usable(ctx, lookup, { resourceBase:{kind:'directory',path:'C:/local'} }));
  dirs.host = () => { throw Error('disposed'); };
  assert.equal(workspace(ctx, session).kind, 'unknown');
  assert.equal(workspace({ get() {} }, session).kind, 'unknown');
});

test('first lookup, later enable/disable, wrong Agent and stale execution are all checked', () => {
  let source, releases = 0, calls = 0;
  const agent = { allowed:true };
  const off = offer({tools:{ include(s) { source = s; return () => releases++; } }},
    { name:'group', execute(){ return ++calls; } }, a => a.allowed);
  const first = source.getAll(agent)[0];
  assert.equal(first, source.get('group', agent));
  assert.equal(first.execute({}, {agent}), 1);
  assert.deepEqual(source.getAll({}), []);
  agent.allowed = false;
  assert.equal(source.get('group', agent), undefined);
  assert.throws(() => first.execute({}, {agent}), /unavailable/);
  agent.allowed = true;
  assert.equal(source.get('group',agent),first);
  off(); off();
  assert.equal(releases,1);
  assert.throws(() => first.execute({}, {agent}), /unavailable/);
  assert.equal(calls,1);
});

test('a wrapped entry uses its own public PTC step bindings until disposal', () => {
  const entry = { name:'run_code' }, def = {name:'task'}, agent = {}, step = { agent };
  const release = rememberRoot({ get: () => entry, bindings(a,s) {
    assert.equal(a,agent); assert.equal(s,step); return [def];
  } });
  const tools = { get: n => n === 'run_code' ? {origin:entry} : undefined, getAll: () => [entry] };
  assert.deepEqual(bindingsOf(tools,agent,step),[def]);
  assert.equal(bindingOf(tools,'task',agent,step),def);
  release();
  assert.deepEqual(bindingsOf(tools,agent,step),[entry]);
});
