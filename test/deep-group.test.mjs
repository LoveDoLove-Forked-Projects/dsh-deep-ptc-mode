import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer from 'react-test-renderer';

import { detectCli, detectClis } from '../lib/group/cli-detect.mjs';
import {
  GROUP_EVENT,
  blankGroup,
  foldGroup,
  groupContextText,
  groupRecords,
  groupView,
  inboxCardsFor,
  pairKey,
} from '../lib/group/group-state.mjs';
import { readDeepPtcSnapshot, startGroupBridge } from '../lib/group/group-bridge.mjs';
import { MCP_TOOLS, handleMcpMessage } from '../lib/group/mcp-server.mjs';
import { createAntigravityRunner, createClaudeRunner, createCodexRunner } from '../lib/group/cli-runners.mjs';
import { createGroupManager } from '../lib/group/group-manager.mjs';
import { createGroupUi } from '../src/client/group-ui.js';

// ---------------------------------------------------------------------------------------------------
// 1. CLI detection
// ---------------------------------------------------------------------------------------------------

test('detectClis finds installed codex/claude/agy and distinguishes Antigravity GUI exe', () => {
  const files = new Set([
    'C:\\Users\\u\\.local\\bin\\claude.exe',
    'C:\\Users\\u\\.dsh\\profiles\\desktop\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe',
    'C:\\Users\\u\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe',
  ]);
  const exists = p => files.has(p);
  const where = name => name === 'antigravity'
    ? ['C:\\Users\\u\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe']
    : name === 'claude' ? ['C:\\Users\\u\\.local\\bin\\claude.exe'] : [];

  const noProbes = { windowsPathDirs: () => [], macPathDirs: () => [], msixCodexPath: () => '', npmGlobalRoot: () => '' };
  const list = detectClis({
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
    exists,
    where,
    probes: noProbes,
  });
  const byId = Object.fromEntries(list.map(row => [row.id, row]));
  assert.equal(byId.codex.available, true);
  assert.equal(byId.codex.source, 'dsh-profile');
  assert.equal(byId.claude.available, true);
  assert.equal(byId.antigravity.available, false);
  assert.equal(byId.antigravity.appOnly, true);

  const customAgy = detectCli('antigravity', {
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: { DEEP_GROUP_ANTIGRAVITY_PATH: 'C:\\tools\\agy.exe' },
    exists: p => p === 'C:\\tools\\agy.exe',
    where: () => [],
    probes: noProbes,
  });
  assert.equal(customAgy.available, true);
  assert.equal(customAgy.appOnly, false);
  assert.equal(customAgy.source, 'env');
});

// ---------------------------------------------------------------------------------------------------
// 2. State folding, inline card routing, and context text
// ---------------------------------------------------------------------------------------------------

test('foldGroup tracks awake members, inline inter-agent cards, authorizations, and context text', () => {
  let state = blankGroup();
  let seq = 1;
  const apply = data => { state = foldGroup(state, { type: GROUP_EVENT, seq: seq++, data }); };

  apply(groupRecords.wake('codex', '/usr/bin/codex'));
  apply(groupRecords.wake('claude', '/usr/bin/claude'));
  assert.deepEqual(groupView(state).awake, ['codex', 'claude']);

  apply(groupRecords.addCard({
    id: 'gc-1',
    kind: 'bug_report',
    from: 'claude',
    to: 'dsh',
    title: 'Race in SSE reconnect',
    summary: 'Duplicate listeners on reconnect',
    severity: 'high',
    repro: 'Disconnect network twice',
  }));
  // Claude's thread gets the inline card reference.
  assert.equal(state.threads.claude.length, 1);
  assert.equal(state.threads.claude[0].role, 'card');
  assert.equal(state.threads.claude[0].cardId, 'gc-1');
  // DSH inbox sees the bug report card.
  assert.equal(inboxCardsFor(state, 'dsh').length, 1);

  apply(groupRecords.setAuth('claude', 'codex', true));
  assert.ok(state.authorizations[pairKey('claude', 'codex')]);

  const text = groupContextText(state);
  assert.doesNotMatch(text, /Active peer CLIs:|claude → codex/u, 'other statuses and delegations are on demand');
  assert.match(text, /Race in SSE reconnect/u);

  apply(groupRecords.updateCard('gc-1', { status: 'completed', reply: { from: 'dsh', text: 'Fixed in commit abc' } }));
  assert.equal(inboxCardsFor(state, 'dsh').length, 0);
  assert.equal(state.cards[0].replies.length, 1);

  apply(groupRecords.sleep('claude'));
  assert.deepEqual(groupView(state).awake, ['codex']);
});

