// Team progress core: records, revisions, receipts, pairing and views (no Git needed).
import test from 'node:test';
import assert from 'node:assert/strict';

import { TEAM_EVENT, blankTeam, changesSince, foldTeam, teamView } from '../lib/team/team-state.mjs';
import { planOp, redactPaths } from '../lib/team/team-ops.mjs';
import { createTeamService } from '../lib/team/team-service.mjs';

function memoryStore() {
  const logs = new Map();
  return {
    logs,
    read: session => logs.get(session.id)?.state ?? blankTeam(),
    async append(session, data) {
      const entry = logs.get(session.id) ?? { state: blankTeam(), records: [] };
      entry.records.push(data);
      entry.state = foldTeam(entry.state, { type: TEAM_EVENT, data });
      logs.set(session.id, entry);
    },
  };
}

function setup({ git } = {}) {
  const store = memoryStore();
  let clock = 1_000;
  const changes = [];
  const service = createTeamService({ store, git, now: () => (clock += 10), onChange: s => changes.push(s.id) });
  const session = { id: 's1' };
  const as = id => service.actorFor(session, id);
  const w = (id, input) => service.write(session, as(id), input);
  return { store, service, session, as, w, changes };
}

async function pairedTeam(t) {
  const h = setup(t);
  const a = await h.service.pair(h.session, { id: 'x-alpha', label: '甲 (独立 Claude Code)' });
  const b = await h.service.pair(h.session, { id: 'x-beta', label: '乙' });
  assert.ok(a.ok && b.ok);
  return { ...h, tokens: { a: a.token, b: b.token } };
}

