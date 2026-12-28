// Team progress through the real Deep Group layer and the real loopback bridge: pairing from the
// browser route, a paired client (CLI helper and MCP server), a launched CLI, DSH's tool, revoke,
// pause, and a host restart that reuses the session log and the pairing files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply as applyDeepGroup } from '../lib/group/group-context.mjs';
import { TEAM_PATH, teamRuntime } from '../lib/team/team-context.mjs';
import { createTeamFiles } from '../lib/team/team-files.mjs';
import { runTeamCli } from '../lib/team/team-cli.mjs';
import { callBridge, handleMcpMessage } from '../lib/group/mcp-server.mjs';
import { mcpServerEnv } from '../lib/group/runner-context.mjs';
import { execFileSync } from 'node:child_process';
import { createTeamGit } from '../lib/team/team-git.mjs';
import { taskRuntime } from '../lib/tasks/task-tool.mjs';
import { blankTask, foldTask, records, TASK_EVENT } from '../lib/tasks/task-state.mjs';

const CODEX_ROW = { id: 'codex', name: 'Codex', available: true, appOnly: false, path: '/fake/codex', transport: 'binary', source: 'test', note: '' };
const OPENCODE_ROW = { ...CODEX_ROW, id: 'opencode', name: 'OpenCode', path: '/fake/opencode' };

// A durable "session log": survives a host restart; each projection folds what it understands.
function durableLog() {
  const records = new Map(); // sessionId -> [{type, data}]
  return {
    records,
    append(session, type, data) {
      const list = records.get(session.id) ?? [];
      list.push({ type, data });
      records.set(session.id, list);
    },
  };
}

async function startHost({ log, files, readExecution = () => ({ state: 'ready' }), resumable = true, teamGit = false }) {
  const session = { id: 's-main', header: { agentPreset: 'deep-ptc', cwd: 'D:/repo' } };
  const agents = new Map(resumable === 'cold' ? [] : [[session.id, { session }]]);
  const projections = new Map();
  const cleanups = [];
  const routes = new Map();
  const offered = [];
  const runs = [];
  const fold = (def, sessionId) => (log.records.get(sessionId) ?? []).reduce((state, r, i) => def.apply(state, { type: r.type, seq: i + 1, data: r.data }), def.init());
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect: fn => { const d = fn(); if (typeof d === 'function') cleanups.push(d); },
    on() {},
    get: name => name === 'agents' ? { get: id => agents.get(id) }
      : name === 'webServer' ? { register: r => { routes.set(r.path, r.handler); return () => routes.delete(r.path); } }
        : name === 'sessionController' ? { resolveAgent: async id => { if (id !== session.id) return { error: new Error('not found') }; agents.set(id, { session }); return { agent: { session } }; } }
          : undefined,
    inject: (_deps, fn) => fn(ctx),
    plugin: pluginObj => { const p = Promise.resolve(pluginObj.apply(ctx)); return { await: () => p }; },
    commands: { register: () => () => {} },
    sessionProjections: { register: def => { projections.set(def.key, def); return { stateOf: s => fold(def, s.id), dispose() {} }; } },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
  };
  await applyDeepGroup(ctx, {
    enabled: () => true,
    host: { sessionKind: () => 'main', workspace: () => ({ kind: 'local', cwd: 'D:/repo' }), offer: (_c, def, allows) => { offered.push({ def, allows }); return () => {}; } },
    readExecution,
    records: async () => (s, type, data) => log.append(s, type, data),
    detect: () => [CODEX_ROW, OPENCODE_ROW],
    teamFiles: files,
    teamGit,
    runnerFactory: (member, opts) => ({
      id: member, cwd: opts.cwd,
      env: mcpServerEnv(opts.bridge, opts.sessionId, member),
      async send(prompt, { onTurnReady } = {}) { onTurnReady?.(); runs.push({ member, prompt, cwd: opts.cwd, resumed: opts.initialSessionId }); return { text: 'ok', sessionId: `native-${runs.length}`, tools: [] }; },
      interrupt() {}, stop() {},
    }),
  });
  const browser = async body => {
    const req = new EventEmitter();
    req.method = 'POST'; req.url = TEAM_PATH; req.headers = { 'content-type': 'application/json' };
    const res = { status: 0, body: '', setHeader() {}, writeHead(status) { this.status = status; }, end(chunk) { this.body += chunk ?? ''; this.done?.(); } };
    const ended = new Promise(resolve => { res.done = resolve; });
    routes.get(TEAM_PATH)(req, res);
    req.emit('data', Buffer.from(JSON.stringify({ sessionId: session.id, ...body })));
    req.emit('end');
    await ended;
    return { status: res.status, json: JSON.parse(res.body) };
  };
  const stop = async () => { for (const fn of cleanups.reverse()) await fn(); };
  return { session, agents, browser, offered, runs, stop, team: () => teamRuntime.api };
}