// ---------------------------------------------------------------------------------------------------
// 3. Authenticated loopback HTTP bridge + MCP server JSON-RPC
// ---------------------------------------------------------------------------------------------------

test('startGroupBridge enforces bearer auth and mcp-server proxies all 6 tools', async () => {
  const calls = [];
  const bridge = await startGroupBridge({
    readState: async arg => { calls.push(['readState', arg]); return { sessionId: arg.sessionId, member: arg.member, taskText: 'G1: Ship Deep Group' }; },
    listCards: async arg => { calls.push(['listCards', arg]); return { cards: [] }; },
    postCard: async arg => { calls.push(['postCard', arg]); return { id: 'gc-ui', status: 'posted' }; },
    sendCard: async arg => { calls.push(['sendCard', arg]); return { id: 'gc-bug', status: 'sent', autoWoke: true }; },
    delegateTask: async arg => { calls.push(['delegateTask', arg]); return { id: 'gc-del', status: 'pending_user_authorization' }; },
    replyCard: async arg => { calls.push(['replyCard', arg]); return { id: arg.cardId, status: 'completed', replied: true }; },
  });
  try {
    // Reject missing/invalid token.
    const unauth = await fetch(`${bridge.url}/v1/context?sessionId=s1&member=codex`);
    assert.equal(unauth.status, 401);

    // Credentials are per member and conversation (no process-wide token).
    const cfg = { url: bridge.url, token: bridge.issue('s1', 'codex'), sessionId: 's1', member: 'codex' };
    const init = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, cfg);
    assert.equal(init.result.serverInfo.name, 'deep-group-mcp');

    const listed = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, cfg);
    assert.equal(listed.result.tools.length, MCP_TOOLS.length);

    const readRes = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'deep_group_read_state', arguments: {} } }, cfg);
    assert.equal(readRes.result.isError, false);
    assert.match(readRes.result.content[0].text, /Ship Deep Group/u);

    const bugRes = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'deep_group_send_card', arguments: { to: 'dsh', kind: 'bug_report', title: 'Null ref', summary: 'boom' } },
    }, cfg);
    assert.equal(bugRes.result.isError, false);
    assert.match(bugRes.result.content[0].text, /gc-bug/u);

    const delRes = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'deep_group_delegate_task', arguments: { to: 'claude', title: 'Audit UI', goals: ['Check contrast'] } },
    }, cfg);
    assert.equal(delRes.result.isError, false);
    assert.match(delRes.result.content[0].text, /pending_user_authorization/u);

    const replyRes = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'deep_group_reply_card', arguments: { cardId: 'gc-bug', text: 'Patched', status: 'completed' } },
    }, cfg);
    assert.equal(replyRes.result.isError, false);
    assert.equal(calls.length, 4);
    assert.ok(calls.every(([, arg]) => arg.sessionId === 's1' && arg.member === 'codex'), 'the bridge passes the credential holder');
  } finally {
    await bridge.close();
  }
});

// ---------------------------------------------------------------------------------------------------
// 4. Persistent CLI runners (Codex app-server multi-turn, Claude stream-json + --resume, Antigravity)
// ---------------------------------------------------------------------------------------------------

function fakeChildProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    child.emit('exit', 0, 'SIGTERM');
  };
  return child;
}

