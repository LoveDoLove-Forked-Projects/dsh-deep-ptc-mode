import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import React from 'react';
import TestRenderer from 'react-test-renderer';

import {
  GROUP_OPTIONS_PATH,
  antigravityRunnerFlags,
  claudeRunnerFlags,
  codexPermissionSpec,
  resolveEffectiveSettings,
  resolveSessionWorkspace,
} from '../lib/group/cli-options.mjs';
import { parseCodexCatalog } from '../lib/group/cli-catalogs.mjs';
import { probeAntigravityOptions, probeClaudeOptions, probeCodexOptions } from '../lib/group/cli-probes.mjs';
import { createAntigravityRunner, createClaudeRunner, createCodexRunner } from '../lib/group/cli-runners.mjs';
import { createGroupManager } from '../lib/group/group-manager.mjs';
import { GROUP_ACTION_PATH, installGroupRoutes } from '../lib/group/group-routes.mjs';
import { GROUP_EVENT, blankGroup, foldGroup } from '../lib/group/group-state.mjs';
import { createGroupUi } from '../src/client/group-ui.js';
import { createStyles } from '../src/client/styles.js';

// Collect rendered text from a react-test-renderer instance without touching fiber internals.
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textOf).join('');
}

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

// ---------------------------------------------------------------------------------------------------
// 1. Dynamic option probing for Codex, Antigravity, and Claude (mocked subprocesses)
// ---------------------------------------------------------------------------------------------------

test('probeCodexOptions discovers models, per-model reasoning efforts, user defaults, and auto-review permission', async () => {
  const spawn = (_cmd, args) => {
    const child = fakeChildProcess();
    if (args.includes('--help')) {
      setImmediate(() => {
        child.stdout.write('Options:\n  -s, --sandbox <SANDBOX_MODE>\n  --approve-for-me\n  -a, --ask-for-approval <POLICY>\n  --dangerously-bypass-approvals-and-sandbox\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    }
    child.stdin.setEncoding('utf8');
    let buf = '';
    child.stdin.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-0.177' } }) + '\n');
        } else if (msg.method === 'model/list') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [
                {
                  id: 'gpt-6.2-sol',
                  model: 'gpt-6.2-sol',
                  displayName: 'GPT-6.2-Sol',
                  description: 'Fast everyday coding model',
                  isDefault: true,
                  defaultReasoningEffort: 'medium',
                  supportedReasoningEfforts: [
                    { reasoningEffort: 'low', description: 'Quick' },
                    { reasoningEffort: 'medium', description: 'Balanced' },
                    { reasoningEffort: 'high', description: 'Deep' },
                  ],
                },
                {
                  id: 'gpt-6.3-astra',
                  model: 'gpt-6.3-astra',
                  displayName: 'GPT-6.3-Astra',
                  description: 'Frontier reasoning model',
                  isDefault: false,
                  defaultReasoningEffort: 'high',
                  supportedReasoningEfforts: [
                    { reasoningEffort: 'low', description: 'Quick' },
                    { reasoningEffort: 'medium', description: 'Balanced' },
                    { reasoningEffort: 'high', description: 'Deep' },
                    { reasoningEffort: 'xhigh', description: 'Maximum' },
                  ],
                },
              ],
              nextCursor: null,
            },
          }) + '\n');
        } else if (msg.method === 'config/read') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { config: { model: 'gpt-6.3-astra', model_reasoning_effort: 'medium' } },
          }) + '\n');
        } else if (msg.method === 'configRequirements/read') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { requirements: null } }) + '\n');
        }
      }
    });
    return child;
  };

  const catalog = await probeCodexOptions({ cli: { path: '/fake/codex', available: true, transport: 'binary' }, spawn });
  assert.equal(catalog.available, true);
  assert.equal(catalog.defaultModel, 'gpt-6.3-astra');
  assert.equal(catalog.defaultEffort, 'medium');
  assert.equal(catalog.defaultPermission, 'auto-review');
  assert.deepEqual(catalog.models.map(m => m.id), ['gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual(catalog.models[0].efforts.map(e => e.id), ['low', 'medium', 'high']);
  assert.deepEqual(catalog.models[1].efforts.map(e => e.id), ['low', 'medium', 'high', 'xhigh']);
  assert.ok(catalog.permissions.some(p => p.id === 'auto-review' && p.isAutoReview));
  assert.ok(catalog.permissions.some(p => p.id === 'workspace-write'));
  assert.ok(catalog.permissions.some(p => p.id === 'read-only'));
  assert.ok(catalog.permissions.some(p => p.id === 'danger-full-access' && p.dangerous));
});

