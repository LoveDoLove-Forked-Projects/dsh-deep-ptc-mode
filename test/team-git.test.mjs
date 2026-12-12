// Team deliveries on real temporary Git repositories (git must be on PATH): frozen commits,
// uncommitted changes, foreign repositories, missing objects, trial merges and merge state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { TEAM_EVENT, blankTeam, foldTeam } from '../lib/team/team-state.mjs';
import { createTeamService } from '../lib/team/team-service.mjs';
import { createTeamGit } from '../lib/team/team-git.mjs';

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

// ---------------------------------------------------------------------------------------------------
// Git: real temporary repositories
// ---------------------------------------------------------------------------------------------------

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).trim();
}

function sampleRepo(t) {
  const root = mkdtempSync(join(tmpdir(), '团队-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const main = join(root, '主仓库');
  mkdirSync(main);
  sh(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'ui.js'), Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n');
  writeFileSync(join(main, 'old-name.txt'), 'rename me\n');
  writeFileSync(join(main, 'gone.txt'), 'delete me\n');
  sh(main, 'add', '.');
  sh(main, 'commit', '-q', '-m', 'base');
  return { root, main, base: sh(main, 'rev-parse', 'HEAD') };
}

function snapshotDir(dir) {
  const out = {};
  const walk = d => { for (const name of readdirSync(d)) { const p = join(d, name); const s = statSync(p); if (s.isDirectory()) walk(p); else out[p] = s.mtimeMs + ':' + s.size; } };
  walk(dir);
  return out;
}

test('Git delivery freezes the commit; branch moves, uncommitted files and other repositories are reported, not followed (G01, G04)', async t => {
  const { root, main, base } = sampleRepo(t);
  const wt = join(root, 'wt-甲');
  sh(main, 'worktree', 'add', '-q', '-b', 'fix/narrow', wt, base);
  const h = await pairedTeam({ git: createTeamGit() });
  assert.equal((await h.w('user', { op: 'repo.add', path: main, opId: 'repo' })).ok, true);
  await h.w('user', { op: 'item.create', title: 'narrow', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  assert.equal((await h.w('x-alpha', { op: 'lease.set', path: wt, opId: 'l1' })).ok, true);
  writeFileSync(join(wt, 'ui.js'), 'fixed\n' + Array.from({ length: 29 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  sh(wt, 'commit', '-qam', 'fix narrow button');
  const commit1 = sh(wt, 'rev-parse', 'HEAD');
  writeFileSync(join(wt, 'scratch.txt'), 'not committed');
  const mainBefore = snapshotDir(join(main, '.git'));
  const d1 = await h.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: 1, summary: 'fix', tests: [{ name: 'node --test', result: 'pass', env: 'node 24' }], opId: 'd1' });
  assert.equal(d1.ok, true, JSON.stringify(d1.error));
  const frozen = h.service.view(h.session, 'x-beta').items[0].deliveries[0];
  assert.equal(frozen.git.commit, commit1);
  assert.equal(frozen.git.base, base);
  assert.equal(frozen.git.branch, 'fix/narrow');
  assert.deepEqual(frozen.git.files, [{ status: 'M', path: 'ui.js' }]);
  assert.equal(frozen.git.dirtyCount, 1);
  assert.match(frozen.git.notes.join(' '), /NOT part of this delivery/u);
  assert.equal(frozen.tests[0].commit, commit1, 'test evidence binds to the delivered commit');
  // Inspection never touched the main repository's Git directory (index, refs, objects).
  const mainAfter = snapshotDir(join(main, '.git'));
  for (const [file, stamp] of Object.entries(mainBefore)) {
    if (file.includes(`${join('.git', 'worktrees')}`)) continue; // git worktree add bookkeeping from the test itself
    assert.equal(mainAfter[file], stamp, `changed: ${file}`);
  }
  // The branch moves on; the delivery does not.
  writeFileSync(join(wt, 'more.txt'), 'later');
  sh(wt, 'add', 'more.txt');
  sh(wt, 'commit', '-qm', 'later work');
  assert.equal(h.service.view(h.session).items[0].deliveries[0].git.commit, commit1);
  // A directory in another repository is refused.
  const other = join(root, 'other');
  mkdirSync(other);
  sh(other, 'init', '-q');
  const wrong = await h.w('x-alpha', { op: 'lease.set', path: other, opId: 'l2' });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error.message, /not authorized/u);
  // A commit this host does not have: recorded as missing, never fetched.
  await h.w('user', { op: 'item.create', title: 'remote', owner: 'x-beta', opId: 'c2' });
  const remote = await h.w('x-beta', { op: 'deliver', itemId: 'W2', expectRev: 1, summary: 'from my laptop', git: { commit: 'a'.repeat(40) }, opId: 'd2' });
  assert.equal(remote.ok, true);
  assert.equal(h.service.stateOf(h.session).items.W2.deliveries[0].git.objects, 'missing');
  // The non-owner view hides local paths.
  assert.doesNotMatch(JSON.stringify(h.service.view(h.session, 'x-beta')), new RegExp(root.replaceAll('\\', '\\\\\\\\').slice(0, 20)));
});

test('trial merge separates overlap from conflict, covers rename, delete and binary, and leaves the repository untouched (G03)', async t => {
  const { root, main, base } = sampleRepo(t);
  const h = await pairedTeam({ git: createTeamGit() });
  await h.w('user', { op: 'repo.add', path: main, opId: 'repo' });
  const edit = (branch, from, fn) => {
    sh(main, 'checkout', '-q', '-b', branch, from);
    fn();
    sh(main, 'add', '-A');
    sh(main, 'commit', '-qm', branch);
    const sha = sh(main, 'rev-parse', 'HEAD');
    sh(main, 'checkout', '-q', 'main');
    return sha;
  };
  const lines = () => Array.from({ length: 30 }, (_, i) => `line ${i}`);
  // target: change line 1
  edit('target', base, () => { const l = lines(); l[1] = 'target edit'; writeFileSync(join(main, 'ui.js'), l.join('\n') + '\n'); });
  const cases = {
    far: () => { const l = lines(); l[25] = 'far edit'; writeFileSync(join(main, 'ui.js'), l.join('\n') + '\n'); },
    same: () => { const l = lines(); l[1] = 'same-line edit'; writeFileSync(join(main, 'ui.js'), l.join('\n') + '\n'); },
    misc: () => {
      sh(main, 'mv', 'old-name.txt', 'new-name.txt');
      sh(main, 'rm', '-q', 'gone.txt');
      writeFileSync(join(main, 'icon.bin'), Buffer.from([0, 1, 2, 0, 255, 0, 7]));
    },
  };
  let n = 0;
  const results = {};
  for (const [name, fn] of Object.entries(cases)) {
    n += 1;
    const sha = edit(`case/${name}`, base, fn);
    await h.w('user', { op: 'item.create', title: name, owner: 'x-alpha', reviewers: ['x-beta'], opId: `c-${name}` });
    const id = `W${n}`;
    const d = await h.w('x-alpha', { op: 'deliver', itemId: id, expectRev: 1, summary: name, git: { commit: sha, base }, opId: `d-${name}` });
    assert.equal(d.ok, true, JSON.stringify(d.error));
    const before = sh(main, 'status', '--porcelain') + sh(main, 'rev-parse', 'HEAD') + sh(main, 'count-objects', '-v');
    const trial = await h.w('x-beta', { op: 'trial.record', itemId: id, target: 'target', opId: `t-${name}` });
    assert.equal(trial.ok, true, JSON.stringify(trial.error));
    results[name] = trial.result.trial;
    assert.equal(sh(main, 'status', '--porcelain') + sh(main, 'rev-parse', 'HEAD') + sh(main, 'count-objects', '-v'), before, 'trial merge wrote into the repository');
  }
  assert.equal(results.far.outcome, 'clean');
  assert.deepEqual(results.far.overlap, ['ui.js'], 'same file, different hunks: a risk, not a conflict');
  assert.equal(results.same.outcome, 'conflicts');
  assert.deepEqual(results.same.conflicts, ['ui.js']);
  assert.equal(results.misc.outcome, 'clean');
  assert.deepEqual(results.misc.renames, ['old-name.txt → new-name.txt']);
  assert.deepEqual(results.misc.deletes, ['gone.txt']);
  assert.deepEqual(results.misc.binary, ['icon.bin']);
  // An unknown target is an error, never "clean".
  const bad = await h.w('x-beta', { op: 'trial.record', itemId: 'W1', target: 'no-such-branch', opId: 't-bad' });
  assert.equal(bad.result.trial.outcome, 'error');
});

test('merge state: ancestry proves it, cherry-picks only look equivalent, review and merge stay independent (G06)', async t => {
  const { main, base } = sampleRepo(t);
  const h = await pairedTeam({ git: createTeamGit() });
  await h.w('user', { op: 'repo.add', path: main, opId: 'repo' });
  sh(main, 'checkout', '-q', '-b', 'feature', base);
  writeFileSync(join(main, 'feature.txt'), 'f');
  sh(main, 'add', '.');
  sh(main, 'commit', '-qm', 'feature');
  const feature = sh(main, 'rev-parse', 'HEAD');
  sh(main, 'checkout', '-q', 'main');
  await h.w('user', { op: 'item.create', title: 'f', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  await h.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: 1, summary: 'f', git: { commit: feature, base }, opId: 'd1' });
  const before = await h.w('x-beta', { op: 'merge.record', itemId: 'W1', target: 'main', opId: 'm0' });
  assert.equal(before.result.merge.state, 'not_merged');
  sh(main, 'cherry-pick', '-x', feature); // -x: a distinct commit even within the same second
  const picked = await h.w('x-beta', { op: 'merge.record', itemId: 'W1', target: 'main', opId: 'm1' });
  assert.equal(picked.result.merge.state, 'equivalent');
  sh(main, 'reset', '-q', '--hard', base);
  sh(main, 'merge', '-q', '--no-ff', '-m', 'merge feature', feature);
  const merged = await h.w('x-beta', { op: 'merge.record', itemId: 'W1', target: 'main', opId: 'm2' });
  assert.equal(merged.result.merge.state, 'merged');
  // Merged but not accepted: two independent facts.
  const item = h.service.view(h.session).items[0];
  assert.equal(item.merge.state, 'merged');
  assert.equal(item.phase, 'delivered');
});

test('without Git, outside a repository or with a removed worktree, progress continues and code facts fail visibly (G05, G02)', async t => {
  const { root, main } = sampleRepo(t);
  // Git missing from the machine.
  const noGit = await pairedTeam({ git: createTeamGit({ gitPath: join(root, 'no-such-git') }) });
  const repo = await noGit.w('user', { op: 'repo.add', path: main, opId: 'r' });
  assert.equal(repo.ok, false);
  await noGit.w('user', { op: 'item.create', title: '调研', owner: 'x-alpha', opId: 'c' });
  assert.equal((await noGit.w('x-alpha', { op: 'progress', itemId: 'W1', done: '读完设计稿', next: '写结论' })).ok, true);
  const docs = await noGit.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: noGit.service.stateOf(noGit.session).items.W1.rev, summary: '结论文档', git: false });
  assert.equal(docs.ok, true, JSON.stringify(docs));

  // A plain folder is not a repository: refused, nothing else is searched.
  const h = await pairedTeam({ git: createTeamGit() });
  const plain = join(root, 'plain');
  mkdirSync(plain);
  assert.equal((await h.w('user', { op: 'repo.add', path: plain, opId: 'p' })).ok, false);

  // A bound worktree removed after binding: delivery inspection fails with a reason; no fallback.
  assert.equal((await h.w('user', { op: 'repo.add', path: main, opId: 'r' })).ok, true);
  const wt = join(root, 'wt-移除');
  sh(main, 'worktree', 'add', '-q', '-b', 'alpha/x', wt);
  assert.equal((await h.w('x-alpha', { op: 'lease.set', path: wt, opId: 'l' })).ok, true);
  await h.w('user', { op: 'item.create', title: 'X', owner: 'x-alpha', opId: 'c' });
  sh(main, 'worktree', 'remove', '--force', wt);
  const rev = h.service.stateOf(h.session).items.W1.rev;
  const gone = await h.w('x-alpha', { op: 'deliver', itemId: 'W1', expectRev: rev, summary: 'fix' });
  assert.equal(gone.ok, false);
  assert.equal(h.service.stateOf(h.session).items.W1.deliveries?.length ?? 0, 0);
  assert.equal((await h.w('x-alpha', { op: 'progress', itemId: 'W1', done: '工作树被删，等待重新绑定' })).ok, true);
});

test('user can bind a built-in member before its first action, and old merge evidence cannot certify a new delivery', async t => {
  const {main,base}=sampleRepo(t);
  const h = await pairedTeam({git:createTeamGit()});
  const write=async (actor, input) => {
    const out=await h.w(actor,input);
    assert.ok(out.ok,JSON.stringify(out.error));
    return out.result;
  };
  await write('user',{op:'repo.add',path:main});
  await write('user',{op:'lease.set',member:'codex',path:main});
  assert.equal(h.service.view(h.session).members.find(m=>m.id==='codex').lease.head,base);
  await write('user',{op:'lease.clear',member:'codex'});
  assert.equal(h.service.view(h.session).members.find(m=>m.id==='codex').lease,undefined);
  await write('user',{op:'item.create',title:'Review',owner:'x-alpha'});
  const item=()=>h.service.stateOf(h.session).items.W1;
  const submit=()=>write('x-alpha',{op:'deliver',itemId:'W1',expectRev:item().rev,summary:'report',git:{worktree:main,base}});
  const first=await submit();
  await write('user',{op:'merge.record',itemId:'W1',deliveryId:first.deliveryId,target:'main'});
  assert.equal(item().merge.state,'merged');
  const second=await submit();
  assert.equal(item().merge,undefined);
  for(const op of ['trial.record','merge.record']){
    const stale=await h.w('user',{op,itemId:'W1',deliveryId:first.deliveryId,target:'main'});
    assert.equal(stale.error?.code,'stale_delivery');
  }
  await write('user',{op:'review',itemId:'W1',expectRev:item().rev,deliveryId:second.deliveryId,verdict:'pass'});
  assert.equal(h.service.view(h.session).items[0].phase,'accepted');
});