test('Codex runner keeps persistent app-server thread across turns and injects MCP overrides', async () => {
  let spawnedArgs = [];
  const child = fakeChildProcess();
  let turnCounter = 0;
  let inBuf = '';
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', chunk => {
    inBuf += chunk;
    let nl;
    while ((nl = inBuf.indexOf('\n')) >= 0) {
      const line = inBuf.slice(0, nl).trim();
      inBuf = inBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-test' } }) + '\n');
      } else if (msg.method === 'thread/start') {
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-42' } } }) + '\n');
      } else if (msg.method === 'turn/start') {
        turnCounter += 1;
        const turnId = `turn-${turnCounter}`;
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: turnId } } }) + '\n');
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: `Reply ${turnCounter}: ` } }) + '\n');
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { delta: 'ok' } }) + '\n');
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'final_answer', text: `Reply ${turnCounter}: ok` } } }) + '\n');
        child.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } }) + '\n');
      }
    }
  });

  let spawnCount = 0;
  const runner = createCodexRunner({
    cli: { path: '/fake/codex', transport: 'binary' },
    cwd: process.cwd(),
    sessionId: 'sess-1',
    bridge: { url: 'http://127.0.0.1:9999', token: 'tok' },
    spawn: (_cmd, args) => { spawnCount += 1; spawnedArgs = args; return child; },
  });

  const deltas = [];
  const r1 = await runner.send('Hello Codex', { onDelta: d => deltas.push(d) });
  const r2 = await runner.send('Follow up');
  assert.equal(spawnCount, 1);
  assert.equal(r1.nativeSessionId, 'thr-42');
  assert.equal(r1.text, 'Reply 1: ok');
  assert.equal(r2.text, 'Reply 2: ok');
  assert.deepEqual(deltas, ['Reply 1: ', 'ok']);
  assert.ok(spawnedArgs.some(a => a.includes('mcp_servers.deep_group.command=')));
  runner.stop();
});

test('Claude runner captures session_id on turn 1 and passes --resume on turn 2', async () => {
  const calls = [];
  const runner = createClaudeRunner({
    cli: { path: '/fake/claude', transport: 'binary' },
    cwd: process.cwd(),
    sessionId: 'sess-1',
    bridge: { url: 'http://127.0.0.1:9999', token: 'tok' },
    spawn: (_cmd, args) => {
      calls.push([...args]);
      const child = fakeChildProcess();
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-sess-77' }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `Turn ${calls.length}` }] } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'result', session_id: 'claude-sess-77', result: `Turn ${calls.length}` }) + '\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    },
  });

  const r1 = await runner.send('First');
  const r2 = await runner.send('Second');
  assert.equal(r1.nativeSessionId, 'claude-sess-77');
  assert.equal(r1.text, 'Turn 1');
  assert.equal(r2.text, 'Turn 2');
  assert.ok(calls[0].includes('--mcp-config'));
  assert.ok(calls[0].includes('--append-system-prompt'));
  assert.ok(!calls[0].includes('--resume'));
  assert.ok(calls[1].includes('--resume'));
  assert.equal(calls[1][calls[1].indexOf('--resume') + 1], 'claude-sess-77');
  runner.stop();
});

test('Antigravity runner streams text and resumes reported session id', async () => {
  const calls = [];
  const runner = createAntigravityRunner({
    cli: { path: '/fake/agy', transport: 'binary' },
    cwd: process.cwd(),
    sessionId: 'sess-1',
    bridge: { url: 'http://127.0.0.1:9999', token: 'tok' },
    spawn: (_cmd, args) => {
      calls.push([...args]);
      const child = fakeChildProcess();
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ sessionId: 'agy-9', delta: 'Hi from AGY' }) + '\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    },
  });
  const r1 = await runner.send('Ping');
  const r2 = await runner.send('Pong');
  assert.equal(r1.nativeSessionId, 'agy-9');
  assert.equal(r1.text, 'Hi from AGY');
  assert.equal(r2.text, 'Hi from AGY');
  assert.ok(calls[1].includes('--resume'));
  assert.ok(calls[0].some(arg => arg.startsWith('--print=')), 'prompt is attached to --print');
  assert.ok(calls[0].includes('--mode'), 'headless tool auto-approval via --mode');
  assert.ok(!calls[0].includes('--mcp-config'), 'agy has no --mcp-config flag');
  runner.stop();
});

