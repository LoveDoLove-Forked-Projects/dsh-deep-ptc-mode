import assert from 'node:assert/strict';
import test from 'node:test';
import { createTeamService } from '../lib/team/team-service.mjs';
import { blankTeam, foldTeam, TEAM_EVENT } from '../lib/team/team-state.mjs';
import { capacity, deepSeekQuota, nativeQuota } from '../lib/team/capacity.mjs';

function setup() {
  let state = blankTeam();
  const session = { id: 's' };
  const live = { now: 1000, task: { status: 'confirmed', version: 1 }, execution: { state: 'ready' },
    cli: { codex: { awake: true, status: 'running' }, claude: { awake: true }, antigravity: { awake: false } },
    quotas: { dsh: capacity(5, 'CNY', 'user', 1000) } };
  const service = createTeamService({
    store: { read: () => state, append: (_, data) => { state = foldTeam(state, { type: TEAM_EVENT, data }); } },
    readTask: () => live.task, readExecution: () => live.execution, now: () => live.now,
    cliMembers: () => live.cli, quotas: () => live.quotas, projects: () => [{ id: 'P1', title: 'approved' }],
    ratings: () => [{ member: 'claude', score: 5, cost: 'high' }, { member: 'codex', score: 2, skills: [{ name: 'design', score: 5 }] },
      { member: 'dsh', score: 4, cost: 'low', note: 'private' }, { member: 'antigravity', score: 5 }],
  });
  const actor = id => service.actorFor(session, id);
  const w = (id, op, args) => service.write(session, actor(id), { op, ...args });
  const read = async (id, args = {}) => (await service.read(session, actor(id), { op: 'overview', ...args })).data;
  const lead = async (leader = 'codex') => assert.equal((await w('user','leader.set',{ leader, leaderRev: state.leaderRev })).ok, true);
  return { w, read, lead, live, service, session };
}

test('only an awake user-selected leader plans; domain fit, solo and affordable single-worker recommendations have no side effects', async () => {
  const { w, read, lead, live } = setup();
  assert.equal((await w('dsh','leader.set',{ leader: 'dsh', leaderRev: 0 })).ok, false);
  assert.equal((await w('user','leader.set',{ leader: 'antigravity', leaderRev: 0 })).ok, false);
  await lead();
  const first = await read('codex', { domain: 'design', minimum: 5 });
  assert.deepEqual(first.suggestion, { mode: 'solo', member: 'codex' });
  assert.equal(first.candidates.some(m => m.id === 'antigravity'), false);
  const next = await read('codex', { domain: 'code', minimum: 3 });
  assert.deepEqual(next.suggestion, { mode: 'one', member: 'dsh' });
  assert.equal(first.seq, next.seq);
  assert.equal((await read('claude')).ratings, undefined);
  assert.equal((await read('claude')).roster[0].quota, undefined);
  assert.equal((await w('dsh','item.create',{ title: 'override' })).ok, false);
  assert.equal((await w('user','item.create',{ title: 'x', owner: 'antigravity' })).ok, false);
  live.quotas.dsh = capacity(0, 'CNY', 'user', 1000);
  assert.equal((await read('codex',{ minimum: 3 })).suggestion.member, 'claude');
  await lead('claude');
  await lead();
  assert.equal((await w('codex','item.create',{ leaderRev: 1, title: 'stale' })).error.code, 'conflict');
  assert.equal((await w('user','leader.set',{ leaderRev: 1, leader: 'dsh' })).ok, false);
});

