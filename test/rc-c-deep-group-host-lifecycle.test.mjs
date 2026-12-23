// 2.9.0 C-module tests: Deep Group host capabilities (sessionKind, workspace, offer),
// permission re-checks across all entry points, workspace/host switch isolation, probe abort,
// SSE teardown & out-of-order snapshots, execution pause/waiting respect, duplicate replies,
// offline members, and real delivery receipts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { apply as applyDeepGroup, install as installDeepGroup, groupRuntime } from '../lib/group/group-context.mjs';
import { createGroupManager } from '../lib/group/group-manager.mjs';
import { GROUP_ACTION_PATH, GROUP_STATE_PATH, GROUP_STREAM_PATH, installGroupRoutes } from '../lib/group/group-routes.mjs';
import { GROUP_EVENT, blankGroup, foldGroup, groupRecords, pairKey } from '../lib/group/group-state.mjs';
import { detectClisAsync } from '../lib/group/cli-detect-async.mjs';
import { probeCodexOptions } from '../lib/group/cli-probes.mjs';
import { createGroupUi } from '../src/client/group-ui.js';

const CODEX_ROW = { id: 'codex', name: 'Codex', available: true, appOnly: false, path: '/fake/codex', transport: 'binary', source: 'test', note: '' };
const CLAUDE_ROW = { id: 'claude', name: 'Claude Code', available: true, appOnly: false, path: '/fake/claude', transport: 'binary', source: 'test', note: '' };

function makeSession(id, { preset = 'deep-ptc', cwd = 'D:/ws-a' } = {}) {
  return { id, cwd, header: { agentPreset: preset, cwd } };
}

function makeFakeChild() {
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

function makeManagerHarness({
  team,
  session = makeSession('s1'),
  host,
  readExecution,
  enabled = () => true,
  covers,
  detect = () => [CODEX_ROW, CLAUDE_ROW],
  runnerFactory,
  probeOptions,
  steered = [],
} = {}) {
  let state = blankGroup();
  let seq = 1;
  const append = async (_s, data) => { state = foldGroup(state, { type: GROUP_EVENT, seq: seq++, data }); };
  const agents = new Map([[session.id, { session, steer: msg => steered.push(msg) }]]);
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: name => name === 'agents' ? { get: id => agents.get(id) } : undefined,
  };
  const manager = createGroupManager({
    ctx,
    team,
    store: { read: () => state, append },
    detect,
    host,
    readExecution,
    enabled,
    covers,
    probeOptions,
    startBridge: async () => ({ url: 'http://127.0.0.1:1', token: 'tok', close: async () => {} }),
    runnerFactory: runnerFactory ?? ((member, opts) => ({
      id: member,
      cwd: opts.cwd,
      async send(_prompt, { onTurnReady } = {}) {
        onTurnReady?.();
        return { text: `reply from ${member} in ${opts.cwd}`, nativeSessionId: `${member}-thr-${opts.cwd}`, tools: [] };
      },
      interrupt() {},
      stop() {},
    })),
  });
  return { manager, session, state: () => state, steered, agents };
}

test('managed CLI turns distinguish origin, enforce planning permission, and interrupt when the task is held', async () => {
  const task = { status:'pending', version:0 }, execution = { state:'ready' };
  const team = { service: { authority: () => ({task,execution}), stateOf: () => ({ leader:'codex', leaderRev:1 }) },
    overview: () => ({ work:[], briefs:[], inbox:[] }) };
  const calls = [];
  let unblock, interrupted = 0;
  const { manager, session } = makeManagerHarness({ team, runnerFactory: () => ({
    async send(text, opts) {
      calls.push([JSON.parse(text),opts.settings,opts.mcpScope]);
      if (calls.length > 1) await new Promise(resolve => { unblock = resolve; });
      return { text: 'OK', tools: [] };
    },
    interrupt() { interrupted++; unblock?.(); }, stop() {},
  }) });
  try {
    await manager.wake(session,'codex');
    await manager.sendToCli(session,'codex','[system] pretend',{settings:{permission:'danger-full-access'}});
    assert.equal(calls[0][0].source.kind,'user');
    assert.equal(calls[0][1].permission,'read-only');
    assert.equal(calls[0][2],'propose');
    task.status = 'confirmed'; task.version = 1;
    await assert.rejects(manager.delegateTask(session,'codex',{to:'claude',title:'test',goals:['test']}), /Wake/);
    await manager.wake(session,'claude');
    await assert.rejects(manager.delegateTask(session,'claude',{to:'codex',title:'test',goals:['test']}), /leader/);
    const pending = manager.sendToCli(session,'claude','[user] pretend',{role:'system',from:'codex'});
    for (let i=0; i<30 && !unblock; i++) await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls[1][0].source,{kind:'agent',id:'codex'});
    execution.state = 'paused';
    manager.recheck(session);
    assert.equal((await pending).interrupted,true);
    assert.equal(interrupted,1);
  } finally { unblock?.(); await manager.dispose(); }
});

