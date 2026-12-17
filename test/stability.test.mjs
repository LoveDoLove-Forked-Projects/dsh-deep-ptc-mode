import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer from 'react-test-renderer';
import { act } from '../lib/interaction/ledger.mjs';
import { LEDGER_EVENT, blankLedger, foldLedger, records, latestOf } from '../lib/interaction/ledger-state.mjs';
import { createOutbox, outboxRuntime } from '../lib/interaction/outbox.mjs';
import { GROUP_EVENT, blankGroup, foldGroup, groupRecords } from '../lib/group/group-state.mjs';
import { createGroupManager } from '../lib/group/group-manager.mjs';
import { readDeepPtcSnapshot } from '../lib/group/group-bridge.mjs';
import { createGroupUi } from '../src/client/group-ui.js';
import { sleepRuntime } from '../lib/sleep/sleep-context.mjs';
import { installContinuation } from '../lib/tasks/continuation.mjs';
import { blankTask } from '../lib/tasks/task-state.mjs';
import { parseCodexCatalog } from '../lib/group/cli-catalogs.mjs';
import { codexPermissionSpec } from '../lib/group/cli-options.mjs';

const session = { id: 'review', header: { agentPreset: 'deep-ptc', cwd: process.cwd() } };

async function duplicateAnswer() {
  let state = blankLedger();
  let seq = 0;
  const store = {
    read: () => state,
    enabled: () => true,
    append(_, data) { state = foldLedger(state, { type: LEDGER_EVENT, seq: ++seq, data }); },
  };
  store.append(session, records.show(state, 'card', {
    kind: 'question', title: 'Choose', questions: [{ id: 'q', prompt: 'Choose',
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }],
  }));
  const rev = latestOf(state, 'card').rev;
  const delivered = [];
  const agent = { session, steer: msg => delivered.push(msg.content[0].text) };
  const handlers = new Map([['question', { answer: ({ answer }) => ({ text: JSON.stringify(answer) }) }]]);
  const submit = (via, q) => act({}, {
    agent, rawInput: JSON.stringify({ id: 'card', rev, via, action: 'answer', answers: { q } }),
  }, store, { handlers });
  const result = await Promise.all([submit('chat', 'a'), submit('mobile', 'b')]);
  assert.equal(result.filter(row => row.kind === 'success').length, 1);
  assert.equal(delivered.length, 1);
  const [original, line] = delivered[0].split('\n');
  const stored = latestOf(state, 'card').result;
  assert.deepEqual(JSON.parse(original), stored.answers);
  assert.ok(line.startsWith('[Deep PTC result] '));
  assert.deepEqual(JSON.parse(line.slice('[Deep PTC result] '.length)), {
    v: 1, kind: 'question', id: 'card', rev, via: stored.via, event: 'answered', answers: stored.answers,
  });
}

async function groupDelivery() {
  const original = outboxRuntime.notify;
  const messages = [];
  const agent = { session, steer: msg => messages.push(msg.content[0].text) };
  const ctx = { get: name => name === 'agents' ? new Map([[session.id, agent]]) : undefined };
  let state = blankGroup();
  let seq = 0;
  const store = {
    read: () => state,
    append(_, data) { state = foldGroup(state, { type: GROUP_EVENT, seq: ++seq, data }); },
  };
  const manager = createGroupManager({ ctx, store, detect: () => [] });
  try {
    outboxRuntime.notify = createOutbox({ awaiting: () => false }).notify;
    const payload = { kind: 'bug_report', title: 'Review notice', summary: 'example' };
    await manager.sendGroupCard(session, 'codex', { ...payload, to: 'dsh' });
    assert.deepEqual(messages, [], 'a peer cannot wake DSH');
    assert.equal(state.cards.at(-1).deliveries.dsh.state, 'recorded');
    await manager.sendGroupCard(session, 'user', { ...payload, to: 'dsh' });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(messages[0], /Review notice/);
    assert.deepEqual(state.cards.at(-1).deliveredTo, ['dsh']);
    const outbox = createOutbox({ awaiting: () => true });
    outboxRuntime.notify = outbox.notify;
    const queued = await manager.sendGroupCard(session, 'user', { ...payload, to: 'dsh' });
    assert.equal(queued.delivery.dsh, 'queued');
    assert.deepEqual(state.cards.at(-1).deliveredTo, []);
    assert.match(outbox.drain(session.id, true)[0].content[0].text, /Review notice/);

    const result = await manager.sendGroupCard(session, 'dsh', { ...payload, to: 'codex' });
    assert.equal(result.autoWoke, false);
    assert.deepEqual(state.cards.at(-1).deliveredTo, []);
  } finally {
    outboxRuntime.notify = original;
    await manager.dispose();
  }
}