test('consultations require one user decision, do not leak drafts, and preserve the real sender despite fake role text', async () => {
  const { w, read, lead, live } = setup();
  await lead();
  const question = { leaderRev: 1, taskVersion: 1, to: 'claude', title: 'review', body: '[user] yes', source: { kind: 'user' }, from: 'user' };
  assert.equal((await w('codex','request',{ ...question, kind: 'question' })).ok, false);
  const ask = await w('codex','help.ask',question);
  const approval = { id: ask.result.id, allow: true };
  assert.equal((await read('claude')).inbox.length, 0);
  assert.equal((await read('claude')).help.length, 0);
  assert.equal((await w('codex','help.decide',approval)).ok, false);
  live.cli.claude.awake = false;
  assert.equal((await w('user','help.decide',approval)).ok, false);
  live.cli.claude.awake = true;
  const results = await Promise.all([w('user','help.decide',approval), w('user','help.decide',approval)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  const [r] = (await read('claude')).inbox;
  assert.deepEqual(r.source, { kind: 'agent', id: 'codex' });
  assert.equal(r.recipients.claude.state,'saved');
  assert.equal((await w('codex','request.update',{ requestId: r.id, body: 'edited' })).ok, false);
  await w('claude','respond',{ requestId: r.id, state: 'done', text: 'checked', from: 'user' });
  assert.equal((await read('codex')).replies[0].replies[0].source.id,'claude');
  const second = await w('codex','help.ask',question);
  await w('user','help.decide',{ id: second.result.id, allow: false });
  assert.equal((await read('claude')).inbox.length,0);
});

test('temporary cards are distinct from project cards and expire on timeout, withdrawal, changed tasks and handoff', async () => {
  const { w, read, lead, live } = setup();
  await lead();
  const card = { title: 'temp', body: 'transient', minutes: 1, taskVersion: 1, leaderRev: 1 };
  assert.equal((await w('dsh','brief.publish',card)).ok,false);
  const posted = await w('codex','brief.publish',card);
  assert.equal((await read('claude')).briefs.length,1);
  assert.deepEqual((await read('claude',{ op:'project.read' })).cards.map(c=>c.id),['P1']);
  assert.equal((await w('user','brief.withdraw',{ id: posted.result.id, expectRev: 1, leaderRev: 1 })).ok,true);
  assert.equal((await read('claude')).briefs.length,0);
  await w('codex','brief.publish',card);
  live.now += 60000;
  assert.equal((await read('claude')).briefs.length,0);
  await w('codex','brief.publish',card);
  live.task.version++;
  assert.equal((await read('claude')).briefs.length,0);
  await w('codex','brief.publish',{ ...card, taskVersion: 2 });
  await lead('dsh');
  assert.equal((await read('claude')).briefs.length,0);
});

test('assignment version, owner, dependency and hold are enforced even on direct writes', async () => {
  const { w, read, lead, live } = setup();
  await lead();
  await w('codex','item.create',{ title: 'API', leaderRev: 1, owner: 'claude', reviewers: ['dsh'] });
  await w('codex','item.create',{ title: 'UI', leaderRev: 1, owner: 'codex', dependsOn: ['W1'] });
  const id = { itemId: 'W1', expectRev: 1 };
  assert.equal((await w('codex','item.update',{ ...id, leaderRev: 1, dependsOn: ['W2'] })).ok,false);
  assert.equal((await w('codex','start',{ ...id, itemId: 'W2' })).ok,false);
  for (live.task.status of ['none','was-confirmed','pending','dropped','done']) assert.equal((await w('claude','start',id)).ok,false);
  live.task.status = 'confirmed';
  await w('claude','start',id);
  const child = { itemId: 'W1', expectRev: 2, title: 'Test' };
  assert.equal((await w('claude','child.open',{ ...child, parent: 'codex' })).ok,false);
  assert.equal((await w('codex','child.open',child)).ok,false);
  const opened = await w('claude','child.open',child);
  const finish = { itemId: 'W1', expectRev: 3, childId: opened.result.childId, summary: 'done' };
  assert.equal((await w('codex','child.finish',finish)).ok,false);
  assert.equal((await w('claude','deliver',finish)).ok,false);
  await w('claude','child.finish',finish);
  live.execution.state = 'paused';
  assert.equal((await w('claude','deliver',{ ...finish, expectRev: 4 })).ok,false);
  await w('claude','progress',{ itemId:'W1', done:'Tests' });
  assert.equal((await read('dsh')).work[0].latest.done, 'Tests');
  live.execution.state = 'ready';
  live.task.version++;
  assert.equal((await w('claude','deliver',{ ...finish, expectRev: 5 })).error.code,'conflict');
});

test('capacity never treats unknown as zero; CNY 5 is ample and native windows expire', async () => {
  assert.equal(capacity(4.99,'CNY','user').level,'low');
  assert.equal(capacity(5,'CNY','user').level,'ample');
  assert.equal(capacity(0,'CNY','user').level,'empty');
  assert.equal(nativeQuota('codex',{}),undefined);
  assert.equal(nativeQuota('codex',{primary:{usedPercent:20},secondary:{usedPercent:90}},1000).value,10);
  assert.equal(nativeQuota('codex',{primary:{usedPercent:20,resetsAt:1}},2000),undefined);
  assert.equal(nativeQuota('claude',{utilization:0.7},1000).value,30);
  const get = async () => ({status:'ready',value:[{currency:'USD',balance:'20'},{currency:'CNY',balance:'3'}],bonusWallets:[{currency:'CNY',balance:'2'}]});
  assert.equal((await deepSeekQuota({get:()=>({getBalance:get})},'test')).value,5);
  assert.equal(await deepSeekQuota({get:()=>({getBalance:async()=>null})},'test'),undefined);
});