test('Antigravity legacy messages produce text, never raw event JSON', async t => {
  const runner = createAntigravityRunner({cli:{path:'/fake/agy',transport:'binary'},cwd:process.cwd(),
    sessionId:'legacy',bridge:{url:'http://127.0.0.1:1',token:'test'},spawn() {
      const child = fakeChildProcess();
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ message:{ content:[{type:'text',text:'ready'}] }, internal:'hidden' }) + '\n');
        child.emit('exit',0);
      });
      return child;
    }});
  t.after(() => runner.stop());
  assert.equal((await runner.send('test')).text,'ready');
});

for (const create of [createClaudeRunner,createAntigravityRunner]) {
  test(create.name + ' does not promote a failed turn with partial output to success', async t => {
    const runner=create({cli:{path:'/fake/cli',transport:'binary'},cwd:process.cwd(),
      sessionId:'error',bridge:{url:'http://127.0.0.1:1',token:'test'},spawn() {
        const child=fakeChildProcess();
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ type:'result', result:'partial reply', is_error:true }) + '\n');
          child.emit('exit',0);
        });
        return child;
      }});
    t.after(() => runner.stop());
    await assert.rejects(runner.send('test'));
  });
}

test('Antigravity runner parses agy 1.5 stream-json (init / step_update.text_delta / result.response)', async () => {
  const runner = createAntigravityRunner({
    cli: { path: '/fake/agy', transport: 'binary' },
    cwd: process.cwd(), sessionId: 'sess-agy', bridge: { url: 'http://127.0.0.1:9999', token: 'tok' },
    spawn: () => {
      const child = fakeChildProcess();
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-7', init: {} }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-7', step_type: 'agent_response', text_delta: 'OK' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-7', status: 'SUCCESS', response: 'OK\n' } }) + '\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    },
  });
  const r = await runner.send('Ping');
  assert.equal(r.nativeSessionId, 'conv-7');
  assert.equal(r.text, 'OK');
  runner.stop();
});

// ---------------------------------------------------------------------------------------------------
// 5. Manager: user-authorized delegation (once vs session auto-allow) & high-priority card auto-wake
// ---------------------------------------------------------------------------------------------------