test('probeAntigravityOptions maps exact per-model efforts via ACP session/new and falls back to agy models', async () => {
  const spawnAcp = (_cmd, args) => {
    const child = fakeChildProcess();
    if (args.includes('--help')) {
      setImmediate(() => {
        child.stdout.write('  --mode (accept-edits, auto, plan)\n  --sandbox\n  --dangerously-skip-permissions\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    }
    child.stdin.setEncoding('utf8');
    let buf = '';
    child.stdin.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
        } else if (msg.method === 'session/new') {
          child.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'acp-1',
              models: {
                availableModels: [
                  { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
                  { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
                  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                  { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
                  { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
                  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
                  { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
                  { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                ],
                currentModelId: 'gemini-4-neon-high',
              },
              configOptions: [
                {
                  id: 'model',
                  currentValue: 'gemini-4-neon',
                  options: [
                    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                    { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                    { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                  ],
                },
                {
                  id: 'thought_level',
                  currentValue: 'high',
                  options: [
                    { value: 'low', name: 'Low' },
                    { value: 'medium', name: 'Medium' },
                    { value: 'high', name: 'High' },
                    { value: 'xhigh', name: 'Extra' },
                  ],
                },
                {
                  id: 'mode',
                  currentValue: 'default',
                  options: [
                    { value: 'auto', name: 'Auto', description: 'Approve edits and safe commands.' },
                    { value: 'accept-edits', name: 'Accept edits', description: 'Approve workspace edits.' },
                    { value: 'plan', name: 'Plan', description: 'Plan first.' },
                  ],
                },
              ],
            },
          }) + '\n');
        }
      }
    });
    return child;
  };

  const acpCatalog = await probeAntigravityOptions({ cli: { path: '/fake/agy', available: true, transport: 'binary' }, spawn: spawnAcp });
  assert.equal(acpCatalog.source, 'agy-acp');
  assert.equal(acpCatalog.defaultModel, 'gemini-4-neon');
  assert.equal(acpCatalog.defaultEffort, 'high');
  assert.equal(acpCatalog.defaultPermission, 'auto');
  const neon = acpCatalog.models.find(m => m.id === 'gemini-4-neon');
  const carbon = acpCatalog.models.find(m => m.id === 'gemini-4-carbon');
  const orch = acpCatalog.models.find(m => m.id === 'gemini-pro-orchestrator-neon');
  assert.deepEqual(neon.efforts.map(e => e.id), ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(carbon.efforts.map(e => e.id), ['low', 'medium', 'high']);
  assert.deepEqual(orch.efforts, []);

  // Fallback when `agy acp` fails: parses `agy models` TSV output cleanly.
  const spawnFallback = (_cmd, args) => {
    const child = fakeChildProcess();
    setImmediate(() => {
      if (args.includes('acp')) {
        child.stderr.write('unknown subcommand acp');
        child.exitCode = 1;
        child.emit('exit', 1, null);
      } else if (args.includes('models')) {
        child.stdout.write([
          'gemini-4-carbon-high\tGemini 4 Carbon (High)',
          'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
          'gemini-pro-orchestrator\tOrchestrator (Carbon)',
        ].join('\n'));
        child.exitCode = 0;
        child.emit('exit', 0, null);
      } else {
        child.stdout.write('  --mode (accept-edits, auto, plan)\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      }
    });
    return child;
  };
  const fbCatalog = await probeAntigravityOptions({ cli: { path: '/fake/agy', available: true, transport: 'binary' }, spawn: spawnFallback });
  assert.equal(fbCatalog.source, 'agy-models');
  assert.deepEqual(fbCatalog.models.map(m => m.id), ['gemini-4-carbon', 'gemini-pro-orchestrator']);
  assert.deepEqual(fbCatalog.models[0].efforts.map(e => e.id), ['low', 'high']);
  assert.deepEqual(fbCatalog.models[1].efforts, []);
});

test('probeClaudeOptions parses mocked control_request initialize response without running real claude', async () => {
  const spawn = (_cmd, args) => {
    const child = fakeChildProcess();
    if (args.includes('--help')) {
      setImmediate(() => {
        child.stdout.write('  --permission-mode <mode> (choices: "acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan")\n  --dangerously-skip-permissions\n');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    }
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', chunk => {
      if (String(chunk).includes('"initialize"')) {
        child.stdout.write(JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: 'deep-group-init',
            response: {
              models: [
                {
                  value: 'claude-sonnet-4-6',
                  displayName: 'Claude Sonnet 4.6',
                  description: 'Balanced speed and intelligence',
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'medium', 'high'],
                  supportsAutoMode: true,
                },
                {
                  value: 'claude-haiku-4-5',
                  displayName: 'Claude Haiku 4.5',
                  description: 'Fast model',
                  supportsEffort: false,
                  supportsAutoMode: true,
                },
              ],
            },
          },
        }) + '\n');
      }
    });
    return child;
  };

  const catalog = await probeClaudeOptions({
    cli: { path: '/fake/claude', available: true, transport: 'binary' },
    spawn,
    home: '/fake/home',
    readFile: () => JSON.stringify({ model: 'claude-sonnet-4-6', effortLevel: 'medium' }),
  });
  assert.equal(catalog.source, 'claude-control-init');
  assert.equal(catalog.defaultModel, 'claude-sonnet-4-6');
  assert.equal(catalog.defaultEffort, 'medium');
  assert.equal(catalog.defaultPermission, 'auto');
  assert.deepEqual(catalog.models[0].efforts.map(e => e.id), ['low', 'medium', 'high']);
  assert.deepEqual(catalog.models[1].efforts, []);
  assert.ok(catalog.permissions.some(p => p.id === 'auto' && p.isAutoReview));
  assert.ok(catalog.permissions.some(p => p.id === 'bypassPermissions' && p.dangerous));
});

// ---------------------------------------------------------------------------------------------------
// 2. Main conversation same-workspace automatic binding & runtime runner parameter forwarding
// ---------------------------------------------------------------------------------------------------

test('resolveSessionWorkspace and GroupManager bind CLI runners to the main conversation workspace root', async () => {
  let state = blankGroup();
  let seq = 1;
  let activeWorkspaceRoot = 'D:\\projects\\main-workspace';
  const session = {
    id: 'sess-ws-1',
    cwd: 'D:\\projects\\main-workspace\\packages\\sub',
    header: { agentPreset: 'deep-ptc', cwd: 'D:\\projects\\main-workspace\\packages\\sub' },
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: name => {
      if (name === 'agents') return { get: id => id === session.id ? { session } : undefined };
      if (name === 'workspaceRegistry') {
        return { list: () => [{ path: activeWorkspaceRoot, sessionIds: [session.id] }] };
      }
      return undefined;
    },
  };
  assert.equal(resolveSessionWorkspace(ctx, session), 'D:\\projects\\main-workspace');

  const spawnedRunners = [];
  const manager = createGroupManager({
    ctx,
    store: {
      read: () => state,
      append: (_s, data) => { state = foldGroup(state, { type: GROUP_EVENT, seq: seq++, data }); },
    },
    detect: () => [{ id: 'codex', name: 'Codex', available: true, appOnly: false, path: '/fake/codex', transport: 'binary', source: 'test', note: '' }],
    startBridge: async () => ({ url: 'http://127.0.0.1:1', token: 't', close: async () => {} }),
    probeOptions: async (_, { cwd }) => ({
      probeCwd: cwd,
      member: 'codex',
      available: true,
      models: [
        { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
        { id: 'gpt-fixed', name: 'GPT Fixed', defaultEffort: '', efforts: [] },
      ],
      defaultModel: 'gpt-6.3-astra',
      defaultEffort: 'low',
      permissions: [
        { id: 'auto-review', name: 'Auto-review', isAutoReview: true },
        { id: 'read-only', name: 'Read Only' },
      ],
      defaultPermission: 'auto-review',
    }),
    runnerFactory: (member, opts) => {
      const record = { member, cwd: opts.cwd, initialSettings: opts.initialSettings, turns: [], stopped: false };
      spawnedRunners.push(record);
      return {
        id: member,
        get cwd() { return record.cwd; },
        configure(next) { record.configured = next; },
        async send(text, { settings } = {}) {
          record.turns.push({ text, settings });
          return { text: 'done', nativeSessionId: 'thr-ws', tools: [] };
        },
        interrupt() {},
        stop() { record.stopped = true; },
      };
    },
  });

  try {
    await manager.loadCatalog('codex', { session });
    const snap0 = manager.snapshotOf(session.id);
    assert.equal(snap0.workspace, 'D:\\projects\\main-workspace');

    // Default send uses auto-review permission and catalog default model/effort in main workspace.
    await manager.sendToCli(session, 'codex', 'first turn');
    assert.equal(spawnedRunners.length, 1);
    assert.equal(spawnedRunners[0].cwd, 'D:\\projects\\main-workspace');
    assert.deepEqual(spawnedRunners[0].turns[0].settings, {
      model: 'gpt-6.3-astra',
      effort: 'low',
      permission: 'auto-review',
    });

    // User switches model, effort, and permission.
    await manager.configureMember(session, 'codex', { model: 'gpt-6.3-astra', effort: 'high', permission: 'read-only' });
    await manager.sendToCli(session, 'codex', 'second turn');
    assert.deepEqual(spawnedRunners[0].turns[1].settings, {
      model: 'gpt-6.3-astra',
      effort: 'high',
      permission: 'read-only',
    });

    // Switching to a model with no effort tiers automatically clears effort.
    await manager.configureMember(session, 'codex', { model: 'gpt-fixed' });
    assert.equal(state.members.codex.model, 'gpt-fixed');
    assert.equal(state.members.codex.effort, '');

    // If the main conversation's workspace changes, runner is recreated in the new workspace.
    activeWorkspaceRoot = 'D:\\projects\\moved-workspace';
    const moved = await manager.loadCatalog('codex', { session });
    assert.equal(moved.probeCwd, activeWorkspaceRoot);
    assert.strictEqual(await manager.loadCatalog('codex', { session }), moved);
    await manager.sendToCli(session, 'codex', 'third turn');
    assert.equal(spawnedRunners[0].stopped, true);
    assert.equal(spawnedRunners.length, 2);
    assert.equal(spawnedRunners[1].cwd, 'D:\\projects\\moved-workspace');
  } finally {
    await manager.dispose();
  }
});

test('Codex, Antigravity, and Claude runners forward model, effort, and auto-review / custom permissions', async () => {
  // 1. Codex runner RPC forwarding + mid-session thread/resume when settings change
  const codexRpcLog = [];
  const codexChild = fakeChildProcess();
  let codexBuf = '';
  codexChild.stdin.setEncoding('utf8');
  codexChild.stdin.on('data', chunk => {
    codexBuf += chunk;
    let nl;
    while ((nl = codexBuf.indexOf('\n')) >= 0) {
      const line = codexBuf.slice(0, nl).trim();
      codexBuf = codexBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method) codexRpcLog.push({ method: msg.method, params: msg.params });
      if (msg.method === 'initialize') {
        codexChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
      } else if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
        codexChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-cfg' } } }) + '\n');
      } else if (msg.method === 'turn/start') {
        codexChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 't1' } } }) + '\n');
        codexChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'final_answer', text: 'ok' } } }) + '\n');
        codexChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } }) + '\n');
      }
    }
  });

  const codexRunner = createCodexRunner({
    cli: { path: '/fake/codex', transport: 'binary' },
    cwd: 'D:\\ws',
    sessionId: 's1',
    bridge: { url: 'http://127.0.0.1:9', token: 't' },
    spawn: () => codexChild,
  });
  await codexRunner.send('Turn 1', { settings: { model: 'gpt-6.3-astra', effort: 'high', permission: 'auto-review' } });
  const startCall = codexRpcLog.find(r => r.method === 'thread/start');
  assert.equal(startCall.params.cwd, 'D:\\ws');
  assert.equal(startCall.params.model, 'gpt-6.3-astra');
  assert.equal(startCall.params.approvalPolicy, 'on-request');
  assert.equal(startCall.params.approvalsReviewer, 'auto_review');
  assert.equal(startCall.params.sandbox, 'workspace-write');

  const turn1Call = codexRpcLog.find(r => r.method === 'turn/start');
  assert.equal(turn1Call.params.model, 'gpt-6.3-astra');
  assert.equal(turn1Call.params.effort, 'high');
  assert.equal(turn1Call.params.approvalsReviewer, 'auto_review');

  await codexRunner.send('Turn 2', { settings: { model: 'gpt-6.2-sol', effort: 'low', permission: 'read-only' } });
  const resumeCall = codexRpcLog.find(r => r.method === 'thread/resume');
  assert.ok(resumeCall, 'changing model/sandbox reconfigures thread via thread/resume');
  assert.equal(resumeCall.params.sandbox, 'read-only');
  assert.equal(resumeCall.params.approvalsReviewer, 'user');
  codexRunner.stop();

  // 2. Antigravity & Claude flag builders + runner spawn cwd/args
  assert.deepEqual(antigravityRunnerFlags({}), ['--mode', 'auto']);
  assert.deepEqual(
    antigravityRunnerFlags({ model: 'gemini-4-carbon', effort: 'low', permission: 'sandbox-auto' }),
    ['--sandbox', '--mode', 'auto', '--model', 'gemini-4-carbon', '--effort', 'low'],
  );
  assert.deepEqual(claudeRunnerFlags({}), ['--permission-mode', 'auto']);
  assert.deepEqual(
    claudeRunnerFlags({ model: 'claude-sonnet-4-6', effort: 'high', permission: 'bypassPermissions' }),
    ['--permission-mode', 'bypassPermissions', '--dangerously-skip-permissions', '--model', 'claude-sonnet-4-6', '--effort', 'high'],
  );
  assert.equal(codexPermissionSpec('').approvalsReviewer, 'auto_review');
  assert.equal(resolveEffectiveSettings('antigravity', {}, undefined).permission, 'auto');

  let agySpawn;
  const agyRunner = createAntigravityRunner({
    cli: { path: '/fake/agy', transport: 'binary' },
    cwd: 'D:\\ws-agy',
    sessionId: 's1',
    bridge: { url: 'http://127.0.0.1:9', token: 't' },
    spawn: (cmd, args, options) => {
      agySpawn = { cmd, args, cwd: options.cwd };
      const c = fakeChildProcess();
      setImmediate(() => {
        c.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'c-1', response: 'OK' } }) + '\n');
        c.exitCode = 0;
        c.emit('exit', 0, null);
      });
      return c;
    },
  });
  await agyRunner.send('Check', { settings: { model: 'gemini-4-carbon', effort: 'medium', permission: 'auto' } });
  assert.equal(agySpawn.cwd, 'D:\\ws-agy');
  assert.ok(agySpawn.args.includes('--model') && agySpawn.args[agySpawn.args.indexOf('--model') + 1] === 'gemini-4-carbon');
  assert.ok(agySpawn.args.includes('--effort') && agySpawn.args[agySpawn.args.indexOf('--effort') + 1] === 'medium');
  assert.ok(agySpawn.args.at(-1).startsWith('--print='), '--print stays last');
  agyRunner.stop();

  let claudeSpawn;
  const claudeRunner = createClaudeRunner({
    cli: { path: '/fake/claude', transport: 'binary' },
    cwd: 'D:\\ws-claude',
    sessionId: 's1',
    bridge: { url: 'http://127.0.0.1:9', token: 't' },
    spawn: (cmd, args, options) => {
      claudeSpawn = { cmd, args, cwd: options.cwd };
      const c = fakeChildProcess();
      setImmediate(() => {
        c.stdout.write(JSON.stringify({ type: 'result', session_id: 'cl-1', result: 'OK' }) + '\n');
        c.exitCode = 0;
        c.emit('exit', 0, null);
      });
      return c;
    },
  });
  await claudeRunner.send('Check', { settings: { model: 'claude-sonnet-4-6', effort: 'high', permission: 'auto' } });
  assert.equal(claudeSpawn.cwd, 'D:\\ws-claude');
  assert.ok(claudeSpawn.args.includes('--permission-mode') && claudeSpawn.args[claudeSpawn.args.indexOf('--permission-mode') + 1] === 'auto');
  assert.ok(claudeSpawn.args.includes('--model') && claudeSpawn.args[claudeSpawn.args.indexOf('--model') + 1] === 'claude-sonnet-4-6');
  assert.ok(claudeSpawn.args.includes('--effort') && claudeSpawn.args[claudeSpawn.args.indexOf('--effort') + 1] === 'high');
  claudeRunner.stop();
});

