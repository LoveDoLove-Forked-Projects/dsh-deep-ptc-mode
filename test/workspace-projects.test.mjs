import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectStore } from '../lib/project/project-store.mjs';
import { blankDoc, serializeDoc, writeCard } from '../lib/project/project-cards.mjs';
import { cardsPath, blankProject, PROJECT_EVENT, foldProject } from '../lib/project/project-state.mjs';
import { cardsContextText, command } from '../lib/project/project-context.mjs';
import { ownerOf } from '../lib/project/workspace-owner.mjs';
import { lockDocument } from '../lib/project/workspace-lock.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dpt-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, 'one'),
    b = join(root, 'two');
  mkdirSync(a);
  mkdirSync(b);
  const sidecar = join(root, 'books.json');
  const rows = [{ id: 'first', title: 'First workspace', defaultEnvironmentId: 'env1', sessionIds: ['s1', 's2'] }];
  const dirs = { env1: [a], env2: [a] };
  const registry = {
    list: () => rows,
    get: id => rows.find(r => r.id === id),
    resolveBySession: id => rows.find(row => row.sessionIds.includes(id)),
    environments: {
      get(id) {
        return { resources: dirs[id].map(path => ({ kind: 'dir', path })) };
      },
      mainDirectory(id) {
        return dirs[id][0];
      },
    },
  };
  const ctx = { get: name => (name === 'workspaceRegistry' ? registry : undefined) };
  const session = id => ({ id, header: { cwd: a, agentPreset: 'deep-ptc' } });
  const store = createProjectStore({ sidecar });
  const key = (id = 's1') => cardsPath(ctx, store, session(id));
  const source = (text, title = 'Rule') => serializeDoc(writeCard(blankDoc(), { title, items: [text] }).doc);
  const file = (dir = a) => join(dir, 'PROJECT-CARDS.md');
  const api = { ctx, store, enabled: () => true, publish: () => {} };
  const run = (input, id = 's1') => command(api, session(id), JSON.stringify(input));
  return { root, a, b, rows, dirs, ctx, session, store, key, source, file, sidecar, run };
}

test('workspace identity survives main directory replacement, restart, rename and a child in a worktree', async t => {
  const { a, b, rows, dirs, ctx, session, store, key, file, sidecar } = fixture(t);
  const path = key();
  await store.saveCard(path, writeCard(blankDoc(), { title: 'Rules', items: ['unique rule'] }).doc, null);
  dirs.env1 = [b];
  rows[0].title = 'New name';
  const reloaded = createProjectStore({ sidecar });
  assert.equal(cardsPath(ctx, reloaded, session('s2')), path);
  assert.equal(reloaded.info(path).workspaceTitle, 'New name');
  const child = {
    id: 'worker',
    header: { agentPreset: 'deep-ptc', origin: 'subagent', cwd: '/other/tree', parentSession: 's1' },
  };
  assert.equal(cardsPath(ctx, reloaded, child), path);
  assert.match(cardsContextText(ctx, reloaded, { agent: { session: child } }), /unique rule/);
  assert.equal(
    cardsPath(ctx, reloaded, { ...child, header: { ...child.header, origin: undefined, delegationDepth: 0 } }),
    undefined
  );
  assert.ok(!existsSync(file(a)) && !existsSync(file(b)));
});

test('two workspaces with a shared directory have separate rules, deferred setup and scoped proposal decisions', async t => {
  const { rows, store, key, run } = fixture(t);
  rows.push({ id: 'second', title: 'Second', defaultEnvironmentId: 'env2', sessionIds: ['other'] });
  const first = key(),
    other = key('other');
  assert.notEqual(first, other);
  store.setSetup(first, 'deferred', 's1');
  assert.equal(store.setup(key('s2')).status, 'deferred');
  assert.equal(store.setup(other), null);
  const data = { session: 's1', title: 'New', items: ['for first'] };
  const p = store.propose(first, data);
  const q = store.propose(other, { ...data, session: 'other' });
  assert.notEqual(p.id, q.id);
  rows[0].sessionIds.shift();
  rows[1].sessionIds.push('s1');
  assert.equal((await run({ op: 'approve', proposal: p.id })).kind, 'error');
  assert.equal(
    (await run({ op: 'submit', path: first, baseVersion: null, title: 'wrong', items: ['no'] })).kind,
    'error'
  );
  assert.equal(store.proposals(other).length, 1);
  assert.equal(store.read(other), undefined);
  assert.equal(store.proposals(first).length, 1);
});

