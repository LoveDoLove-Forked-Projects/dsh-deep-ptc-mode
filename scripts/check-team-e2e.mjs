// End-to-end rehearsal of Deep Group team progress on a real DSH host (RC web profile).
//
//   PTC_RUNTIME_MODULES=<isolated RC node_modules> node scripts/check-team-e2e.mjs [--report file] [--keep]
//
// What is real: the DSH host and its session log, the plugin installed from the package file list,
// the browser route (as the user, with the host's cookie), the loopback bridge, two independent
// client processes (team-cli.mjs) and a read-only MCP observer process (mcp-server.mjs --pair),
// a temporary Git repository with real worktrees and commits, a host restart.
// What is scripted: the members' decisions. No model runs and no commercial CLI is started; the
// clients stand in for an independently opened agent that calls the same commands.
// Git writes happen only inside the temporary sample repository.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '../lib/creative/virtual-client.mjs';

const src = path.resolve(import.meta.dirname, '..');
assert.ok(process.env.PTC_RUNTIME_MODULES, 'Set PTC_RUNTIME_MODULES to the isolated RC npm installation');
const modules = path.resolve(process.env.PTC_RUNTIME_MODULES);
const cliBin = path.join(modules, '@deepseek-ai/dsh/lib/bin.js');
assert.ok(fs.existsSync(cliBin));
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const KEEP = process.argv.includes('--keep');
const reportFile = arg('--report');

const test = fs.mkdtempSync(path.join(path.dirname(modules), 'ptc-team-'));
const home = path.join(test, 'dsh'), profile = path.join(home, 'profiles/web'), user = path.join(test, 'user');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
const dir = path.join(profile, 'node_modules', manifest.name);
const scrub = text => String(text).replaceAll(test, '$TEST').replaceAll(test.replaceAll('\\', '/'), '$TEST').replace(/dgt\.[\w-]+\.[0-9a-f]{48}/gu, 'dgt.[token]');
const log = (...parts) => console.log(scrub(parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')));
const steps = [];
const step = (id, ok, note) => { steps.push({ id, ok, note: scrub(note ?? '') }); log(ok ? '✔' : '✖', id, note ?? ''); };
const metrics = { latencyMs: [], clientLatencyMs: [], recordTypes: {}, catchUp: {}, duplicates: 0, conflictsSeen: 0, falseWakeups: null, manualRelays: 0, humanSteps: [] };

const baseEnv = { HOME: user, USERPROFILE: user, DSH_HOME: home, APPDATA: user, LOCALAPPDATA: user, NO_COLOR: '1' };
for (const k of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'WINDIR', 'ProgramFiles', 'LANG']) if (process.env[k]) baseEnv[k] = process.env[k];
const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_AUTHOR_NAME: 'Sample', GIT_AUTHOR_EMAIL: 'sample@example.invalid', GIT_COMMITTER_NAME: 'Sample', GIT_COMMITTER_EMAIL: 'sample@example.invalid' };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: gitEnv }).trim();

let server, output = '';
async function startHost() {
  output = '';
  server = spawn(process.execPath, [cliBin, '--profile', 'web', '--port', '0', '--host', '127.0.0.1', '--no-open'],
    { cwd: test, env: baseEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', b => { output += b.toString(); });
  for (let i = 0; i < 480 && server.exitCode === null; i++) {
    await wait(250);
    const url = output.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s"'<>]*/u)?.[0];
    if (url) return url;
  }
  throw new Error('Host timed out or exited: ' + scrub(output).slice(-1600));
}
async function stopHost() {
  if (!server || server.exitCode !== null) return;
  server.kill();
  await Promise.race([new Promise(resolve => server.once('exit', resolve)), wait(10_000)]);
}

// One independent client process per call (as an agent's shell tool would run it).
const teamCli = path.join(dir, 'lib/team/team-cli.mjs');
function client(pairing, args, { allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [teamCli, '--pair', pairing, ...args, '--json'], { env: baseEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; });
    child.stderr.on('data', b => { err += b; });
    child.on('exit', code => {
      const lines = out.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
      if (code !== 0 && !allowFail) reject(new Error(`team-cli ${args[0]} exited ${code}: ${scrub(err)}`));
      else resolve({ code, lines, value: lines.at(-1), err });
    });
  });
}