function tempFiles(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dg-team-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return createTeamFiles({ dir });
}

const cli = async (pairing, ...args) => {
  const lines = [];
  const value = await runTeamCli(['--pair', pairing, ...args, '--json'], { out: s => lines.push(s), wait: async () => {} });
  return { value, lines: lines.map(l => JSON.parse(l)) };
};

test('pair from the browser, work through the CLI helper and MCP, revoke, then restart the host and reconnect', async t => {
  const log = durableLog();
  const files = tempFiles(t);
  let host = await startHost({ log, files });
  // A failing assertion must not leave a bridge socket open (node --test would wait forever).
  t.after(() => host.stop());

  const alpha = await host.browser({ op: 'pair', id: 'x-alpha', label: '甲 · 独立 Claude Code' });
  const beta = await host.browser({ op: 'pair', id: 'x-beta', label: '乙' });
  assert.equal(alpha.status, 200, JSON.stringify(alpha.json));
  const alphaFile = alpha.json.result.pairingFile;
  const betaFile = beta.json.result.pairingFile;
  assert.ok(existsSync(alphaFile) && existsSync(files.endpointPath));
  // Only the hash is in the session log.
  const logText = JSON.stringify([...log.records.values()]);
  assert.equal(logText.includes(alpha.json.result.token), false);

  assert.equal((await host.browser({ op: 'item.create', title: 'Offline', owner: 'x-alpha' })).status, 409);
  await cli(alphaFile, 'overview');
  await cli(betaFile, 'overview');
  const created = await host.browser({ op: 'item.create', title: '修复窄屏恢复按钮', owner: 'x-alpha', reviewers: ['x-beta'], opId: 'c1' });
  assert.equal(created.status, 200);

  // 甲 signs and reports through the restricted helper; 乙 reads it with its own cursor.
  await cli(alphaFile, 'claim', JSON.stringify({ itemId: 'W1', expectRev: 1 }));
  await cli(alphaFile, 'progress', JSON.stringify({ itemId: 'W1', done: '复现完成', next: '尚未修改代码' }));
  const seen = await cli(betaFile, 'changes');
  assert.ok(seen.lines.some(e => e.reset === true || e.op === 'progress'));
  const seenAgain = await cli(betaFile, 'changes');
  assert.equal(seenAgain.lines.filter(l => Number.isSafeInteger(l.seq)).length, 0, 'the saved cursor means nothing new');
  assert.equal(seenAgain.value.cursor, seen.value.cursor, 'and the client reports where it stands');

  // The MCP server in pairing mode lists only the team tool and refuses the conversation tools.
  const mcp = { pairingFile: betaFile };
  const tools = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, mcp);
  assert.deepEqual(tools.result.tools.map(x => x.name), ['deep_group_team']);
  const req = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'deep_group_team', arguments: { op: 'request', args: { kind: 'question', to: ['x-alpha'], title: '恢复接口要带 rev 吗？', opId: 'q1' } } } }, mcp);
  assert.equal(req.result.isError, false, req.result.content[0].text);
  const sneaky = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'deep_group_read_state', arguments: {} } }, mcp);
  assert.equal(sneaky.result.isError, true);
  // A raw HTTP call with the paired token cannot reach the conversation's task or cards either.
  const pairing = JSON.parse(readFileSync(betaFile, 'utf8'));
  const endpoint = JSON.parse(readFileSync(files.endpointPath, 'utf8'));
  const raw = await fetch(`${endpoint.url}/v1/context?sessionId=s-main&member=x-beta`, { headers: { 'x-deep-group-token': pairing.token } });
  assert.equal(raw.status, 403);

  // 甲 answers; 乙 signs for the answer: receipts move saved → received → acknowledged/done.
  await cli(alphaFile, 'list');
  await cli(alphaFile, 'respond', JSON.stringify({ requestId: 'R1', state: 'done', text: '要带，过期返回 409' }));
  const r1 = host.team().store.read(host.session).requests.R1;
  assert.equal(r1.recipients['x-alpha'].state, 'done');
  assert.equal(r1.status, 'closed');

  // Revoke 乙: its next call is refused; 甲 keeps working.
  const revoked = await host.browser({ op: 'member.revoke', id: 'x-beta', opId: 'rv' });
  assert.equal(revoked.status, 200);
  await assert.rejects(() => cli(betaFile, 'list'));
  const lastBeforeRestart = (await cli(alphaFile, 'changes')).value.cursor;

  // Host restart: same session log, same files, new bridge port.
  await host.stop();
  const oldUrl = endpoint.url;
  host = await startHost({ log, files, resumable: 'cold' });
  // The endpoint is published again without anyone opening the conversation.
  await new Promise(resolve => setTimeout(resolve, 50));
  const fresh = JSON.parse(readFileSync(files.endpointPath, 'utf8')).url;
  assert.notEqual(fresh, oldUrl);
  // 甲 reconnects with the same pairing file; the cold session is resumed (no model turn) and the
  // saved cursor continues where it stopped.
  const after = await cli(alphaFile, 'changes');
  assert.equal(after.value.reset, false);
  assert.equal(after.value.cursor, lastBeforeRestart);
  const state = host.team().store.read(host.session);
  assert.equal(state.items.W1.claim.by, 'x-alpha');
  assert.equal(state.members['x-beta'].pairing.revokedAt > 0, true, 'revocation survives restart');
  await assert.rejects(() => cli(betaFile, 'list'));
  assert.equal(host.runs.length, 0, 'no model or CLI was started by any of this');
});