test('a legacy document, pending proposal, history and deferral migrate exactly once; same directory after deletion needs review', t => {
  const { rows, store, key, file, source, sidecar } = fixture(t);
  const old = source('original');
  writeFileSync(file(), old);
  writeFileSync(
    sidecar,
    JSON.stringify({
      [file()]: {
        history: { rule: [{ rev: 1 }] },
        seq: 4,
        proposals: [{ id: 'P4', session: 's1', title: 'Draft', items: [] }],
        setup: { status: 'deferred' },
      },
    })
  );
  const path = key();
  assert.equal(store.read(path).source, old);
  assert.equal(store.history(path, 'rule').length, 1);
  assert.equal(store.setup(path).status, 'deferred');
  assert.equal(store.proposals(path)[0].originalId, 'P4');
  assert.notEqual(store.proposals(path)[0].id, 'P4');
  assert.equal(readFileSync(file(), 'utf8'), old);
  writeFileSync(file(), source('new contents'));
  assert.equal(store.read(key()).source, old);
  rows[0].id = 'recreated';
  const target = key();
  assert.equal(store.info(target).migration.candidates.length, 1);
  assert.equal(store.read(target), undefined);
});

test('metadata without a file still carries a user deferral', t => {
  const { store, key, file, sidecar } = fixture(t);
  writeFileSync(
    sidecar,
    JSON.stringify({ [file()]: { history: {}, proposals: [], setup: { status: 'deferred', owner: 's2' } } })
  );
  assert.equal(store.setup(key()).status, 'deferred');
  assert.equal(store.read(key()), undefined);
});

test('unbound users may export exactly the current local legacy file, without injecting it or accepting a caller path', async t => {
  const { file, source, run, key, b, ctx, session, store } = fixture(t);
  const original = source('only on request');
  writeFileSync(file(), original);
  writeFileSync(file(b), source('not shared'));
  const result = await run({ op: 'legacy-export', path: file(b) }, 'unbound');
  assert.equal(JSON.parse(result.text).source, original);
  assert.equal(key('unbound'), undefined);
  assert.equal(cardsContextText(ctx, store, { agent: { session: session('unbound') } }), '');
});

test('workspace transactions exclude simultaneous writers and never remove a live lock', t => {
  const { root } = fixture(t);
  const path = join(root, 'book.json');
  const done = lockDocument(path);
  assert.throws(() => lockDocument(path), { code: 'EEXIST' });
  done();
  const again = lockDocument(path);
  again();
  assert.equal(existsSync(path + '.lock'), false);
});

test('malformed and ambiguous legacy documents never enter the prompt before review', async t => {
  const { store, key, run, file, ctx, session } = fixture(t);
  writeFileSync(file(), '# not a project document\nPRIVATE TEST');
  const path = key(),
    info = store.info(path);
  assert.ok(info.migration.candidates[0].issue);
  assert.doesNotMatch(cardsContextText(ctx, store, { agent: { session: session('s1') } }), /PRIVATE/u);
  assert.equal((await run({ op: 'migrate', path, tokens: [], generation: info.migration.generation })).kind, 'success');
  assert.equal(store.info(path).migration, undefined);
  assert.equal(store.read(path), undefined);
  assert.match(readFileSync(file(), 'utf8'), /PRIVATE/);
});