test('only an explicit user report can wake a peer; Leader delegation honors once vs session', async () => {
  let state = blankGroup();
  let seq = 1;
  const session = { id: 'sess-main', cwd: process.cwd(), header: { agentPreset: 'deep-ptc', cwd: process.cwd() } };
  const steered = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: name => name === 'agents' ? { get: id => id === session.id ? { session, steer: msg => steered.push(msg) } : undefined } : undefined,
  };
  const store = {
    read: () => state,
    append: async (_sess, data) => { state = foldGroup(state, { type: GROUP_EVENT, seq: seq++, data }); },
  };
  const cliInvocations = [];
  const manager = createGroupManager({
    ctx,
    store,
    team: { service: { authority: () => ({}), stateOf: () => ({ leader: 'claude', leaderRev: 1 }) } },
    detect: () => [
      { id: 'codex', name: 'Codex', available: true, appOnly: false, path: '/fake/codex', transport: 'binary', source: 'path', note: '' },
      { id: 'claude', name: 'Claude Code', available: true, appOnly: false, path: '/fake/claude', transport: 'binary', source: 'path', note: '' },
      { id: 'antigravity', name: 'Antigravity', available: false, appOnly: false, path: '', transport: '', source: '', note: '' },
    ],
    startBridge: async () => ({ url: 'http://127.0.0.1:1234', token: 'tok', close: async () => {} }),
    runnerFactory: member => ({
      id: member,
      async send(text, { onDelta } = {}) {
        cliInvocations.push({ member, text });
        onDelta?.('working', 'working');
        return { text: `${member} handled`, nativeSessionId: `${member}-1`, tools: [] };
      },
      interrupt() {},
      stop() {},
    }),
  });

  try {
    await manager.wake(session, 'codex');
    await manager.wake(session, 'claude');

    // 1. Reminder card (normal priority): does NOT auto-wake idle codex.
    const rem = await manager.sendGroupCard(session, 'claude', {
      to: 'codex', kind: 'reminder', title: 'Check types', summary: 'Run tsc before merge',
    });
    assert.equal(rem.autoWoke, false);
    assert.equal(cliInvocations.length, 0);

    // 2. Priority cannot give an agent permission to start another.
    const bug = await manager.sendGroupCard(session, 'claude', {
      to: 'codex', kind: 'bug_report', title: 'Crash on null', severity: 'high', repro: 'Pass null',
    });
    assert.equal(bug.autoWoke, false);
    assert.equal(cliInvocations.length, 0);
    const manual = await manager.sendGroupCard(session, 'user', {
      to: 'codex', kind: 'bug_report', title: 'Crash on null', severity: 'high', repro: 'Pass null',
    });
    assert.equal(manual.autoWoke, true);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(cliInvocations.length, 1);
    assert.equal(cliInvocations[0].member, 'codex');
    assert.match(cliInvocations[0].text, /Crash on null/u);

    // 3. First delegation claude -> codex requires user authorization.
    const d1 = await manager.delegateTask(session, 'claude', {
      to: 'codex', title: 'Fix null crash', goals: ['Add null guard'], acceptance: ['Tests pass'],
    });
    assert.equal(d1.status, 'pending_user_authorization');
    assert.equal(cliInvocations.length, 1);

    // Approve ONCE -> dispatches to codex, does NOT create session rule.
    await manager.decideDelegation(session, d1.id, 'once');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(cliInvocations.length, 2);
    assert.equal(state.authorizations[pairKey('claude', 'codex')], undefined);

    // 4. Second delegation claude -> codex still requires auth; user approves for SESSION.
    const d2 = await manager.delegateTask(session, 'claude', {
      to: 'codex', title: 'Add regression test', goals: ['Write unit test'],
    });
    assert.equal(d2.status, 'pending_user_authorization');
    await manager.decideDelegation(session, d2.id, 'session');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(cliInvocations.length, 3);
    assert.ok(state.authorizations[pairKey('claude', 'codex')]);

    // 5. Third delegation claude -> codex dispatches IMMEDIATELY under session auto-allow!
    const d3 = await manager.delegateTask(session, 'claude', {
      to: 'codex', title: 'Update docs', goals: ['Document edge case'],
    });
    assert.equal(d3.status, 'dispatched');
    assert.equal(d3.authorizedBy, 'session');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(cliInvocations.length, 4);

    // 6. Snapshot delta tracks seen inbox cards.
    const snap1 = readDeepPtcSnapshot(ctx, session, state, 'codex', {});
    assert.ok(snap1.full.group.members.some(m => m.id === 'codex' && m.awake));
    const snap2 = readDeepPtcSnapshot(ctx, session, state, 'codex', snap1.cursor);
    assert.equal(snap2.changed.inbox, false);
  } finally {
    await manager.dispose();
  }
});

// ---------------------------------------------------------------------------------------------------
// 6. Client UI rendering (DeepGroupHeaderButton + GroupChatView)
// ---------------------------------------------------------------------------------------------------