test('while Deep PTC is paused, reports and requests are saved and shown; nothing is dispatched, then or after resume', async t => {
  const log = durableLog();
  const files = tempFiles(t);
  let exec = { state: 'ready' };
  const host = await startHost({ log, files, readExecution: () => exec });
  t.after(() => host.stop());
  const a = (await host.browser({ op: 'pair', id: 'x-alpha', label: '甲' })).json.result.pairingFile;
  await cli(a, 'overview');
  await host.browser({ op: 'item.create', title: 'X', owner: 'x-alpha', opId: 'c' });
  exec = { state: 'paused', reason: 'hold' };
  await cli(a, 'request', JSON.stringify({ kind: 'handoff', to: ['codex'], title: '接手 UI', opId: 'h1' }));
  await cli(a, 'progress', JSON.stringify({ itemId: 'W1', done: '暂停期间的进度' }));
  const view = host.team().view(host.session);
  assert.equal(view.execution.state, 'paused');
  assert.equal(view.requests[0].recipients.codex.state, 'saved');
  exec = { state: 'ready' };
  await cli(a, 'list');
  assert.equal(host.runs.length, 0, 'no CLI turn before or after resume');
});

test('a launched CLI uses its own bridge credential for team progress; DSH uses the deep_group tool', async t => {
  const log = durableLog();
  const files = tempFiles(t);
  const host = await startHost({ log, files });
  t.after(() => host.stop());
  const groupApi = (await import('../lib/group/group-context.mjs')).groupRuntime.api;
  assert.equal((await host.browser({ op: 'item.create', title: 'Asleep', owner: 'codex' })).status,409);
  await groupApi.manager.wake(host.session, 'codex');
  assert.equal((await host.browser({ op: 'item.create', title: 'Codex 的事', owner: 'codex', reviewers: ['dsh'], opId: 'c' })).status,200);
  await groupApi.manager.sendToCli(host.session, 'codex', 'hi');
  // The runner's per-member credential (the same one its process environment carries).
  const env = mcpServerEnv(await groupApi.manager.ensureBridge(), host.session.id, 'codex');
  const config = { url: env.DEEP_GROUP_URL, token: env.DEEP_GROUP_TOKEN, sessionId: host.session.id, member: 'codex' };
  const claimed = await callBridge('deep_group_team', { op: 'claim', args: { itemId: 'W1', expectRev: 1, opId: 'k' } }, config);
  assert.equal(claimed.itemId, 'W1');
  assert.equal(host.team().store.read(host.session).items.W1.claim.by, 'codex');
  // Claiming someone else's item with the same credential is refused by the server.
  await host.browser({ op: 'item.create', title: 'not codex', owner: 'dsh', opId: 'c2' });
  await assert.rejects(() => callBridge('deep_group_team', { op: 'claim', args: { itemId: 'W2', expectRev: 1 } }, config), /forbidden|owned/u);
  // DSH through its tool.
  const tool = host.offered.find(o => o.def.name === 'deep_group').def;
  const res = await tool.execute({ action: 'team', op: 'claim', args: { itemId: 'W2', expectRev: 1, opId: 'kd' } }, { agent: { session: host.session } });
  assert.equal(res.ok, true);
  assert.match(host.team().digest(host.session), /W2 \[claimed\] not codex/u);
});