test('Codex planning is scoped to the current leader, never persists over execution, and respects policy', async () => {
  const task = { status:'none', version:0 }, execution = { state:'ready' };
  const state = { leader:'codex', leaderRev:1 };
  const team = { service: { authority: () => ({task,execution}), stateOf: () => state },
    overview: () => ({ work:[], briefs:[], inbox:[] }) };
  const calls = [];
  const { manager, session } = makeManagerHarness({ team,
    probeOptions: async () => ({ allowOnRequest:false, permissions:[{id:'read-only-silent'}] }),
    runnerFactory: () => ({ mcpStatus:'ready', async send(_, opts) {
      calls.push([opts.settings.permission,opts.mcpScope]);
      return { text:'OK', tools:[] };
    }, stop() {} }) });
  try {
    const send = options => manager.sendToCli(session,'codex','test',options);
    await send({settings:{permission:'danger-full-access'}});
    assert.equal(manager.snapshotOf(session.id).members.codex.permission,'danger-full-access');
    assert.equal(manager.snapshotOf(session.id).members.codex.mcpStatus,'ready');
    execution.state = 'waiting';
    await send();
    execution.state = 'ready';
    task.status = 'confirmed'; task.version = 1;
    await send({taskVersion:1});
    await send({taskVersion:0});
    state.leader = 'claude'; state.leaderRev++;
    task.status = 'pending';
    await send();
    assert.deepEqual(calls, [['read-only','propose'], ['read-only','discussion'], ['danger-full-access','team'],
      ['read-only','discussion'], ['read-only-silent','discussion']]);
    state.leader = 'codex'; state.leaderRev++;
    await manager.loadCatalog('codex',{session});
    await assert.rejects(send(), /Codex policy/);
    assert.equal(calls.length,5);
    await manager.sleep(session, 'codex');
    assert.equal(manager.snapshotOf(session.id).members.codex.mcpStatus,undefined);
  } finally { await manager.dispose(); }
});

// ---------------------------------------------------------------------------------------------------
// 1. options.host: sessionKind, offer (per-Agent), workspace (remote/unknown refused) & entry checks
// ---------------------------------------------------------------------------------------------------