test('ambiguous migration requires a choice, rejects stale previews and can merge without changing originals', async t => {
  const { store, key, file, source, dirs, a, b, run, ctx, session } = fixture(t);
  dirs.env1.push(b);
  writeFileSync(file(a), source('one'));
  writeFileSync(file(b), source('two'));
  const path = key();
  assert.equal(store.read(path), undefined);
  assert.match(cardsContextText(ctx, store, { agent: { session: session('s1') } }), /legacy import/u);
  const select = () => {
    const { generation, candidates } = store.info(path).migration;
    return { op: 'migrate', path, generation, tokens: candidates.map(row => row.token) };
  };
  const stale = select();
  writeFileSync(file(b), source('new'));
  assert.equal((await run(stale)).kind, 'error');
  const current = select();
  assert.equal((await run(current)).kind, 'success');
  assert.deepEqual(
    store.read(path).doc.cards.flatMap(c => c.items.map(i => i.text)),
    ['one', 'new']
  );
  assert.equal((await run(current)).kind, 'error');
  assert.match(readFileSync(file(a), 'utf8'), /one/);
  assert.match(readFileSync(file(b), 'utf8'), /new/);
});

test('an unbound session cannot guess its workspace; user attachment is explicit and cannot rebind', async t => {
  const { key, rows, run } = fixture(t);
  rows[0].attachSession = async id => rows[0].sessionIds.push(id);
  assert.equal(key('blank'), undefined);
  assert.equal((await run({ op: 'submit', path: 'workspace:first', title: 'No' }, 'blank')).kind, 'error');
  assert.equal((await run({ op: 'bind-workspace', workspaceId: 'first' }, 'blank')).kind, 'success');
  assert.equal(key('blank'), key());
  assert.equal((await run({ op: 'bind-workspace', workspaceId: 'first' }, 'blank')).kind, 'error');
});

test('Markdown preview, merge, export, restore, conflict and invalid input checks all use the same workspace', async t => {
  const { key, store, run, source } = fixture(t);
  const path = key();
  const first = source('A'),
    second = source('B', 'Rule B');
  const preview = async source => JSON.parse((await run({ op: 'import-preview', path, source })).text);
  assert.equal((await run({ op: 'import-preview', path, source: 'invalid' })).kind, 'error');
  const start = await preview(first);
  assert.equal(store.read(path), undefined);
  assert.equal(
    (await run({ op: 'import', path, baseVersion: null, token: start.token, mode: 'merge', source: first })).kind,
    'success'
  );
  const p = await preview(second);
  const version = store.read(path).version;
  const apply = { op: 'import', path, baseVersion: version, token: p.token, mode: 'merge', source: second };
  assert.equal((await run({ ...apply, source: first })).kind, 'error');
  assert.equal((await run(apply)).kind, 'success');
  assert.equal((await run(apply)).kind, 'error');
  assert.equal(store.read(path).doc.cards.length, 2);
  assert.equal((await run({ op: 'restore-import', path, baseVersion: store.read(path).version })).kind, 'success');
  assert.equal(JSON.parse((await run({ op: 'export', path })).text).source, first);
  assert.notEqual(store.read(path).version, version);
});

test('two approvals can only settle one proposal once, even across stores', async t => {
  const { key, store, sidecar, run } = fixture(t);
  const path = key();
  const p = store.propose(path, { session: 's1', title: 'S', items: ['approved once'] });
  const results = await Promise.all([
    run({ op: 'approve', proposal: p.id }),
    run({ op: 'approve', proposal: p.id }, 's2'),
  ]);
  assert.deepEqual(results.map(r => r.kind).sort(), ['error', 'success']);
  const other = createProjectStore({ sidecar });
  assert.equal(other.read(path).doc.cards.length, 1);
  assert.equal(other.receipts(path, 's1').length, 1);
  assert.equal(other.proposals(path).length, 0);
});

test('replaying a previous scope never restores linked cards and switching identity clears old receipts', t => {
  const { ctx, session } = fixture(t);
  const prior = foldProject(blankProject(), {
    type: PROJECT_EVENT,
    data: { ...blankProject(), path: 'workspace:old', access: { include: ['/other'] }, family: {}, settled: [] },
  });
  assert.equal(prior.access, undefined);
  assert.equal(prior.family, undefined);
  const changed = foldProject(
    { ...prior, settled: [{ id: 'P1' }], revising: { id: 'P2' } },
    { type: PROJECT_EVENT, data: { ...blankProject(), path: 'workspace:new' } }
  );
  assert.deepEqual(changed.settled, []);
  assert.equal(changed.revising, undefined);
  assert.equal(ownerOf(ctx, session('unknown')), undefined);
});