test('OpenCode receives addressed cards and delegations through its own revocable member credential', async t => {
  const prior = taskRuntime.api;
  const confirmed = foldTask(blankTask(), { type: TASK_EVENT, seq: 1, data: records.confirm([{ id: 'G1', section: 'goal', text: 'Check input' }], 'new') });
  taskRuntime.api = { enabled: () => true, read: () => confirmed };
  t.after(() => { taskRuntime.api = prior; });
  const host = await startHost({ log: durableLog(), files: tempFiles(t) });
  t.after(() => host.stop());
  const { manager } = (await import('../lib/group/group-context.mjs')).groupRuntime.api;
  const { session } = host;
  const dsh = host.offered.find(o => o.def.name === 'deep_group').def;
  const delegate = () => dsh.execute({ action: 'delegate_task', to: 'opencode', title: 'Check input', goals: ['Check boundaries'] }, { agent: { session } });
  assert.ok(dsh.parameters.properties.to.enum.includes('opencode'));
  await assert.rejects(delegate, /Wake the recipient/u);
  const snapshot = await manager.wake(session, 'opencode');
  assert.equal(snapshot.members.opencode.label, 'OpenCode');
  const env = mcpServerEnv(await manager.ensureBridge(), session.id, 'opencode');
  const config = { url: env.DEEP_GROUP_URL, token: env.DEEP_GROUP_TOKEN, sessionId: session.id, member: env.DEEP_GROUP_MEMBER };
  const { tools } = (await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, config)).result;
  const recipients = name => tools.find(tool => tool.name === name).inputSchema.properties.to.enum;
  assert.deepEqual(recipients('deep_group_send_card'), dsh.parameters.properties.to.enum);
  assert.deepEqual(recipients('deep_group_delegate_task'), dsh.parameters.properties.to.enum.filter(id => id !== 'all'));
  const card = await manager.sendGroupCard(session, 'codex', { to: 'opencode', title: 'Input', priority: 'high' });
  const state = await callBridge('deep_group_read_state', {}, config);
  assert.deepEqual(state.group.inbox.map(c => c.id), [card.id]);
  await callBridge('deep_group_reply_card', { cardId: card.id, status: 'completed', text: 'Seen.' }, config);
  assert.equal(manager.snapshotOf(session.id).cards[0].replies[0].from, 'opencode');
  assert.equal((await delegate()).status, 'pending_user_authorization');
  assert.equal(host.runs.length, 0, 'a high priority card or a pending delegation cannot start work');
  await assert.rejects(callBridge('deep_group_read_state', {}, { ...config, member: 'codex' }), /another member/u);
  await manager.sleep(session, 'opencode');
  await assert.rejects(callBridge('deep_group_read_state', {}, config), /unauthorized/u);
});