// ---------------------------------------------------------------------------------------------------
// 3. HTTP options/configure routes & GroupChatView UI (full-area CSS + bottom-left/right pickers)
// ---------------------------------------------------------------------------------------------------

test('options route and GroupChatView expose bottom-left permission picker (default auto-review), bottom-right model+effort picker, and full-area CSS', async () => {
  const { THEME_CSS } = createStyles({
    ON: 'body[data-dpt-ui]',
    DARK: 'body[data-ds-dark-theme]',
    ON_DARK: 'body[data-dpt-ui][data-ds-dark-theme]',
    COMPOSER: '[data-composer-card]',
    BUBBLE: '[data-message-bubble]',
  });
  assert.match(THEME_CSS, /\[data-conversation-scroll\]:has\(\[data-dpt-group-chat\]\)>\[data-composer-seat\]\{display:none!important\}/u);

  // Route check for GET /deep-ptc/group/options and POST /deep-ptc/group/action (op: configure)
  const routes = new Map();
  const ctx = {
    logger: { warn() {} },
    get: name => name === 'webServer' ? { register(r) { routes.set(r.path, r.handler); return () => {}; } } : undefined,
  };
  let configuredPatch;
  const session = { id: 'sess-route' };
  const fakeCatalog = {
    member: 'codex',
    available: true,
    models: [
      { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }] },
    ],
    defaultModel: 'gpt-6.3-astra',
    defaultEffort: 'medium',
    permissions: [
      { id: 'auto-review', name: 'Auto-review', isAutoReview: true },
      { id: 'workspace-write', name: 'Workspace Write' },
    ],
    defaultPermission: 'auto-review',
  };
  installGroupRoutes(ctx, {
    enabled: () => true,
    sessionOf: id => id === 'sess-route' ? session : undefined,
    manager: {
      loadCatalog: async () => fakeCatalog,
      configureMember: async (_s, member, patch) => {
        configuredPatch = { member, ...patch };
        return { sessionId: 'sess-route', workspace: 'D:\\code\\main-app', members: { codex: { id: 'codex', awake: true, status: 'idle', ...patch } } };
      },
      snapshotOf: () => ({ sessionId: 'sess-route', workspace: 'D:\\code\\main-app', catalogs: { codex: fakeCatalog }, members: {} }),
    },
  });

  const optRes = { status: 0, body: '', setHeader() {}, writeHead(s) { this.status = s; }, end(c) { this.body += c ?? ''; this.done?.(); } };
  const optDone = new Promise(r => { optRes.done = r; });
  routes.get(GROUP_OPTIONS_PATH)({ method: 'GET', url: `${GROUP_OPTIONS_PATH}?member=codex&sessionId=sess-route` }, optRes);
  await optDone;
  assert.equal(optRes.status, 200);
  assert.equal(JSON.parse(optRes.body).catalog.defaultModel, 'gpt-6.3-astra');

  // Render GroupChatView and interact with bottom-left permission & bottom-right model+effort pickers
  const actionsSent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const str = String(url);
    if (str.includes('/deep-ptc/group/options')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, catalog: fakeCatalog }) };
    }
    if (str.includes('/deep-ptc/group/action')) {
      const body = JSON.parse(init.body);
      actionsSent.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          state: {
            sessionId: 'sess-ui',
            workspace: 'D:\\code\\main-app',
            awake: ['codex'],
            members: {
              codex: {
                id: 'codex',
                awake: true,
                status: 'idle',
                model: body.model ?? 'gpt-6.3-astra',
                effort: body.effort ?? 'medium',
                permission: body.permission ?? 'auto-review',
              },
            },
            threads: { codex: [] },
            cards: [],
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    const h = React.createElement;
    const t = key => key;
    const tf = (_t, key, values) => `${key}:${JSON.stringify(values)}`;
    const { GroupChatView, GROUP_STORE } = createGroupUi({
      React,
      h,
      ReactDOM: undefined,
      tf,
      projectionValue: (fn, key) => fn?.(key),
      useFeatures: () => ({ effective: () => true }),
      openTab: async () => true,
    });
    GROUP_STORE.setSnapshot('sess-ui', {
      sessionId: 'sess-ui',
      workspace: 'D:\\code\\main-app',
      awake: ['codex'],
      members: { codex: { id: 'codex', awake: true, status: 'idle', model: '', effort: '', permission: '' } },
      threads: { codex: [] },
      cards: [],
    });
    const useProjection = key => key === 'agentPreset' ? 'deep-ptc' : undefined;

    let tree;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(h(GroupChatView, { member: 'codex', sessionId: 'sess-ui', useProjection, t }));
    });

    // Workspace badge shows bound main workspace
    assert.equal(tree.root.findAll(n => !!n.props['data-dpt-mcp']).length,0);
    for (const [mcpStatus, label] of [['starting','groupMcpStarting'],['ready','groupMcpSynced'],['denied','groupMcpDenied'],['failed','groupMcpFailed']]) {
      await TestRenderer.act(async () => GROUP_STORE.setSnapshot('sess-ui', {
        sessionId:'sess-ui', workspace:'D:\\code\\main-app', awake:['codex'],
        members:{codex:{id:'codex',awake:true,status:'idle',mcpStatus}},threads:{codex:[]},cards:[],
      }));
      assert.equal(textOf(tree.root.findByProps({'data-dpt-mcp':mcpStatus})),label);
    }
    const wsBadge = tree.root.findByProps({ 'data-dpt-group-workspace': 'D:\\code\\main-app' });
    assert.match(textOf(wsBadge), /main-app/u);

    // Bottom-left permission trigger defaults to auto-review
    const permBtn = tree.root.findByProps({ 'data-dpt-group-perm': 'codex' });
    assert.match(textOf(permBtn), /groupPerm_autoReview/u);

    // Bottom-right model+effort trigger shows GPT-6.3-Astra + Medium
    const modelBtn = tree.root.findByProps({ 'data-dpt-group-model': 'codex' });
    assert.match(textOf(modelBtn), /GPT-6\.3-Astra/u);
    assert.match(textOf(modelBtn), /Medium/u);

    // Open model menu and pick effort 'high'
    await TestRenderer.act(async () => { modelBtn.props.onClick(); });
    const highPill = tree.root.findAllByProps({ className: 'dpt-dg-effort-pill' }).find(n => n.type === 'button' && textOf(n) === 'High');
    assert.ok(highPill);
    await TestRenderer.act(async () => { highPill.props.onClick(); });
    assert.equal(actionsSent.at(-1).op, 'configure');
    assert.equal(actionsSent.at(-1).effort, 'high');
    assert.equal(actionsSent.at(-1).permission, 'auto-review');

    // Open permission menu and switch to 'workspace-write'
    await TestRenderer.act(async () => { permBtn.props.onClick(); });
    const wsWriteOpt = tree.root.findAllByProps({ className: 'dpt-dg-menu-opt' })
      .find(n => n.type === 'button' && textOf(n).includes('groupPerm_workspaceWrite'));
    assert.ok(wsWriteOpt);
    await TestRenderer.act(async () => { wsWriteOpt.props.onClick(); });
    assert.equal(actionsSent.at(-1).op, 'configure');
    assert.equal(actionsSent.at(-1).permission, 'workspace-write');

    await TestRenderer.act(async () => {
      GROUP_STORE.setStream('sess-ui', 'codex', { id: 'live', text: 'working' });
    });
    const input = () => tree.root.findByProps({ className: 'dpt-dg-composer-input' });
    const button = label => tree.root.findAllByType('button').find(n => textOf(n) === label);
    assert.ok(button('cardStopDefault'));
    await TestRenderer.act(async () => { input().props.onChange({ target: { value: '追加' } }); });
    assert.equal(button('groupSteer').props.disabled, false);
    const enter = isComposing => input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing }, preventDefault() {} });
    await TestRenderer.act(async () => { enter(true); });
    assert.equal(actionsSent.at(-1).op, 'configure');
    await TestRenderer.act(async () => { enter(false); });
    assert.deepEqual(actionsSent.at(-1), { op: 'steer', member: 'codex', streamId: 'live', text: '追加', sessionId: 'sess-ui' });
    await TestRenderer.act(async () => { input().props.onChange({ target: { value: 'retry' } }); });
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: 'turn ended' }) });
    await TestRenderer.act(async () => { button('groupSteer').props.onClick(); });
    assert.equal(input().props.value, 'retry');

    tree.unmount();
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal(configuredPatch, undefined);
});