test('DeepGroupHeaderButton and GroupChatView render header, popover CLIs, and delegation approval cards', () => {
  const h = React.createElement;
  const t = key => key;
  const tf = (_t, key, values) => `${key}:${JSON.stringify(values)}`;
  const { DeepGroupHeaderButton, GroupChatView, GROUP_STORE } = createGroupUi({
    React,
    h,
    ReactDOM: undefined,
    tf,
    projectionValue: (fn, key) => fn?.(key),
    useFeatures: () => ({ effective: () => true }),
    openTab: async () => true,
  });

  const groupProj = {
    v: 1,
    seq: 4,
    awake: ['codex'],
    pendingAuth: 1,
    members: { codex: { id: 'codex', awake: true, status: 'idle', nativeSessionId: 'thr-12345678' } },
    threads: {
      codex: [
        { id: 'gm-1', role: 'user', from: 'user', to: 'codex', text: 'Inspect bug' },
        { id: 'gm-2', role: 'assistant', from: 'codex', to: 'user', text: 'Found it', tools: ['deep_group_read_state'] },
        { id: 'gm-card-gc-1', role: 'card', cardId: 'gc-1' },
      ],
    },
    cards: [
      {
        id: 'gc-1',
        kind: 'task_delegation',
        from: 'codex',
        to: 'claude',
        tone: 'warn',
        title: 'Write UI fix',
        summary: 'Update popover width',
        items: [{ section: 'G', text: 'Keep width 360px' }],
        status: 'pending_auth',
        replies: [],
      },
    ],
    authorizations: {},
  };
  GROUP_STORE.setClis([
    { id: 'codex', name: 'Codex', available: true, appOnly: false, path: '/bin/codex' },
    { id: 'claude', name: 'Claude Code', available: true, appOnly: false, path: '/bin/claude' },
    { id: 'antigravity', name: 'Antigravity', available: false, appOnly: true, path: '' },
  ]);
  const useProjection = key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcGroup' ? groupProj : undefined;

  let headerTree;
  TestRenderer.act(() => {
    headerTree = TestRenderer.create(h(DeepGroupHeaderButton, { sessionId: 's-ui', useProjection, form: undefined, t }));
  });
  const trigger = headerTree.root.findByProps({ className: 'dpt-dg-trigger' });
  assert.ok(trigger);
  // Open popover and verify CLI list + approval buttons appear.
  TestRenderer.act(() => { trigger.props.onClick(); });
  const text = JSON.stringify(headerTree.toJSON());
  assert.match(text, /Codex/u);
  assert.match(text, /Claude Code/u);
  assert.match(text, /groupApproveOnce/u);
  assert.match(text, /groupApproveSession/u);
  headerTree.unmount();

  let chatTree;
  TestRenderer.act(() => {
    chatTree = TestRenderer.create(h(GroupChatView, { member: 'codex', sessionId: 's-ui', useProjection, t }));
  });
  const chatJson = JSON.stringify(chatTree.toJSON());
  assert.match(chatJson, /Inspect bug/u);
  assert.match(chatJson, /Found it/u);
  assert.match(chatJson, /Write UI fix/u);
  assert.match(chatJson, /deep_group_read_state/u);
  chatTree.unmount();
});

test('built lib/client.js registers Deep Group header slot without error', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const slots = [];
  const done = () => {};
  const slotApi = {
    inject: (_name, fn) => { const d = fn(); return typeof d === 'function' ? d : done; },
    register: spec => { slots.push(spec); return done; },
  };
  let plugin;
  const sandbox = {
    window: { __ModuleLoader__: { load: ({ factory }) => { plugin = factory(name => {
      if (name === 'react') return React;
      throw new Error(`no ${name}`);
    }); } } },
    console: { log: done, warn: done, error: done },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  const ctx = {
    slots: slotApi,
    locale: { bind: () => k => k, register: () => done, subscribe: () => done, getSnapshot: () => ({ revision: 0 }) },
    configForms: { get: () => ({ getSnapshot: () => ({ status: 'unavailable' }), subscribe: () => done }), whileServed: (_n, fn) => fn() },
    effect: fn => { try { return fn() ?? done; } catch { return done; } },
    inject: () => {},
  };
  plugin.apply(ctx);
  assert.ok(slots.some(s => s.name === 'conversation.session.header.actions' && s.id === 'deep-ptc-group'));
  assert.ok(slots.some(s => s.name === 'conversation.chat.commandview' && s.key === 'deep-ptc-group'));
});
