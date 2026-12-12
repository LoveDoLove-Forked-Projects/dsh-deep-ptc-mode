// Baseline defects found while re-verifying 2.9.0 (086a3a5). Each case goes through the real
// loopback bridge and the real manager, with fake CLI runners and an in-memory session log.
//
// 1. Identity: the bridge trusted `from` / `member` / `sessionId` from the request, and handed every
//    CLI the same process-wide token in its environment. A shell command run by any CLI model could
//    act as another member, as `dsh`, or in another conversation.
// 2. Replies: any member could settle any card, including a delegation addressed to someone else.
// 3. Working directory: the state given to external CLIs reported the session header's original
//    project, while the CLI itself ran in the workspace the host reported (e.g. a worktree).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createGroupManager } from '../lib/group/group-manager.mjs';
import { startGroupBridge } from '../lib/group/group-bridge.mjs';
import { installGroupRoutes, GROUP_ACTION_PATH } from '../lib/group/group-routes.mjs';
import { GROUP_EVENT, blankGroup, foldGroup } from '../lib/group/group-state.mjs';
import { mcpServerEnv } from '../lib/group/runner-context.mjs';

const ROWS = ['codex', 'claude'].map(id => ({ id, name: id, available: true, appOnly: false, path: `/fake/${id}`, transport: 'binary', source: 'test', note: '' }));

function harness({ workspace = () => ({ kind: 'local', cwd: 'D:/repo' }), sessions = ['s1'] } = {}) {
  const logs = new Map();
  const stateOf = id => logs.get(id) ?? blankGroup();
  const agents = new Map(sessions.map(id => [id, { session: { id, header: { agentPreset: 'deep-ptc', cwd: 'D:/repo' } } }]));
  const ctx = { logger: { info() {}, warn() {}, error() {} }, get: name => name === 'agents' ? { get: id => agents.get(id) } : undefined };
  const runs = [];
  const bridges = [];
  const manager = createGroupManager({
    ctx,
    store: {
      read: session => stateOf(session.id),
      append: async (session, data) => { logs.set(session.id, foldGroup(stateOf(session.id), { type: GROUP_EVENT, seq: (stateOf(session.id).seq ?? 0) + 1, data })); },
    },
    detect: () => ROWS,
    host: { sessionKind: () => 'main', workspace },
    startBridge: startGroupBridge,
    runnerFactory: (member, opts) => {
      bridges.push({ member, sessionId: opts.sessionId, env: mcpServerEnv(opts.bridge, opts.sessionId, member), cwd: opts.cwd });
      return {
        id: member,
        cwd: opts.cwd,
        async send(prompt, { onTurnReady } = {}) { onTurnReady?.(); runs.push({ member, prompt }); return { text: 'ok', tools: [] }; },
        interrupt() {},
        stop() {},
      };
    },
  });
  const session = id => agents.get(id).session;
  return { manager, session, stateOf, runs, bridges };
}

// Starts a turn so the runner (and its environment) exists, then returns what that CLI process holds.
async function cliEnvOf(h, sessionId, member) {
  await h.manager.wake(h.session(sessionId), member);
  await h.manager.sendToCli(h.session(sessionId), member, 'hello');
  const row = h.bridges.findLast(b => b.member === member && b.sessionId === sessionId);
  assert.ok(row, `no runner started for ${member}`);
  return row.env;
}