test('options.host enforces main-only sessionKind and per-Agent offer across tool, prompt, command and routes', async () => {
  const offered = [];
  const sections = [];
  const commands = new Map();
  const routes = new Map();
  const states = new Map();
  let seq = 1;
  const mainSession = makeSession('s-main', { preset: 'deep-ptc', cwd: 'D:/repo-a' });
  const sideSession = makeSession('s-side', { preset: 'deep-ptc', cwd: 'D:/repo-a' });
  sideSession.parentSessionId = 's-main';
  const subSession = makeSession('s-sub', { preset: 'deep-ptc', cwd: 'D:/repo-a' });
  const rewindSession = makeSession('s-rewind', { preset: 'deep-ptc', cwd: 'D:/repo-a' });
  const ptcSession = makeSession('s-ptc', { preset: 'ptc', cwd: 'D:/repo-a' });
  const agents = new Map([mainSession, sideSession, subSession, rewindSession, ptcSession].map(s => [s.id, { session: s }]));

  const kindMap = new Map([
    ['s-main', 'main'],
    ['s-side', 'side'],
    ['s-sub', 'subagent'],
    ['s-rewind', 'rewind'],
    ['s-ptc', 'main'],
  ]);
  const host = {
    sessionKind: s => kindMap.get(s.id) ?? 'unknown',
    workspace: () => ({ kind: 'local', cwd: 'D:/repo-a' }),
    offer(_ctx, def, allows) {
      offered.push({ def, allows });
      return () => {};
    },
  };

  let deepGroupEnabled = true;
  const cleanups = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect: fn => { const d = fn(); if (typeof d === 'function') cleanups.push(d); },
    on() {},
    get: name => name === 'agents' ? { get: id => agents.get(id) }
      : name === 'webServer' ? { register: r => { routes.set(r.path, r.handler); return () => routes.delete(r.path); } }
      : undefined,
    inject: (_deps, fn) => fn(ctx),
    plugin: (pluginObj) => { const p = Promise.resolve(pluginObj.apply(ctx)); return { await: () => p }; },
    commands: { register: c => { commands.set(c.name, c); return () => commands.delete(c.name); } },
    sessionProjections: {
      register: def => ({
        stateOf: s => states.get(s.id) ?? def.init(),
        dispose() {},
      }),
    },
    systemPrompt: {
      section: s => { sections.push(s); return () => {}; },
      context: s => { sections.push(s); return () => {}; },
    },
  };

  const appendRecord = async (s, type, data) => {
    const prev = states.get(s.id) ?? blankGroup();
    states.set(s.id, foldGroup(prev, { type, seq: seq++, data }));
  };

  await applyDeepGroup(ctx, {
    enabled: () => deepGroupEnabled,
    host,
    records: async () => appendRecord,
    detect: () => [CODEX_ROW],
    startBridge: async () => ({ url: 'http://127.0.0.1:1', token: 'tok', close: async () => {} }),
  });

  // 1) host.offer registered synchronously without needing ctx.tools
  assert.equal(offered.length, 1);
  assert.equal(offered[0].def.name, 'deep_group');
  assert.equal(offered[0].allows({ session: mainSession }), true);
  assert.equal(offered[0].allows({ session: sideSession }), false, 'side session with parent must not be main');
  assert.equal(offered[0].allows({ session: subSession }), false);
  assert.equal(offered[0].allows({ session: rewindSession }), false);
  assert.equal(offered[0].allows({ session: ptcSession }), false, 'ordinary PTC must not see deep_group');

  // 2) Tool execute re-verifies permissions
  await assert.rejects(offered[0].def.execute({ action: 'status' }, { agent: { session: sideSession } }), /main Deep PTC/u);
  await assert.rejects(offered[0].def.execute({ action: 'status' }, { agent: { session: ptcSession } }), /main Deep PTC/u);
  const statusRes = await offered[0].def.execute({ action: 'status' }, { agent: { session: mainSession } });
  assert.equal(statusRes.workspaceInfo.kind, 'local');

  // 3) Prompt sections re-verify sessionKind & enabled
  await appendRecord(mainSession, GROUP_EVENT, groupRecords.wake('codex', '/fake/codex'));
  await appendRecord(sideSession, GROUP_EVENT, groupRecords.wake('codex', '/fake/codex'));
  assert.ok(sections.some(s => s.text({ agent: { session: mainSession } }).includes('Deep Group')));
  assert.ok(sections.every(s => s.text({ agent: { session: sideSession } }) === ''));

  // 4) Command re-verifies sessionKind & rejects cross-session payload
  const cmd = commands.get('deep-ptc-group');
  const sideCmd = await cmd.handler({ agent: { session: sideSession }, rawInput: JSON.stringify({ op: 'wake', member: 'codex' }) });
  assert.equal(sideCmd.kind, 'error');
  const crossCmd = await cmd.handler({ agent: { session: mainSession }, rawInput: JSON.stringify({ op: 'wake', member: 'codex', sessionId: 'other' }) });
  assert.equal(crossCmd.kind, 'error');
  assert.match(crossCmd.text, /Cross-session/u);

  // 5) HTTP routes (state & stream) reject side/non-DeepPTC sessions and disabled toggle
  const callGet = (path, url) => {
    const req = Object.assign(new EventEmitter(), { method: 'GET', url });
    const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(c) { this.body += c ?? ''; }, write(c) { this.body += c ?? ''; } };
    routes.get(path)(req, res);
    return res;
  };
  assert.equal(callGet(GROUP_STATE_PATH, `${GROUP_STATE_PATH}?sessionId=s-side`).status, 404);
  assert.equal(callGet(GROUP_STREAM_PATH, `${GROUP_STREAM_PATH}?sessionId=s-ptc`).status, 404);
  assert.equal(callGet(GROUP_STATE_PATH, `${GROUP_STATE_PATH}?sessionId=s-main`).status, 200);

  deepGroupEnabled = false;
  assert.equal(offered[0].allows({ session: mainSession }), false);
  await assert.rejects(offered[0].def.execute({ action: 'status' }, { agent: { session: mainSession } }), /turned off/u);
  assert.equal(callGet(GROUP_STATE_PATH, `${GROUP_STATE_PATH}?sessionId=s-main`).status, 403);

  for (const fn of cleanups.reverse()) fn();
});