test('Codex honors configured effort, visible models and workspace permission restrictions', () => {
  const catalog = parseCodexCatalog({
    modelsData: [
      { id: 'active', defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'high'] },
      { id: 'private', hidden: true },
    ],
    configData: { config: { model: 'active', model_reasoning_effort: 'high' } },
    requirementsData: { requirements: { allowedSandboxModes: ['read-only'] } },
  });
  assert.deepEqual(catalog.models.map(model => model.id), ['active']);
  assert.deepEqual(catalog.permissions.map(option => option.id), ['read-only']);
  assert.deepEqual(resolveEffectiveSettings('codex', {}, catalog), {
    model: 'active', effort: 'high', permission: 'read-only',
  });
});

test('an obsolete configured model does not invent an unsupported effort list', () => {
  const catalog = parseCodexCatalog({
    modelsData: [{ id: 'available' }],
    configData: { config: { model: 'removed' } },
  });
  assert.deepEqual(catalog.models.map(model => model.id), ['available']);
  assert.equal(catalog.defaultModel, 'available');
  assert.equal(catalog.permissions.some(option => option.dangerous), false);
});

test('an incompatible Codex policy cannot silently select full access', () => {
  const catalog = parseCodexCatalog({
    helpText: '--sandbox --ask-for-approval --dangerously-bypass-approvals-and-sandbox',
    requirementsData: { requirements: { allowedApprovalPolicies: ['never'], allowedSandboxModes: ['danger-full-access'] } },
  });
  assert.equal(catalog.permissionBlocked, true);
  assert.equal(catalog.allowOnRequest, false);
  assert.equal(catalog.allowReadOnly, false);
  assert.equal(catalog.defaultPermission, '');
  assert.throws(() => resolveEffectiveSettings('codex', {}, catalog), /No compatible permission/);
});