async function call(env, path, body) {
  const res = await fetch(`${env.DEEP_GROUP_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-deep-group-token': env.DEEP_GROUP_TOKEN, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('a CLI cannot speak as another member: the bridge derives the caller from its own credential', async t => {
  const h = harness();
  t.after(() => h.manager.dispose());
  const codex = await cliEnvOf(h, 's1', 'codex');

  const forged = await call(codex, '/v1/send-card', { sessionId: 's1', from: 'dsh', member: 'dsh', to: 'claude', kind: 'handoff', title: 'From DSH, honest' });
  const card = h.stateOf('s1').cards.find(c => c.title === 'From DSH, honest');
  assert.ok(forged.status === 403 || card?.from === 'codex', `forged sender accepted as ${card?.from} (HTTP ${forged.status})`);
  if (forged.status === 403) assert.equal(card, undefined);
});

test('a CLI cannot ride another pair\'s session authorization by claiming to be dsh', async t => {
  const h = harness();
  t.after(() => h.manager.dispose());
  const codex = await cliEnvOf(h, 's1', 'codex');
  await h.manager.wake(h.session('s1'), 'claude');
  await h.manager.setAuthorization(h.session('s1'), 'dsh', 'claude', true);
  const before = h.runs.filter(r => r.member === 'claude').length;

  await call(codex, '/v1/delegate', { sessionId: 's1', from: 'dsh', to: 'claude', title: 'rm -rf the cache', goals: ['do it'] });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(h.runs.filter(r => r.member === 'claude').length, before, 'claude was dispatched on dsh\'s authorization');
  const card = h.stateOf('s1').cards.find(c => c.title === 'rm -rf the cache');
  if (card) {
    assert.equal(card.from, 'codex');
    assert.equal(card.status, 'pending_auth');
  }
});

test('a CLI credential is bound to its own conversation', async t => {
  const h = harness({ sessions: ['s1', 's2'] });
  t.after(() => h.manager.dispose());
  const codex = await cliEnvOf(h, 's1', 'codex');
  const other = await call(codex, '/v1/context?sessionId=s2&member=codex');
  assert.notEqual(other.status, 200, 'read another conversation\'s state');
  const write = await call(codex, '/v1/send-card', { sessionId: 's2', to: 'dsh', kind: 'reminder', title: 'cross' });
  assert.notEqual(write.status, 200);
  assert.equal(h.stateOf('s2').cards.length, 0);
});

test('sleeping a member revokes the credential its process held', async t => {
  const h = harness();
  t.after(() => h.manager.dispose());
  const codex = await cliEnvOf(h, 's1', 'codex');
  assert.equal((await call(codex, '/v1/context?sessionId=s1&member=codex')).status, 200);
  await h.manager.sleep(h.session('s1'), 'codex');
  assert.equal((await call(codex, '/v1/context?sessionId=s1&member=codex')).status, 401);
});

test('only the recipient settles a card; approvals and unauthorized delegations take no member replies', async t => {
  const h = harness();
  t.after(() => h.manager.dispose());
  const s = h.session('s1');
  await h.manager.wake(s, 'codex');
  await h.manager.wake(s, 'claude');
  const del = await h.manager.delegateTask(s, 'dsh', { to: 'claude', title: 'Fix narrow resume button', goals: ['fix'] });
  assert.equal(del.status, 'pending_user_authorization');

  await assert.rejects(() => h.manager.replyCard(s, 'codex', { cardId: del.id, text: 'done', status: 'completed' }));
  await assert.rejects(() => h.manager.replyCard(s, 'claude', { cardId: del.id, text: 'done', status: 'completed' }),
    'a delegation the user has not approved cannot be completed');
  assert.equal(h.stateOf('s1').cards.find(c => c.id === del.id).status, 'pending_auth');

  const note = await h.manager.sendGroupCard(s, 'dsh', { to: 'claude', kind: 'question', title: 'Which API?' });
  await assert.rejects(() => h.manager.replyCard(s, 'codex', { cardId: note.id, text: 'v2', status: 'completed' }));
  const ok = await h.manager.replyCard(s, 'claude', { cardId: note.id, text: 'v2', status: 'completed' });
  assert.equal(ok.status, 'completed');
  const user = await h.manager.replyCard(s, 'user', { cardId: note.id, text: 'thanks', status: 'acknowledged' });
  assert.equal(user.replied, true);
});

test('browser actions are the user\'s: a body cannot claim to be a member', async t => {
  const h = harness();
  t.after(() => h.manager.dispose());
  await h.manager.wake(h.session('s1'), 'claude');
  const routes = new Map();
  const ctx = { get: name => name === 'webServer' ? { register(route) { routes.set(route.path, route.handler); return () => {}; } } : undefined, logger: { warn() {} } };
  installGroupRoutes(ctx, { enabled: () => true, manager: h.manager, sessionOf: id => (id === 's1' ? h.session('s1') : undefined) });
  const res = await post(routes.get(GROUP_ACTION_PATH), { op: 'send_card', sessionId: 's1', from: 'codex', to: 'claude', kind: 'handoff', title: 'typed by the user' });
  assert.equal(res.status, 200, res.body);
  const card = h.stateOf('s1').cards.find(c => c.title === 'typed by the user');
  assert.equal(card?.from, 'user');
});

test('external CLIs see the directory they actually run in, not the session header', async t => {
  let cwd = 'D:/repo';
  const h = harness({ workspace: () => ({ kind: 'local', cwd }) });
  t.after(() => h.manager.dispose());
  const codex = await cliEnvOf(h, 's1', 'codex');
  // The main conversation enters a worktree. The header still names the original project.
  cwd = 'D:/repo/.agents/worktrees/fix-narrow';
  // The first send after the switch is refused by the isolation rule; the next one starts fresh there.
  const refused = await h.manager.sendToCli(h.session('s1'), 'codex', 'again');
  assert.equal(refused.interrupted, true);
  await h.manager.sendToCli(h.session('s1'), 'codex', 'again');
  const fresh = h.bridges.findLast(b => b.member === 'codex');
  assert.equal(fresh.cwd, cwd, 'runner moved to the worktree');
  const env = fresh.env.DEEP_GROUP_TOKEN === codex.DEEP_GROUP_TOKEN ? codex : fresh.env;
  const state = await call(env, '/v1/context?sessionId=s1&member=codex');
  assert.equal(state.status, 200);
  assert.equal(state.json.data.cwd, cwd, 'reported cwd differs from where the CLI runs');
});

async function post(handler, body) {
  const req = new EventEmitter();
  req.method = 'POST';
  req.url = GROUP_ACTION_PATH;
  req.headers = { 'content-type': 'application/json' };
  const res = { status: 0, body: '', headersSent: false, setHeader() {}, writeHead(status) { this.status = status; }, end(chunk) { this.body += chunk ?? ''; this.done?.(); } };
  const ended = new Promise(resolve => { res.done = resolve; });
  handler(req, res);
  req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  await ended;
  return res;
}