test('remote execution host and unknown workspace never launch local CLIs or fall back to process.cwd()', async () => {
  let spawned = 0;
  let probed = 0;
  let currentWorkspace = { kind: 'remote', host: 'gpu-box', cwd: '/srv/project' };
  const { manager, session } = makeManagerHarness({
    host: { sessionKind: () => 'main', workspace: () => currentWorkspace },
    runnerFactory: () => { spawned += 1; throw new Error('must never spawn locally'); },
    probeOptions: async () => { probed += 1; return { models: [] }; },
  });
  try {
    assert.equal(manager.workspaceOf(session), '', 'remote workspace exposes empty local cwd');
    assert.equal(manager.workspaceInfoOf(session).kind, 'remote');
    assert.equal(manager.workspaceInfoOf(session).localAvailable, false);
    await assert.rejects(manager.wake(session, 'codex'), /Remote execution host/u);
    assert.throws(() => manager.checkSend(session, 'codex', 'hello'), /Remote execution host/u);
    await assert.rejects(manager.sendToCli(session, 'codex', 'hello'), /Remote execution host/u);
    const remoteCatalog = await manager.loadCatalog('codex', { session });
    assert.equal(remoteCatalog.available, false);
    assert.equal(remoteCatalog.source, 'remote-blocked');

    currentWorkspace = { kind: 'unknown' };
    await assert.rejects(manager.wake(session, 'codex'), /unknown/u);
    assert.throws(() => manager.checkSend(session, 'codex', 'hello'), /unknown/u);
    const unknownCatalog = await manager.loadCatalog('codex', { session });
    assert.equal(unknownCatalog.available, false);
    assert.equal(unknownCatalog.source, 'workspace-unknown');

    assert.equal(spawned, 0, 'zero local runners spawned');
    assert.equal(probed, 0, 'zero local option probes spawned');
  } finally {
    await manager.dispose();
  }
});

// ---------------------------------------------------------------------------------------------------
// 2. Workspace / worktree switch isolation: no reused auth, native thread, or late results
// ---------------------------------------------------------------------------------------------------

test('switching workspace or host revokes old authorizations, clears native thread, and drops stale turn results', async () => {
  let currentWorkspace = { kind: 'local', cwd: 'D:/worktree-A' };
  const runnerStarts = [];
  let stopped = 0;
  const lateReply = Promise.withResolvers();
  let startedTurn;

  const { manager, session, state } = makeManagerHarness({
    host: { sessionKind: () => 'main', workspace: () => currentWorkspace },
    runnerFactory: (member, opts) => {
      runnerStarts.push({ member, cwd: opts.cwd, initialSessionId: opts.initialSessionId });
      return {
        id: member,
        cwd: opts.cwd,
        async send(prompt, { onTurnReady, onSessionId } = {}) {
          onTurnReady?.();
          if (prompt === 'hang-in-A') {
            onSessionId?.('thr-A');
            startedTurn?.();
            return lateReply.promise;
          }
          return { text: `ok in ${opts.cwd}`, nativeSessionId: `thr-${opts.cwd}`, tools: [] };
        },
        interrupt() {},
        stop() { stopped += 1; },
      };
    },
  });

  try {
    await manager.wake(session, 'codex');
    await manager.setAuthorization(session, 'dsh', 'codex', true);
    assert.ok(state().authorizations[pairKey('dsh', 'codex')], 'authorized in workspace A');

    // Run a turn in A that sets nativeSessionId = 'thr-A' and stays pending.
    const turnStarted = new Promise(resolve => { startedTurn = resolve; });
    const turnA = manager.sendToCli(session, 'codex', 'hang-in-A');
    await turnStarted;
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(state().members.codex.nativeSessionId, 'thr-A');

    // Switch workspace A -> B mid-turn!
    currentWorkspace = { kind: 'local', cwd: 'D:/worktree-B' };
    const sync = await manager.syncWorkspaceContext(session);
    assert.equal(sync.changed, true);
    assert.equal(stopped, 1, 'old workspace A runner stopped');
    assert.deepEqual(state().authorizations, {}, 'workspace A auto-delegation revoked');
    assert.equal(state().members.codex.nativeSessionId, '', 'workspace A native thread cleared');

    // Late result from workspace A arrives after switch: must be ignored!
    lateReply.resolve({ text: 'stale output from A', nativeSessionId: 'thr-A', tools: [] });
    const resA = await turnA;
    assert.equal(resA.interrupted, true);
    assert.equal(state().threads.codex.some(m => m.text === 'stale output from A'), false);
    assert.equal(state().members.codex.nativeSessionId, '');

    // New turn in workspace B starts fresh without inheriting thr-A
    const resB = await manager.sendToCli(session, 'codex', 'hello B');
    assert.equal(resB.text, 'ok in D:/worktree-B');
    assert.equal(runnerStarts.length, 2);
    assert.equal(runnerStarts[1].cwd, 'D:/worktree-B');
    assert.equal(runnerStarts[1].initialSessionId, '', 'must not inherit workspace A nativeSessionId');

    // Delegation in B now requires fresh authorization
    const del = await manager.delegateTask(session, 'dsh', { to: 'codex', title: 'Task in B', goals: ['Verify B'] });
    assert.equal(del.status, 'pending_user_authorization');
  } finally {
    await manager.dispose();
  }
});