test('a launched CLI bound to its own worktree runs there; rebinding starts a fresh thread there and leaves the main session alone (G02)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dg-lease-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }).trim();
  const main = join(root, '主仓库');
  execFileSync('git', ['init', '-q', '-b', 'main', main]);
  git(main, 'commit', '-q', '--allow-empty', '-m', 'base');
  const wtA = join(root, 'wt-甲');
  const wtB = join(root, 'wt-乙');
  git(main, 'worktree', 'add', '-q', '-b', 'codex/a', wtA);
  git(main, 'worktree', 'add', '-q', '-b', 'codex/b', wtB);
  const log = durableLog();
  const host = await startHost({ log, files: tempFiles(t), teamGit: createTeamGit() });
  t.after(() => host.stop());
  const groupApi = (await import('../lib/group/group-context.mjs')).groupRuntime.api;
  assert.equal((await host.browser({ op: 'repo.add', path: main, opId: 'r' })).status, 200);
  // Codex cannot move itself: only the user moves a launched CLI.
  const tool = host.offered.find(o => o.def.name === 'deep_group').def;
  const self = await host.team().service.write(host.session, host.team().service.actorFor(host.session, 'codex'), { op: 'lease.set', path: wtA });
  assert.equal(self.error?.code, 'forbidden');
  void tool;
  assert.equal((await host.browser({ op: 'lease.set', member: 'codex', path: wtA, opId: 'l1' })).status, 200);
  await groupApi.manager.wake(host.session, 'codex');
  await groupApi.manager.sendToCli(host.session, 'codex', 'one');
  await groupApi.manager.sendToCli(host.session, 'codex', 'two');
  const norm = p => p.replace(/\\/gu, '/').toLowerCase();
  assert.equal(norm(host.runs[0].cwd), norm(wtA));
  assert.equal(host.runs[1].resumed, host.runs[0].resumed, 'same runner, same thread');
  // The user rebinds Codex: the next turn runs in the new worktree on a fresh native thread.
  assert.equal((await host.browser({ op: 'lease.set', member: 'codex', path: wtB, opId: 'l2' })).status, 200);
  await groupApi.manager.sendToCli(host.session, 'codex', 'three').catch(() => {});
  await groupApi.manager.sendToCli(host.session, 'codex', 'three');
  const last = host.runs.at(-1);
  assert.equal(norm(last.cwd), norm(wtB));
  assert.equal(last.resumed, '');
  // The bound worktree is removed: the CLI is not started anywhere else.
  const before = host.runs.length;
  git(main, 'worktree', 'remove', '--force', wtB);
  await groupApi.manager.sendToCli(host.session, 'codex', 'four').catch(() => {});
  await assert.rejects(() => groupApi.manager.sendToCli(host.session, 'codex', 'five'), /no longer exists/u);
  assert.equal(host.runs.length, before);
  // A worktree outside the authorized repository is refused.
  const stray = join(root, 'stray');
  execFileSync('git', ['init', '-q', stray]);
  assert.equal((await host.browser({ op: 'lease.set', member: 'codex', path: stray, opId: 'l3' })).status, 400);
  // The paths are visible to the user only; other members see labels.
  const shared = host.team().service.view(host.session, 'claude');
  assert.equal(JSON.stringify(shared).includes(root.replace(/\\/gu, '\\\\')), false);
});