// Long-running watcher: prints one JSON line per event; we time when each sequence arrives.
function watcher(pairing) {
  const child = spawn(process.execPath, [teamCli, '--pair', pairing, 'watch', '--json'], { env: baseEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const seen = new Map();
  let buf = '';
  child.stdout.on('data', b => {
    buf += b;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const e = JSON.parse(line); if (Number.isSafeInteger(e.seq)) seen.set(e.seq, { at: Date.now(), event: e }); } catch { /* status line */ }
    }
  });
  return { seen, stop: () => child.kill() };
}

// The read-only observer speaks MCP over stdio, as an MCP-capable agent would.
function observer(pairing) {
  const child = spawn(process.execPath, [path.join(dir, 'lib/group/mcp-server.mjs'), '--pair', pairing], { env: baseEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let id = 0, buf = '';
  const waiting = new Map();
  child.stdout.on('data', b => {
    buf += b;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const msg = JSON.parse(line); waiting.get(msg.id)?.(msg); waiting.delete(msg.id); } catch { /* ignore */ }
    }
  });
  const call = (method, params) => new Promise(resolve => {
    const n = ++id;
    waiting.set(n, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  return { call, stop: () => child.kill() };
}

let http;
async function asUser(sessionId, body) {
  const res = await fetch(`${http.origin}/deep-ptc/group/team`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: http.cookie, origin: http.origin }, body: JSON.stringify({ ...body, sessionId }) });
  const json = await res.json();
  return { status: res.status, ...json };
}
async function viewAsUser(sessionId, params = {}) {
  const q = new URLSearchParams({ sessionId, ...params });
  const res = await fetch(`${http.origin}/deep-ptc/group/team?${q}`, { headers: { cookie: http.cookie, origin: http.origin } });
  return res.json();
}
async function control(sessionId, op, rev) {
  const line = `/deep-ptc-task-control ${JSON.stringify({ op, sessionId, via: 'panel', ...(rev !== undefined ? { rev } : {}) })}`;
  return http.call('commands/execute', { agentId: sessionId, line, submittedAttachments: [] }, AbortSignal.timeout(30_000));
}

try {
  // ---- install the plugin from its package file list into an isolated profile -------------------
  fs.mkdirSync(user);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['package.json', ...manifest.files, 'node_modules/js-yaml', 'node_modules/argparse']) fs.cpSync(path.join(src, f), path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: { [manifest.name]: manifest.version }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', manifest.name] } } }));

  // ---- sample repository: main checkout (the conversation's folder), 甲 and 乙 worktrees --------
  const repo = path.join(test, '样本仓库');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'ui.js'), Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join('\n') + '\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const wtA = path.join(test, 'wt-甲'), wtB = path.join(test, 'wt-乙');
  git(repo, 'worktree', 'add', '-q', '-b', 'alpha/narrow-resume', wtA);
  git(repo, 'worktree', 'add', '-q', '--detach', wtB);
  fs.writeFileSync(path.join(wtB, 'notes-乙.txt'), 'uncommitted notes of 乙\n');
  fs.writeFileSync(path.join(repo, 'user-draft.txt'), 'the user\'s own uncommitted change\n');
  const mainStatusBefore = git(repo, 'status', '--porcelain');
  const mainIndexBefore = fs.statSync(path.join(repo, '.git', 'index')).mtimeMs;

  // ---- host and conversation ------------------------------------------------------------------
  let url = await startHost();
  http = await connect(url);
  const created = await http.call('session/create', { request: { agentPreset: 'deep-ptc', cwd: repo } }, AbortSignal.timeout(30_000));
  const sessionId = created.sessionId;
  log('host up; conversation', sessionId);

  // ---- 1. pairing and the first progress report without Git ----------------------------------
  const pA = await asUser(sessionId, { op: 'pair', id: 'x-alpha', label: '甲 · 独立客户端' });
  const pB = await asUser(sessionId, { op: 'pair', id: 'x-beta', label: '乙 · 独立客户端' });
  const pO = await asUser(sessionId, { op: 'pair', id: 'x-observer', label: '观察者', scopes: ['read'] });
  assert.ok(pA.ok && pB.ok && pO.ok, JSON.stringify([pA.error, pB.error, pO.error]));
  metrics.humanSteps.push('user pairs each external client once and hands it its pairing file');
  const A = pA.result.pairingFile, B = pB.result.pairingFile, O = pO.result.pairingFile;
  step('pair', true, 'three clients paired; session log holds hashes only');
  const sessionDir = fs.readdirSync(path.join(home), { recursive: true }).filter(f => { try { return fs.statSync(path.join(home, f)).isFile() && fs.readFileSync(path.join(home, f), 'utf8').includes('deepPtcTeam'); } catch { return false; } });
  const logText = sessionDir.map(f => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch { return ''; } }).join('\n');
  step('token-not-in-log', !logText.includes(JSON.parse(fs.readFileSync(A, 'utf8')).token), `${sessionDir.length} log file(s) scanned`);

  await asUser(sessionId, { op: 'repo.add', path: repo, opId: 'repo-1' });
  const overview = async file => (await client(file, ['overview'])).value;
  await overview(A);
  await overview(B);
  const elected = await asUser(sessionId, { op: 'leader.set', leader: 'x-alpha', leaderRev: 0 });
  assert.equal(elected.ok, true);
  const board = await overview(A);
  assert.equal(board.leader, 'x-alpha');
  const proposal = await client(A, ['task.propose', JSON.stringify({ leaderRev: board.leaderRev, taskRev: board.task.rev,
    items: [{ section: 'goal', text: '修复窄屏恢复按钮并调研控件规范' }, { section: 'acceptance', text: '验证 375px 布局' }] })]);
  const pending = await overview(A);
  assert.equal(pending.task.status, 'pending');
  assert.equal(pending.decision.id, proposal.value.card);
  const line = '/deep-ptc-card-act ' + JSON.stringify({ action: 'answer', id: pending.decision.id, rev: pending.decision.rev,
    via: 'dock', sessionId, answers: { decision: 'confirm' } });
  await http.call('commands/execute', { agentId: sessionId, line, submittedAttachments: [] }, AbortSignal.timeout(30_000));
  const running = await overview(A);
  assert.equal(running.task.status, 'confirmed', JSON.stringify(running.decision));
  await client(A, ['brief.publish', JSON.stringify({ title: '临时约定', body: '以 375px 为验收宽度', leaderRev: running.leaderRev, taskVersion: running.task.version })]);
  const peer = await overview(B);
  const sleeping = await client(A, ['item.create', JSON.stringify({ leaderRev: board.leaderRev, owner: 'codex', title: 'No implicit wake' })], { allowFail: true });
  step('asleep', sleeping.code !== 0 && !peer.roster.find(m => m.id === 'codex').awake, 'the server rejected a sleeping assignee');
  const help = await client(A, ['help.ask', JSON.stringify({ leaderRev: board.leaderRev, taskVersion: running.task.version,
    to: 'x-beta', title: 'Review plan', body: 'Is the proposed breakpoint sufficient?' })]);
  assert.equal((await overview(B)).inbox.length, 0);
  const approved = await asUser(sessionId, { op: 'help.decide', id: help.value.id, allow: true });
  const question = (await overview(B)).inbox[0];
  step('help', approved.ok && question.approval === help.value.id && question.source.id === 'x-alpha', 'only the approved question entered the peer inbox');
  await client(B, ['respond', JSON.stringify({ requestId: question.id, state: 'done', text: 'OK' })]);
  step('leader-task', peer.briefs.length === 1 && !peer.ratings && running.decision.source.kind === 'user', 'paired leader proposed, user confirmed in the ledger, peer saw temporary card');
  const w1 = await asUser(sessionId, { op: 'item.create', title: '修复窄屏恢复按钮', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'item-1' });
  assert.equal(w1.ok, true, JSON.stringify(w1.error));
  const watchB = watcher(B);
  await wait(800);
  const claim = await client(A, ['claim', JSON.stringify({ itemId: 'W1', expectRev: 1, opId: 'a-claim' })]);
  await client(A, ['start', JSON.stringify({ itemId: 'W1', expectRev: claim.value.rev })]);
  const lease = await client(A, ['lease.set', JSON.stringify({ path: wtA, opId: 'a-lease' })]);
  const tProg = Date.now();
  const prog = await client(A, ['progress', JSON.stringify({ itemId: 'W1', done: '复现完成', next: '尚未修改代码', evidence: '375px 下按钮被裁切', opId: 'a-p1' })]);
  const again = await client(A, ['progress', JSON.stringify({ itemId: 'W1', done: '复现完成', next: '尚未修改代码', evidence: '375px 下按钮被裁切', opId: 'a-p1' })]);
  if (again.value?.duplicate) metrics.duplicates += 1;
  step('P03-retry-once', again.value?.duplicate === true, 'a retried progress report with the same op id applied once');
  await wait(1500);
  const seqP1 = prog.value.seq;
  const arrived = watchB.seen.get(seqP1);
  if (arrived) { metrics.latencyMs.push(arrived.at - arrived.event.at); metrics.clientLatencyMs.push(arrived.at - tProg); }
  step('E2E-1-beta-sees-progress', Boolean(arrived) && git(repo, 'status', '--porcelain') === mainStatusBefore, arrived ? `visible to 乙 after ${arrived.at - arrived.event.at} ms; Git unchanged` : 'not seen');
  void claim; void lease;

  // ---- 2. a question, an answer, a receipt; a request while paused ---------------------------
  const q = await client(B, ['request', JSON.stringify({ kind: 'interface_change', to: ['x-alpha'], title: '恢复接口是否带 rev？', diff: 'resume({rev}) → 409 when stale', version: 1, itemId: 'W1', opId: 'b-q1' })]);
  const rid = q.value.requestId;
  await client(A, ['list']);
  await client(A, ['respond', JSON.stringify({ requestId: rid, state: 'done', text: '带 rev；过期返回 409', version: 1, opId: 'a-r1' })]);
  const afterAnswer = (await client(B, ['get', 'W1'])).value;
  step('E2E-2-answered', afterAnswer && (await viewAsUser(sessionId)).data?.requests?.find(r => r.id === rid)?.status === 'closed', `request ${rid} closed after the answer`);
  const paused = await control(sessionId, 'pause');
  const pausedView = (await viewAsUser(sessionId)).data;
  const blocked = await client(A, ['deliver', JSON.stringify({ itemId: 'W1', expectRev: pausedView.items[0].rev, git: false, summary: 'blocked' })], { allowFail: true });
  step('pause-blocks-delivery', blocked.code !== 0, 'a paused client may still discuss but cannot deliver');
  const qPaused = await client(B, ['request', JSON.stringify({ kind: 'handoff', to: ['x-alpha', 'codex'], title: '暂停期间的交接请求', itemId: 'W1', opId: 'b-q2' })]);
  const viewP = (await viewAsUser(sessionId)).data;
  const rp = viewP.requests.find(r => r.id === qPaused.value.requestId);
  step('E2E-2-paused', pausedView.execution?.state === 'paused' && rp?.recipients?.codex?.state === 'saved', `pause=${paused?.result?.kind ?? JSON.stringify(paused).slice(0, 80)}; request saved and shown, codex receipt still "saved"`);
  const resumed = await control(sessionId, 'resume', viewP.execution?.rev);
  const viewR = (await viewAsUser(sessionId)).data;
  step('E2E-2-resumed', viewR.execution?.state !== 'paused', `resume=${resumed?.result?.kind ?? 'n/a'}; no CLI launched: ${JSON.stringify(viewR.members.filter(m => m.online).map(m => m.id))}`);

  // ---- 3. 乙 offline; 甲 commits and delivers; the branch moves on; 乙 catches up ---------------
  watchB.stop();
  const cursorBefore = Number(fs.readFileSync(`${B}.cursor`, 'utf8'));
  fs.writeFileSync(path.join(wtA, 'ui.js'), fs.readFileSync(path.join(wtA, 'ui.js'), 'utf8').replace('line3 = 3', 'line3 = 33'));
  git(wtA, 'commit', '-qam', 'fix: keep the resume button visible at 375px');
  const v1 = git(wtA, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(wtA, 'scratch.txt'), 'not committed\n');
  const itemA = (await client(A, ['get', 'W1'])).value;
  const d1 = await client(A, ['deliver', JSON.stringify({ itemId: 'W1', expectRev: itemA.item.rev, summary: '按钮在窄屏不再裁切', tests: [{ name: 'node --test test/ui.test.mjs', result: 'pass', env: 'sample' }], opId: 'a-d1' })]);
  git(wtA, 'commit', '-q', '--allow-empty', '-m', 'wip after delivery');
  const catchUp = await client(B, ['changes']);
  const caught = catchUp.lines.filter(l => Number.isSafeInteger(l.seq));
  metrics.catchUp.offline = { events: caught.length, from: cursorBefore };
  const wB = (await client(B, ['get', 'W1'])).value.item;
  const frozen = wB.deliveries.at(-1);
  const indexAfterDelivery = fs.statSync(path.join(repo, '.git', 'index')).mtimeMs;
  step('E2E-3-frozen', indexAfterDelivery === mainIndexBefore && frozen.git?.commit === v1 && frozen.git?.dirtyCount >= 1 && git(repo, 'status', '--porcelain') === mainStatusBefore && fs.existsSync(path.join(wtB, 'notes-乙.txt')),
    `乙 caught up ${caught.length} events; delivery v1 stays at ${v1.slice(0, 10)} after the branch moved; ${frozen.git?.dirtyCount} uncommitted file(s) flagged; main checkout and 乙's files untouched`);
  void d1;

  // ---- 4. v1 sent back, v2 delivered, stale v1 pass refused, v2 accepted; sample merge -------
  const back = await client(B, ['review', JSON.stringify({ itemId: 'W1', expectRev: wB.rev, deliveryId: frozen.id, commit: v1, verdict: 'changes', text: '缺少 rev 校验', opId: 'b-v1' })]);
  fs.writeFileSync(path.join(wtA, 'ui.js'), fs.readFileSync(path.join(wtA, 'ui.js'), 'utf8').replace('line4 = 4', 'line4 = 44'));
  git(wtA, 'commit', '-qam', 'fix: check rev on resume');
  const v2 = git(wtA, 'rev-parse', 'HEAD');
  const rev2 = (await client(A, ['get', 'W1'])).value.item.rev;
  await client(A, ['deliver', JSON.stringify({ itemId: 'W1', expectRev: rev2, summary: 'v2：补上 rev 校验', opId: 'a-d2' })]);
  const wB2 = (await client(B, ['get', 'W1'])).value.item;
  const stale = await client(B, ['review', JSON.stringify({ itemId: 'W1', expectRev: wB2.rev, deliveryId: frozen.id, commit: v1, verdict: 'pass', opId: 'b-stale' })], { allowFail: true });
  step('E2E-4-stale-refused', stale.code !== 0, `a pass naming v1 was refused (exit ${stale.code}: ${scrub(stale.err).split('\n')[0]})`);
  if (stale.code === 3) metrics.conflictsSeen += 1;
  // the target moves on (another change lands on main in the sample repo): drift is reported
  fs.writeFileSync(path.join(repo, 'other.txt'), 'someone else\n');
  git(repo, 'add', 'other.txt');
  git(repo, 'commit', '-q', '-m', 'unrelated change on main');
  const mainHeadBeforeTrial = git(repo, 'rev-parse', 'HEAD');
  const indexBeforeTrial = fs.statSync(path.join(repo, '.git', 'index')).mtimeMs;
  const d2 = wB2.deliveries.at(-1);
  const trial = await client(B, ['trial.record', JSON.stringify({ itemId: 'W1', target: 'main', deliveryId: d2.id, opId: 'b-trial' })]);
  const trialFacts = (await client(B, ['get', 'W1'])).value.item.trial;
  step('G03-trial', fs.statSync(path.join(repo, '.git', 'index')).mtimeMs === indexBeforeTrial && trialFacts?.outcome === 'clean' && git(repo, 'rev-parse', 'HEAD') === mainHeadBeforeTrial && git(repo, 'status', '--porcelain').includes('user-draft.txt'),
    `trial merge ${trialFacts?.outcome}; drift ${JSON.stringify(trialFacts?.drift ?? null).slice(0, 80)}; repository, index and the user's draft untouched`);
  void trial;
  const wB3 = (await client(B, ['get', 'W1'])).value.item;
  await client(B, ['review', JSON.stringify({ itemId: 'W1', expectRev: wB3.rev, deliveryId: d2.id, commit: v2, verdict: 'pass', text: '复测通过', opId: 'b-v2' })]);
  const notYet = await asUser(sessionId, { op: 'merge.record', itemId: 'W1', target: 'main', deliveryId: d2.id, opId: 'm-1' });
  // the user merges in the sample repository only
  fs.rmSync(path.join(repo, 'user-draft.txt'));
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge W1 v2', v2);
  const merged = await asUser(sessionId, { op: 'merge.record', itemId: 'W1', target: 'main', deliveryId: d2.id, opId: 'm-2' });
  const finalW1 = (await viewAsUser(sessionId)).data.items.find(i => i.id === 'W1');
  step('E2E-4-accepted-merged', notYet.result?.merge?.state === 'not_merged' && merged.result?.merge?.state === 'merged' && finalW1.phase === 'accepted_merged',
    `accepted before merge showed "${notYet.result?.merge?.state}"; after the sample merge "${merged.result?.merge?.state}"; phase ${finalW1.phase}`);
  void back;
  metrics.humanSteps.push('user merges in the sample repository (a real merge stays the user\'s act)');

  // a no-Git research task
  await asUser(sessionId, { op: 'item.create', title: '调研：窄屏控件规范', owner: 'x-beta', reviewers: ['x-alpha'], opId: 'item-2' });
  await client(B, ['claim', JSON.stringify({ itemId: 'W2', expectRev: 1, opId: 'b-c2' })]);
  await client(B, ['start', JSON.stringify({ itemId: 'W2', expectRev: 2 })]);
  await client(B, ['progress', JSON.stringify({ itemId: 'W2', done: '读完三份规范', next: '写结论', needs: [{ who: 'x-alpha', what: '确认最小点击区' }], opId: 'b-p2' })]);
  const h2 = await client(B, ['request', JSON.stringify({ kind: 'question', to: ['x-alpha'], title: '最小点击区按 32px？', itemId: 'W2', opId: 'b-q3' })]);
  await client(A, ['respond', JSON.stringify({ requestId: h2.value.requestId, state: 'acknowledged', text: '收到，按 32px', opId: 'a-r3' })]);
  const r2 = (await client(B, ['get', 'W2'])).value.item.rev;
  await client(B, ['deliver', JSON.stringify({ itemId: 'W2', expectRev: r2, summary: '结论：主操作 ≥32px', git: false, opId: 'b-d3' })]);
  const w2b = (await client(A, ['get', 'W2'])).value.item;
  await client(A, ['review', JSON.stringify({ itemId: 'W2', expectRev: w2b.rev, deliveryId: w2b.deliveries.at(-1).id, verdict: 'pass', opId: 'a-v3' })]);
  const w2 = (await viewAsUser(sessionId)).data.items.find(i => i.id === 'W2');
  step('E2E-5-no-git', w2.phase === 'accepted' && w2.deliveries.at(-1).kind === 'none', 'research item: progress, question, delivery and review without Git');

  // ---- observer (read only, over MCP) and revoke ---------------------------------------------
  const obs = observer(O);
  await obs.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'observer', version: '0' } });
  const tools = await obs.call('tools/list', {});
  const read = await obs.call('tools/call', { name: 'deep_group_team', arguments: { op: 'list' } });
  const write = await obs.call('tools/call', { name: 'deep_group_team', arguments: { op: 'progress', args: { itemId: 'W1', done: 'x' } } });
  obs.stop();
  step('P05-observer-read-only', tools.result.tools.length === 1 && read.result.isError === false && write.result.isError === true, 'MCP observer lists one tool, reads, and cannot write');

  // ---- 5. pause, restart the host, reconnect ------------------------------------------------
  const before = (await viewAsUser(sessionId)).data;
  await control(sessionId, 'pause');
  const unread = await asUser(sessionId, { op: 'request', kind: 'review', to: ['codex'], title: '请 Codex 复核 W1', itemId: 'W1', opId: 'u-q4' });
  const cursorA = (await client(A, ['changes'])).value.cursor;
  const endpointBefore = JSON.parse(fs.readFileSync(path.join(home, 'storages/deep-ptc-group/endpoint.json'), 'utf8'));
  await stopHost();
  const offline = await client(A, ['list'], { allowFail: true });
  url = await startHost();
  http = await connect(url);
  let endpointAfter;
  for (let i = 0; i < 60; i++) {
    await wait(250);
    try { endpointAfter = JSON.parse(fs.readFileSync(path.join(home, 'storages/deep-ptc-group/endpoint.json'), 'utf8')); } catch { endpointAfter = undefined; }
    if (endpointAfter && endpointAfter.url !== endpointBefore.url) break;
  }
  const t0 = Date.now();
  const back1 = await client(A, ['changes']);
  metrics.catchUp.restart = { events: back1.lines.filter(l => Number.isSafeInteger(l.seq)).length, reconnectMs: Date.now() - t0 };
  const after = (await viewAsUser(sessionId)).data;
  const sameHistory = after.seq === before.seq + 1 && after.items.find(i => i.id === 'W1').deliveries.length === 2;
  const stillPaused = after.execution?.state === 'paused';
  const stillUnread = after.requests.find(r => r.id === unread.result?.requestId)?.recipients?.codex?.state === 'saved';
  log('restart detail', { beforeSeq: before.seq, afterSeq: after.seq, cursorA, backCursor: back1.value.cursor, deliveries: after.items.find(i => i.id === 'W1').deliveries.length, stillPaused, stillUnread, exec: after.execution, unread: unread.result, endpointChanged: endpointAfter?.url !== endpointBefore.url, back1: back1.lines.slice(-2) });
  step('E2E-5-restart', offline.code !== 0 && endpointAfter?.url !== endpointBefore.url && back1.value.cursor === after.seq && sameHistory && stillPaused && stillUnread,
    `offline call failed cleanly (exit ${offline.code}); new endpoint published; 甲 resumed from cursor ${cursorA}; history, pause and the unread request survived`);
  await asUser(sessionId, { op: 'member.revoke', id: 'x-beta', opId: 'rv-b' });
  const revoked = await client(B, ['list'], { allowFail: true });
  step('P05-revoked', revoked.code !== 0, `乙's credential refused after revoke (exit ${revoked.code})`);
  const re = await asUser(sessionId, { op: 'pair', id: 'x-beta', label: '乙 · 重新配对' });
  const repaired = re.ok ? await client(re.result.pairingFile, ['list']) : { code: 1 };
  step('P05-repair', re.ok && repaired.code === 0, 're-pairing issues a new credential; the old one stays refused');

  // ---- wakeups and model turns -------------------------------------------------------------
  const events = await http.call('session/events', { request: { address: { kind: 'session', sessionId }, maxMessages: 400 } }, AbortSignal.timeout(30_000));
  const kindOf = r => String(r.event?.type ?? r.type ?? '?');
  for (const r of events.records ?? []) { const k = kindOf(r); metrics.recordTypes[k] = (metrics.recordTypes[k] ?? 0) + 1; }
  if (process.env.TEAM_E2E_DUMP) log('record sample', (events.records ?? []).slice(0, 3));
  // A model turn leaves an assistant message or a turn record; a CLI turn leaves a group CLI record.
  const assistant = (events.records ?? []).filter(r => /assistant|model|turn|cli_|delegat/iu.test(kindOf(r)) || /"op":"(cli_turn|delegate|wake)/u.test(JSON.stringify(r.event?.data ?? {}))).length;
  metrics.falseWakeups = assistant;
  step('P07-no-wakeups', assistant === 0, `${assistant} model turn record(s) in the conversation across ${after.seq} team records`);


  const failed = steps.filter(s => !s.ok);
  const report = { at: new Date().toISOString(), node: process.version, steps, metrics };
  if (reportFile) fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  log(JSON.stringify(metrics));
  if (KEEP) {
    log(`KEEP: host at ${url}  conversation ${sessionId}`);
    console.log(`KEEP_URL ${url}`);
    console.log(`KEEP_SESSION ${sessionId}`);
    await new Promise(() => {});
  }
  if (failed.length) { process.exitCode = 1; log('FAILED', failed.map(s => s.id).join(', ')); }
} finally {
  if (!KEEP) {
    await stopHost();
    try { fs.rmSync(test, { recursive: true, force: true, maxRetries: 6 }); } catch { /* best effort */ }
  }
}