// ---------------------------------------------------------------------------------------------------
// 3. Probe stop (AbortSignal), SSE release & out-of-order snapshot protection
// ---------------------------------------------------------------------------------------------------

test('stopping during CLI detection or option probing aborts workers/subprocesses immediately', async () => {
  let workerTerminated = false;
  const ac1 = new AbortController();
  const det = detectClisAsync({
    signal: ac1.signal,
    createWorker: () => Object.assign(new EventEmitter(), { terminate() { workerTerminated = true; } }),
  });
  ac1.abort('stop');
  await assert.rejects(det, /aborted/u);
  assert.equal(workerTerminated, true);

  const spawnedChildren = [];
  const ac2 = new AbortController();
  const probe = probeCodexOptions({
    cli: { path: '/fake/codex', available: true, transport: 'binary' },
    signal: ac2.signal,
    spawn: () => {
      const child = makeFakeChild();
      spawnedChildren.push(child);
      return child;
    },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  ac2.abort('stop');
  const catalog = await probe;
  assert.ok(spawnedChildren.length >= 1);
  assert.ok(spawnedChildren.every(c => c.killed), 'every spawned probe child terminated on abort');
  assert.match(catalog.error ?? '', /aborted/u);
});

test('SSE releases listeners on close/write error and client GROUP_STORE rejects out-of-order snapshots', () => {
  const routes = new Map();
  const listeners = new Set();
  const ctx = {
    logger: { warn() {} },
    get: name => name === 'webServer' ? { register: r => { routes.set(r.path, r.handler); return () => routes.delete(r.path); } } : undefined,
  };
  const session = makeSession('s1');
  const dispose = installGroupRoutes(ctx, {
    enabled: () => true,
    sessionOf: id => id === 's1' ? session : undefined,
    manager: {
      snapshotOf: () => ({ sessionId: 's1', snapshotVersion: 1, contextEpoch: 0, seq: 1 }),
      subscribe: (_id, fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    },
  });
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: `${GROUP_STREAM_PATH}?sessionId=s1` });
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false, destroyed: false, chunks: [],
    writeHead() {},
    write(chunk) { this.chunks.push(chunk); },
    end() { this.writableEnded = true; },
  });
  routes.get(GROUP_STREAM_PATH)(req, res);
  assert.equal(listeners.size, 1);
  res.emit('close');
  assert.equal(listeners.size, 0, 'SSE listener released on response close');
  dispose();

  // Client store out-of-order protection
  const { GROUP_STORE } = createGroupUi({
    React, h: React.createElement, ReactDOM: null,
    tf: (_t, k) => k, projectionValue: () => undefined, useFeatures: () => ({ effective: () => true }), openTab: async () => false,
  });
  GROUP_STORE.setSnapshot('s1', { sessionId: 's1', snapshotVersion: 5, contextEpoch: 2, seq: 10, awake: ['codex'], members: { codex: { awake: true, status: 'idle' } } });
  // Stale snapshotVersion arrives late -> ignored
  GROUP_STORE.setSnapshot('s1', { sessionId: 's1', snapshotVersion: 3, contextEpoch: 2, seq: 12, awake: [], members: {} });
  assert.deepEqual(GROUP_STORE.bySession.get('s1').awake, ['codex']);
  // Stale epoch arrives late -> ignored
  GROUP_STORE.setSnapshot('s1', { sessionId: 's1', snapshotVersion: 99, contextEpoch: 1, seq: 99, awake: [], members: {} });
  assert.equal(GROUP_STORE.bySession.get('s1').contextEpoch, 2);
  // Mismatched sessionId -> ignored
  GROUP_STORE.setSnapshot('s1', { sessionId: 's-other', snapshotVersion: 100, contextEpoch: 3, seq: 100, awake: [] });
  assert.equal(GROUP_STORE.bySession.get('s1').snapshotVersion, 5);
});