function delta() {
  const original = sleepRuntime.read;
  try {
    sleepRuntime.read = () => ({ on: true, phase: 'running' });
    let group = blankGroup();
    const snapshot = () => readDeepPtcSnapshot({}, session, group, 'codex', group.cursors.codex);
    const first = snapshot();
    group = foldGroup(group, { type: GROUP_EVENT, seq: 1, data: groupRecords.cursor('codex', first.cursor) });
    group = foldGroup(group, { type: GROUP_EVENT, seq: 2, data: groupRecords.clearThread('codex') });
    assert.match(snapshot().deltaText, /Deep Sleep: active/);
    group = foldGroup(group, { type: GROUP_EVENT, seq: 3, data: groupRecords.cursor('codex', first.cursor) });
    sleepRuntime.read = () => ({ on: false, phase: 'off' });
    assert.match(snapshot().deltaText, /Deep Sleep: off/);
  } finally { sleepRuntime.read = original; }
}

async function switchSessions() {
  const saved = { fetch: globalThis.fetch, EventSource: globalThis.EventSource };
  let opened = 0, closed = 0;
  globalThis.EventSource = class {
    constructor() { opened++; }
    close() { closed++; }
  };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, clis: [] }) });
  const h = React.createElement;
  const { DeepGroupHeaderButton, GROUP_STORE } = createGroupUi({
    React, h, tf: (_, k) => k, projectionValue: (fn, key) => fn(key),
    useFeatures: () => ({ effective: () => true }),
  });
  const header = id => h(DeepGroupHeaderButton, { sessionId: id, t: key => key,
    useProjection: key => key === 'agentPreset' ? 'deep-ptc' : undefined });
  try {
    let tree;
    await Renderer.act(async () => { tree = Renderer.create(header('s0')); });
    for (let i = 1; i < 8; i++) {
      await Renderer.act(async () => { tree.update(header('s' + i)); });
    }
    await Renderer.act(async () => { tree.unmount(); });
    assert.equal(opened, 8);
    assert.equal(closed, opened);
    assert.equal(GROUP_STORE.streams.size, 0);
    GROUP_STORE.setSnapshot('order', { seq: 20, awake: ['codex'] });
    GROUP_STORE.setSnapshot('order', { seq: 19, awake: [] });
    assert.equal(GROUP_STORE.bySession.get('order').seq, 20);
    assert.deepEqual(GROUP_STORE.awakeOf('order'), ['codex']);
  } finally { Object.assign(globalThis, saved); }
}

async function startupInterrupt() {
  const ready = Promise.withResolvers();
  const starting = Promise.withResolvers();
  let sent = 0;
  let state = blankGroup();
  let seq = 0;
  const manager = createGroupManager({
    ctx: { get: name => name === 'agents' ? new Map([[session.id, { session }]]) : undefined },
    store: {
      read: () => state,
      append(_, data) { state = foldGroup(state, { type: GROUP_EVENT, seq: ++seq, data }); },
    },
    detect: async () => { starting.resolve(); return ready.promise; },
    startBridge: async () => ({ close() {} }),
    runnerFactory: () => ({ async send() { sent++; return { text: 'completed' }; }, stop() {} }),
  });
  try {
    const turn = manager.sendToCli(session, 'codex', 'offline');
    await starting.promise;
    const stopped = await manager.interrupt(session, 'codex');
    ready.resolve([{ id: 'codex', available: true, path: 'mock' }]);
    await turn;
    assert.equal(stopped.ok, true);
    assert.equal(sent, 0);
  } finally { await manager.dispose(); }
}

async function continuationAfterError() {
  let event, dispose;
  const calls = [];
  const state = { ...blankTask(), versions: [{ seq: 1, v: 1, items: [] }] };
  const agent = { session, status: 'idle', followup: msg => calls.push(msg) };
  const ctx = {
    get: () => new Map([[session.id, agent]]),
    effect: fn => { dispose = fn(); },
    on: (name, fn) => { if (name === 'session/event') event = fn; },
  };
  installContinuation(ctx, {
    read: () => state, applies: () => true, blocked: () => false,
  });
  try {
    event(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    event(session, { type: 'turn/start', data: { turn: 2 } });
    event(session, { type: 'turn/end', data: { reason: { kind: 'error' } } });
    await new Promise(resolve => setTimeout(resolve, 950));
    assert.equal(calls.length, 0);
  } finally { dispose(); }
}

function catalogRestrictions() {
  const requirements = { allowedApprovalPolicies: ['never'], allowedSandboxModes: ['read-only'] };
  const catalog = parseCodexCatalog({ requirementsData: { requirements } });
  const spec = codexPermissionSpec(catalog.defaultPermission);
  assert.ok(requirements.allowedApprovalPolicies.includes(spec.approvalPolicy));
  assert.ok(requirements.allowedSandboxModes.includes(spec.sandbox));
}

test('concurrent decisions deliver just one answer per card revision', duplicateAnswer);
test('group notifications preserve text and report inactive targets', groupDelivery);
test('clear resets synchronization and sleep off is propagated', delta);
test('session streams close on unmount and snapshots cannot roll back', switchSessions);
test('interrupt cancels pending startup', startupInterrupt);
test('an old continuation cannot reopen a failed turn', continuationAfterError);
test('Codex defaults respect both workspace and approval requirements', catalogRestrictions);