test('a member reports progress without a claim, a commit or Git; activity, claim and progress stay separate (P01)', async () => {
  const h = await pairedTeam();
  const created = await h.w('user', { op: 'item.create', title: '修复窄屏恢复按钮', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  assert.equal(created.ok, true);
  const research = await h.w('x-beta', { op: 'item.create', title: '调研 375px 布局', opId: 'c2' });
  assert.equal(research.ok, true, 'a member opens an item it owns without plan scope');
  const p = await h.w('x-beta', { op: 'progress', itemId: research.result.itemId, done: '读完布局代码', next: '写复现步骤', opId: 'p1' });
  assert.equal(p.ok, true);
  const view = h.service.view(h.session);
  const fix = view.items.find(i => i.id === 'W1');
  assert.equal(fix.phase, 'unclaimed');
  assert.equal(fix.claim, null);
  assert.equal(view.items.find(i => i.id === 'W2').latest.done, '读完布局代码');
  assert.equal(view.members.find(m => m.id === 'x-beta').lastOpAt > 0, true);
  assert.equal(view.members.find(m => m.id === 'x-alpha').lastOpAt, 0, 'no record → no claimed activity');
});

test('retries apply once, stale revisions are refused with the latest state, nothing rolls back (P03)', async () => {
  const h = await pairedTeam();
  await h.w('user', { op: 'item.create', title: 'API', owner: 'x-alpha', opId: 'c1' });
  const first = await h.w('x-alpha', { op: 'claim', itemId: 'W1', expectRev: 1, opId: 'k1' });
  const retry = await h.w('x-alpha', { op: 'claim', itemId: 'W1', expectRev: 1, opId: 'k1' });
  assert.equal(first.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.result.rev, first.result.rev);
  // Two writers on the same revision, at once.
  const [x, y] = await Promise.all([
    h.w('x-alpha', { op: 'block', itemId: 'W1', expectRev: 2, on: 'x-beta', what: '等接口', opId: 'b1' }),
    h.w('x-alpha', { op: 'start', itemId: 'W1', expectRev: 2, opId: 's1' }),
  ]);
  assert.equal([x, y].filter(r => r.ok).length, 1);
  const loser = [x, y].find(r => !r.ok);
  assert.equal(loser.error.code, 'conflict');
  assert.equal(loser.error.latest.rev, 3);
  const again = await h.w('x-alpha', { op: 'start', itemId: 'W1', expectRev: 3, opId: 's2' });
  assert.equal(again.ok, true);
  const records = h.store.logs.get('s1').records;
  assert.equal(new Set(records.map(r => r.seq)).size, records.length, 'sequence numbers are unique');
  assert.deepEqual(records.map(r => r.seq), records.map((_, i) => i + 1));
});

test('receipts: pure reads, then explicitly received by the recipient for this version (P06)', async () => {
  const h = await pairedTeam();
  const r = await h.w('x-beta', { op: 'request', kind: 'interface_change', to: ['x-alpha'], title: 'resume(rev)', diff: '1. resume(sessionId, rev)\n2. 409 on stale rev', version: 1, opId: 'r1' });
  assert.equal(r.ok, true);
  assert.equal(r.result.receipts['x-alpha'].state, 'saved');
  await h.service.read(h.session, h.as('user'), { op: 'list' });
  assert.equal(h.service.stateOf(h.session).requests.R1.recipients['x-alpha'].state, 'saved', 'browser view is not a receipt');
  await h.service.read(h.session, h.as('x-alpha'), { op: 'list' });
  assert.equal(h.service.stateOf(h.session).requests.R1.recipients['x-alpha'].state, 'saved');
  assert.equal((await h.w('x-alpha', { op: 'receipt', requestId: 'R1', version: 0 })).error.code, 'conflict');
  await h.w('x-alpha', { op: 'receipt', requestId: 'R1', version: 1 });
  assert.equal(h.service.stateOf(h.session).requests.R1.recipients['x-alpha'].state, 'received');
  // A new version needs a new signature.
  assert.equal((await h.w('x-alpha', { op: 'respond', requestId: 'R1', state: 'acknowledged' })).error.code,'conflict');
  await h.w('x-alpha', { op: 'respond', requestId: 'R1', version: 1, state: 'acknowledged', opId: 'a1' });
  const v2 = await h.w('x-beta', { op: 'request.update', requestId: 'R1', diff: '1. resume(sessionId, rev, via)', version: 2, opId: 'u1' });
  assert.equal(v2.ok, true);
  assert.equal(h.service.stateOf(h.session).requests.R1.recipients['x-alpha'].state, 'saved');
  const old = await h.w('x-alpha', { op: 'respond', requestId: 'R1', state: 'acknowledged', version: 1, opId: 'a2' });
  assert.equal(old.error.code, 'conflict');
});

test('only recipients answer; only owners claim; revoked and forged members are refused (P05)', async () => {
  const h = await pairedTeam();
  await h.w('user', { op: 'item.create', title: 'X', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  assert.equal((await h.w('x-beta', { op: 'claim', itemId: 'W1', expectRev: 1 })).error.code, 'forbidden');
  await h.w('x-alpha', { op: 'request', kind: 'question', to: ['x-beta'], title: 'Q', opId: 'q' });
  assert.equal((await h.w('x-alpha', { op: 'respond', requestId: 'R1', state: 'done' })).error.code, 'forbidden');
  assert.equal(h.service.actorFor(h.session, 'x-nobody'), undefined);
  assert.equal((await h.service.write(h.session, undefined, { op: 'progress' })).error.code, 'forbidden');
  assert.equal((await h.w('x-alpha', { op: 'member.revoke', id: 'x-beta' })).error.code, 'forbidden');
  // Credentials: the hash matches only its own team; revoke ends it; re-pairing issues a new one.
  assert.equal(h.service.authenticate(h.session, h.tokens.a)?.member, 'x-alpha');
  assert.equal(h.service.authenticate({ id: 's2' }, h.tokens.a), undefined);
  assert.equal(h.service.authenticate(h.session, h.tokens.a.slice(0, -1) + (h.tokens.a.endsWith('0') ? '1' : '0')), undefined);
  await h.w('user', { op: 'member.revoke', id: 'x-alpha', opId: 'rv' });
  assert.equal(h.service.authenticate(h.session, h.tokens.a), undefined);
  assert.equal(h.service.actorFor(h.session, 'x-alpha'), undefined);
  const again = await h.service.pair(h.session, { id: 'x-alpha', label: '甲' });
  assert.equal(h.service.authenticate(h.session, h.tokens.a), undefined, 'old token stays dead');
  assert.equal(h.service.authenticate(h.session, again.token)?.member, 'x-alpha');
  // The view never carries credential material.
  assert.doesNotMatch(JSON.stringify(h.service.view(h.session, 'x-beta')), /dgt\.|"hash"/u);
});

test('a stale v1 pass cannot accept v2; verdicts bind to the frozen delivery', async () => {
  const h = await pairedTeam();
  await h.w('user', { op: 'item.create', title: 'X', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  const d1 = await h.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: 1, summary: 'v1', opId: 'd1' });
  const fail1 = await h.w('x-beta', { op: 'review', itemId: 'W1', expectRev: d1.result.rev, deliveryId: d1.result.deliveryId, verdict: 'fail', text: '375px 仍被裁切', opId: 'v1' });
  assert.equal(fail1.result.status, 'changes_requested');
  const d2 = await h.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: fail1.result.rev, summary: 'v2', opId: 'd2' });
  const late = await h.w('x-beta', { op: 'review', itemId: 'W1', expectRev: d2.result.rev, deliveryId: d1.result.deliveryId, verdict: 'pass', opId: 'v-late' });
  assert.equal(late.error.code, 'stale_delivery');
  assert.equal(h.service.view(h.session).items[0].phase, 'delivered');
  const pass = await h.w('x-beta', { op: 'review', itemId: 'W1', expectRev: d2.result.rev, deliveryId: d2.result.deliveryId, verdict: 'pass', opId: 'v2' });
  assert.equal(pass.result.status, 'accepted');
  const item = h.service.view(h.session).items[0];
  assert.equal(item.phase, 'accepted');
  assert.deepEqual(item.deliveries.map(d => d.status), ['superseded', 'accepted']);
});

test('changes since a cursor; an expired cursor gets a reset with a full snapshot (P04)', async () => {
  const h = await pairedTeam();
  await h.w('user', { op: 'item.create', title: 'A', owner: 'x-alpha', opId: 'c1' });
  const cursor = h.service.stateOf(h.session).seq;
  await h.w('x-alpha', { op: 'progress', itemId: 'W1', done: 'repro', opId: 'p1' });
  const delta = await h.service.read(h.session, h.as('x-beta'), { op: 'changes', since: cursor });
  assert.equal(delta.data.reset, false);
  assert.deepEqual(delta.data.events.map(e => e.op), ['progress']);
  assert.equal(delta.data.items[0].id, 'W1');
  const reset = await h.service.read(h.session, h.as('x-beta'), { op: 'changes', since: 99_999 });
  assert.equal(reset.data.reset, true);
  assert.ok(reset.data.snapshot.items.length);
  // A long poll returns as soon as someone writes.
  const now = h.service.stateOf(h.session).seq;
  const waiting = h.service.read(h.session, h.as('x-beta'), { op: 'changes', since: now, waitMs: 5000 });
  await h.w('x-alpha', { op: 'progress', itemId: 'W1', next: 'fix', opId: 'p2' });
  const woke = await waiting;
  assert.equal(woke.data.events.at(-1).op, 'progress');
  // Repeating the same progress writes nothing (no repeated context).
  const same = await h.w('x-alpha', { op: 'progress', itemId: 'W1', next: 'fix', opId: 'p3' });
  assert.equal(same.noop, true);
});

test('shared text and member views drop local absolute paths', () => {
  assert.equal(redactPaths('see E:\\work\\proj\\a.log and /home/u/x/b.txt'), 'see …/a.log and …/b.txt');
  let state = blankTeam();
  const step = (actor, input) => {
    const planned = planOp(state, actor, input, { now: 1, teamId: 'tm-1' });
    assert.ok(planned.record, JSON.stringify(planned.error));
    state = foldTeam(state, { type: TEAM_EVENT, data: planned.record });
  };
  step({ id: 'user', kind: 'user', scopes: [] }, { op: 'item.create', title: 'T', owner: 'dsh' });
  step({ id: 'dsh', kind: 'dsh', scopes: ['report'] }, { op: 'progress', itemId: 'W1', evidence: ['D:\\work\\proj\\out.log'] });
  assert.deepEqual(state.items.W1.progress[0].evidence, ['…/out.log']);
  assert.equal(changesSince(state, 0).events.length, 2);
  assert.equal(teamView(state).counts.items, 1);
});


test('DSH context digest: no clocks, unchanged by reports that do not concern dsh, bounded in size (P07)', async () => {
  const { digestFor } = await import('../lib/team/team-context.mjs');
  const h = await pairedTeam();
  await h.w('user', { op: 'item.create', title: 'DSH 的事', owner: 'dsh', opId: 'c1' });
  await h.w('user', { op: 'item.create', title: '甲的事', owner: 'x-alpha', opId: 'c2' });
  const first = digestFor(h.service.stateOf(h.session), 'dsh');
  assert.doesNotMatch(first, /\d{4}-\d\d-\d\d|ago|前/u, 'no timestamps');
  // Ten reports by 甲 on its own item: DSH's digest does not change, so nothing is re-injected.
  for (let i = 0; i < 10; i++) await h.w('x-alpha', { op: 'progress', itemId: 'W2', done: `step ${i}`, opId: `p${i}` });
  assert.equal(digestFor(h.service.stateOf(h.session), 'dsh'), first);
  // A report on DSH's own item changes one line, once.
  await h.w('user', { op: 'progress', itemId: 'W1', next: '等 DSH 复核', opId: 'u1' });
  const second = digestFor(h.service.stateOf(h.session), 'dsh');
  assert.notEqual(second, first);
  await h.w('user', { op: 'progress', itemId: 'W1', next: '等 DSH 复核', opId: 'u2' });
  assert.equal(digestFor(h.service.stateOf(h.session), 'dsh'), second, 'the same report again adds nothing');
  // Many items: the digest stays bounded.
  for (let i = 0; i < 30; i++) await h.w('user', { op: 'item.create', title: `任务 ${i} ${'长'.repeat(150)}`, owner: 'dsh', opId: `m${i}` });
  const big = digestFor(h.service.stateOf(h.session), 'dsh');
  assert.ok(big.split('\n').length <= 2 + 8 + 6, `${big.split('\n').length} lines`);
  assert.ok(big.length < 3000, `${big.length} chars`);
});