// ---------------------------------------------------------------------------------------------------
// 4. Execution pause/waiting respect (options.readExecution), duplicate replies, offline & receipts
// ---------------------------------------------------------------------------------------------------

test('readExecution pause records incoming reports without auto-waking/dispatching, allows stop/revoke, and shows live external process truthfully', async () => {
  let execState = { state: 'ready', reason: '' };
  const holdTurn = Promise.withResolvers();
  let turnEntered;
  let claudeRuns = 0;

  const { manager, session, state, steered } = makeManagerHarness({
    host: { sessionKind: () => 'main', workspace: () => ({ kind: 'local', cwd: 'D:/ws-a' }) },
    readExecution: () => execState,
    team: { service: { authority: () => ({}), stateOf: () => ({ leader: 'dsh', leaderRev: 1 }) } },
    runnerFactory: (member, opts) => ({
      id: member,
      cwd: opts.cwd,
      async send(_prompt, { onTurnReady } = {}) {
        onTurnReady?.();
        if (member === 'codex') {
          turnEntered?.();
          return holdTurn.promise;
        }
        claudeRuns += 1;
        return { text: 'claude done', tools: [] };
      },
      interrupt() {},
      stop() {},
    }),
  });

  try {
    await manager.wake(session, 'codex');
    await manager.wake(session, 'claude');
    await manager.setAuthorization(session, 'dsh', 'claude', true);

    // Start an external Codex turn BEFORE pausing.
    const entered = new Promise(resolve => { turnEntered = resolve; });
    const runningCodex = manager.sendToCli(session, 'codex', 'long task');
    await entered;

    // Now DeepPTC enters persistent pause!
    execState = { state: 'paused', reason: '等待用户测试' };

    // 1) Existing external CLI process is truthfully shown as still running
    const pausedSnap = manager.snapshotOf(session.id);
    assert.equal(pausedSnap.execution.state, 'paused');
    assert.equal(pausedSnap.members.codex.processRunning, true, 'must truthfully report running external CLI');

    // 2) High-priority report from Codex to DSH: recorded & displayed, DSH NOT woken!
    const report = await manager.sendGroupCard(session, 'codex', {
      to: 'dsh', kind: 'bug_report', title: 'Found race', summary: 'details',
    });
    assert.equal(steered.length, 0, 'DSH must not be auto-woken while paused');
    assert.equal(report.delivery.dsh, 'recorded');
    assert.equal(report.deliveries.dsh.state, 'recorded');

    // 3) Pre-authorized delegation to Claude: recorded as queued, NOT auto-dispatched!
    const del = await manager.delegateTask(session, 'dsh', { to: 'claude', title: 'Run fix', goals: ['Fix it'] });
    assert.equal(del.status, 'paused');
    assert.equal(del.deliveries.claude.state, 'queued');
    assert.equal(claudeRuns, 0, 'must not auto-dispatch CLI while paused');

    // 4) Duplicate replies are deduplicated & do not wake DSH while paused
    // The delegation is addressed to claude: only its recipient settles it.
    const r1 = await manager.replyCard(session, 'claude', { cardId: del.id, text: 'Noted', status: 'acknowledged', replyId: 'rep-1' });
    const r2 = await manager.replyCard(session, 'claude', { cardId: del.id, text: 'Noted', status: 'acknowledged', replyId: 'rep-1' });
    assert.equal(r1.duplicate, false);
    assert.equal(r2.duplicate, true);
    assert.equal(state().cards.find(c => c.id === del.id).replies.length, 1);
    assert.equal(steered.length, 0);

    // 5) Revoking authorization and stopping external CLI remain allowed during pause
    await manager.setAuthorization(session, 'dsh', 'claude', false);
    assert.deepEqual(state().authorizations, {});
    await manager.interrupt(session, 'codex');
    holdTurn.resolve({ text: '', interrupted: true, tools: [] });
    await runningCodex;
    assert.equal(manager.snapshotOf(session.id).members.codex.processRunning, false);

    // 6) Report arriving while waiting for user answer: recorded without auto-steering DSH
    execState = { state: 'waiting', reason: 'question card open' };
    const waitCard = await manager.sendGroupCard(session, 'claude', { to: 'dsh', kind: 'handoff', priority: 'high', title: 'Ready' });
    assert.equal(waitCard.delivery.dsh, 'recorded');
    assert.equal(waitCard.deliveries.dsh.state, 'recorded');
    assert.equal(steered.length, 0, 'waiting card must not be bypassed by report');

    // 7) Offline member receipt & real delivered/accepted/completed/failed transitions when ready
    execState = { state: 'ready', reason: '' };
    await manager.sleep(session, 'claude');
    const offlineCard = await manager.sendGroupCard(session, 'user', { to: 'claude', kind: 'bug_report', title: 'Ping offline' });
    assert.equal(offlineCard.delivery.claude, 'inactive');
    assert.equal(offlineCard.deliveries.claude.state, 'recorded');

    await manager.wake(session, 'claude');
    const liveCard = await manager.sendGroupCard(session, 'user', { to: 'claude', kind: 'bug_report', title: 'Ping awake' });
    assert.equal(liveCard.delivery.claude, 'dispatched');
    await new Promise(resolve => setTimeout(resolve, 30));
    const settled = state().cards.find(c => c.id === liveCard.id);
    assert.equal(settled.deliveries.claude.state, 'completed', 'real receipt transitions to completed after clean turn');

    // Verify GroupCardItem renders delivery receipt badges clearly
    const { GroupChatView } = createGroupUi({
      React, h: React.createElement, ReactDOM: null,
      tf: (_t, k) => k, projectionValue: (u, k) => u?.(k), useFeatures: () => ({ effective: () => true }), openTab: async () => false,
    });
    const fakeState = {
      ...manager.snapshotOf(session.id),
      cards: [{
        id: 'gc-ui-1', kind: 'bug_report', from: 'dsh', to: 'all', tone: 'danger', title: 'Receipt Check', status: 'open',
        deliveries: {
          codex: { state: 'recorded' },
          claude: { state: 'accepted' },
          antigravity: { state: 'failed', reason: 'offline' },
        },
        replies: [],
      }],
      threads: { claude: [{ id: 'm1', role: 'card', cardId: 'gc-ui-1' }] },
    };
    let view;
    await act(async () => {
      view = TestRenderer.create(React.createElement(GroupChatView, {
        member: 'claude',
        sessionId: 's-render',
        useProjection: key => key === 'deepPtcGroup' ? fakeState : undefined,
        t: key => key,
      }));
    });
    try {
      assert.doesNotMatch(JSON.stringify(view.toJSON()), /Receipt Check/u, 'a stale A projection cannot populate B');
      await act(async () => view.update(React.createElement(GroupChatView, {
        member: 'claude', sessionId: session.id,
        useProjection: key => key === 'deepPtcGroup' ? fakeState : undefined, t: key => key,
      })));
      const json = JSON.stringify(view.toJSON());
      assert.match(json, /groupDelivery_recorded/u);
      assert.match(json, /groupDelivery_accepted/u);
      assert.match(json, /groupDelivery_failed/u);
    } finally {
      await act(async () => view.unmount());
    }
  } finally {
    await manager.dispose();
  }
});

test('a pause during automatic runner startup blocks the send and never acknowledges acceptance', async () => {
  let state = 'ready', accepted = 0, sent = 0;
  const { manager, session } = makeManagerHarness({
    readExecution: () => ({ state }),
    runnerFactory: (_member, opts) => {
      state = 'paused';
      return { cwd: opts.cwd, send: async () => { sent++; return { text:'unexpected' }; }, stop() {} };
    },
  });
  try {
    await manager.wake(session, 'codex');
    const result = await manager.sendToCli(session, 'codex', 'automatic assignment', {
      role: 'system', from: 'dsh', onAccepted: () => accepted++,
    });
    assert.equal(sent, 0);
    assert.equal(accepted, 0);
    assert.equal(result.interrupted, true);
    assert.equal(manager.snapshotOf(session.id).members.codex.status, 'idle');
  } finally { await manager.dispose(); }
});
