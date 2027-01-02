import test from 'node:test';
import assert from 'node:assert/strict';
import { installSubagentInteraction, REPORT_TO_PARENT } from '../lib/interaction/subagent-interaction.mjs';
import { cardToolDefinition, postClarification, questionToolDefinition } from '../lib/cards/card-tools.mjs';
import { taskToolDefinition } from '../lib/tasks/task-tool.mjs';
import { projectToolDefinition } from '../lib/project/project-context.mjs';
import { LEDGER_EVENT, blankLedger, foldLedger, isWaiting, latestOf, records } from '../lib/interaction/ledger-state.mjs';
import { answerToolDefinition, parentRuntime, PARENT_SOURCE } from '../lib/interaction/parent-questions.mjs';
import { applyInteraction } from '../lib/interaction/interaction.mjs';
import { apply as applyQuestionTool } from '../lib/cards/question-tool.mjs';
import { outboxRuntime } from '../lib/interaction/outbox.mjs';
import { isValidInteraction } from '../lib/interaction/sources.mjs';
import { blankTask, currentVersion, foldTask, taskStatus } from '../lib/tasks/task-state.mjs';
import { interventionRuntime } from '../lib/interaction/intervention.mjs';
import { delegatedRegistry } from '../lib/interaction/subagent-sandbox.mjs';
import { createApprovalJobs } from '../lib/environment/approval-jobs.mjs';
import { directRuntime } from '../lib/interaction/subagent-direct.mjs';

test('the delegated run_code declaration omits permission controls without changing the host or a directly contacted child', () => {
  const entry = { name: 'run_code', parameters: { properties: { code: {}, timeoutMs: {}, sandbox_permissions: {}, justification: {} } } };
  const Registry = delegatedRegistry(class {
    get(name) { if (name === entry.name) return entry; }
    getAll() { return [entry]; }
  });
  const registry = new Registry();
  const copy = registry.getAll(child)[0];
  assert.equal(copy, registry.get('run_code', child));
  assert.equal(copy.origin, entry);
  assert.deepEqual(Object.keys(copy.parameters.properties), ['code', 'timeoutMs']);
  assert.equal(registry.getAll(parent)[0], entry);
  assert.ok(entry.parameters.properties.sandbox_permissions);
  const prior = directRuntime.read;
  try {
    directRuntime.read = () => ({ direct: 2 });
    assert.equal(registry.getAll(child)[0], entry);
  } finally { directRuntime.read = prior; }
});

test('outer and nested non-widening calls reach host validation, escalation never queues a child approval', () => {
  const hooks = new Map();
  let mode = 'workspace-write';
  const ctx = { on: (key, fn) => hooks.set(key, fn), get: key => key === 'sandboxPolicy' ? {
    resolve: ({ session }) => { assert.equal(session, child.session); return { mode }; },
  } : undefined };
  installSubagentInteraction(ctx);
  const jobs = createApprovalJobs();
  const pre = exec => hooks.get('tools/pre-execute')(exec, () => ({ kind: 'allow' }));
  for (const name of ['run_code', 'pwsh', 'bash', 'zsh']) {
    const exec = { name, agent: child, arguments: { sandbox_permissions: 'workspace-write', justification: 'test', command: 'Get-Location' } };
    for (mode of ['workspace-write', 'danger-full-access']) {
      assert.equal(pre(exec).kind, 'allow');
      assert.equal(jobs.intercept(ctx, exec), undefined);
    }
    for (mode of ['read-only', undefined]) {
      assert.match(pre(exec).reason, /omit sandbox_permissions.*ask_user/);
      if (name !== 'run_code') assert.match(jobs.intercept(ctx, exec), /ask_user/);
    }
    assert.equal(pre({ ...exec, agent: parent }).kind, 'allow');
    assert.equal(pre({ ...exec, arguments: {} }).kind, 'allow');
    assert.equal(pre({ ...exec, arguments: { sandbox_permissions: 'use_default' } }).kind, 'deny');
  }
  assert.deepEqual(jobs.list(child.id), []);
});

const parent = { id: 'main', session: { id: 'main', header: { agentPreset: 'deep-ptc' } } };
const child = { id: 'child', session: { id: 'child', header: { agentPreset: 'deep-ptc', parentSession: parent.id, label: 'importer' } } };

// A ledger over the real fold, one state per conversation.
function ledger() {
  const states = new Map();
  let seq = 0;
  const read = session => states.get(session.id) ?? { ...blankLedger(), ...session.header?.parentSession ? { delegated: true, own: 0 } : {} };
  const store = {
    enabled: () => true,
    read,
    async append(session, record) { states.set(session.id, foldLedger(read(session), { type: LEDGER_EVENT, seq: ++seq, data: record })); },
    async post(session, id, body, extra = {}) {
      await store.append(session, records.show(read(session), id, body, extra));
      return { state: read(session), version: latestOf(read(session), id) };
    },
  };
  return { store };
}

test('a subagent the user is not talking to keeps native questions and approvals away from the user; ask_user goes to its parent', async () => {
  const hooks = new Map();
  installSubagentInteraction({ on: (name, listener) => hooks.set(name, listener) });
  const pre = hooks.get('tools/pre-execute');
  const next = () => ({ kind: 'allow' });
  for (const name of ['ask_user_question', 'ui_card']) {
    assert.deepEqual(pre({ name, agent: child }, next), { kind: 'deny', reason: REPORT_TO_PARENT });
    assert.deepEqual(pre({ name, agent: parent }, next), { kind: 'allow' });
  }
  assert.equal(pre({ name: 'ask_user', agent: child }, next).kind, 'allow', 'the tool routes the question to the parent itself');
  for (const agent of [parent, child]) assert.equal(pre({ name: 'send_message', agent }, next).kind, 'allow');
  assert.equal(pre({ name: 'run_code', arguments: { sandbox_permissions: 'require_escalated' }, agent: child }, next).kind, 'deny');
  const approve = hooks.get('approval/request');
  assert.equal(await approve({ agent: child }, () => assert.fail('child approval reached the UI')), 'rejected');
  assert.equal(await approve({ agent: parent }, async () => 'allowed-once'), 'allowed-once');
  assert.throws(() => hooks.get('user-questions/request')({ agent: child }, () => assert.fail('child question reached the UI')), /parent/u);
  assert.match(REPORT_TO_PARENT, /ask_user/u);
});

test('cards for the user, task drafts and project proposals are refused in such a subagent before anything is posted', async () => {
  const { store } = ledger();
  const runtime = { store };
  const exec = { agent: child };
  await assert.rejects(cardToolDefinition(runtime).execute({ action: 'show', title: 'Results' }, exec), /parent/u);
  await assert.rejects(postClarification(exec, 'project', { questions: [{ prompt: 'x' }] }, runtime), /parent/u);
  const api = { enabled: () => true, read: () => blankTask() };
  for (const action of ['ask', 'propose', 'keep', 'adjust', 'file', 'sleep']) {
    await assert.rejects(taskToolDefinition({ api }).execute({ action }, exec), /parent/u, action);
  }
  await assert.rejects(projectToolDefinition({ api }).execute({ action: 'propose' }, exec), /parent/u);
  assert.equal(store.read(child.session).versions.length, 0);
});

test('a subagent asks its parent on a question card; its step waits until the parent answers with answer_subagent', async () => {
  const { store } = ledger();
  const runtime = { store };
  const inbox = { child: [], main: [] };
  const agents = new Map([[parent.id, { ...parent, steer: message => inbox.main.push(message) }], [child.id, { ...child, steer: message => inbox.child.push(message) }]]);
  const notices = [];
  const prior = { ctx: parentRuntime.ctx, notify: outboxRuntime.notify };
  parentRuntime.ctx = { get: name => name === 'agents' ? agents : name === 'subagents' ? { resolveName: async (_from, target) => target === 'importer' ? child.id : target,
    listDescendants: async root => root === parent.id ? [{ kind: 'child', id: child.id, name: 'importer', depth: 1 }] : [] } : undefined };
  outboxRuntime.notify = async (agent, channel, text, summary, options) => { notices.push({ to: agent.id, channel, text, options }); return 'sent'; };
  try {
    const asked = await questionToolDefinition(runtime).execute({ title: 'Which fixture?', questions: [
      { id: 'dir', prompt: 'Which fixture directory?', options: [{ value: 'small', label: 'Small' }, { value: 'full', label: 'Full' }], recommended: 'small' }] },
    { agent: agents.get(child.id), rootCallId: 'r1' });
    assert.match(asked.next, /parent/u);
    const card = latestOf(store.read(child.session), asked.id);
    assert.equal(card.to, 'parent');
    assert.equal(isWaiting(card), true, 'the card holds the subagent at its gate');
    assert.equal(notices.length, 1);
    assert.equal(notices[0].to, parent.id, 'the notice goes to the parent, through the outbox');
    assert.match(notices[0].text, /dir \[single\]: Which fixture directory\? Options: small \(Small\), full \(Full\)\. Recommended: small\./u);
    assert.match(notices[0].text, /answer_subagent/u);
    assert.match(notices[0].text, /^Your subagent «importer» \(/u, 'the notice names the child as the parent named it');

    const answer = answerToolDefinition(runtime);
    agents.set('fork', { session: { id: 'fork', header: { parentSession: parent.id, delegationDepth: 0 } } });
    await assert.rejects(answer.execute({ agent: 'fork', answers: {} }, { agent: agents.get(parent.id) }), /direct subagents/u);
    await assert.rejects(answer.execute({ agent: 'importer', answers: { dir: 'huge' } }, { agent: agents.get(parent.id) }), /not one of the options/u);
    const done = await answer.execute({ agent: 'importer', answers: { dir: 'full' }, note: 'The full set has the edge cases.' }, { agent: agents.get(parent.id) });
    assert.equal(done.card, asked.id);
    const settled = latestOf(store.read(child.session), asked.id);
    assert.equal(isWaiting(settled), false, 'the answer releases the subagent');
    assert.equal(settled.result.via, 'parent');
    assert.equal(inbox.child.length, 1, 'the answer is in the subagent\'s inbox before the card settles');
    const message = inbox.child[0];
    assert.equal(message.source.kind, PARENT_SOURCE);
    assert.equal(isValidInteraction(message), false, 'the parent\'s answer is information, never the user\'s word');
    assert.match(message.content[0].text, /→ Full[\s\S]*edge cases/u);
    await assert.rejects(answer.execute({ agent: 'importer', answers: { dir: 'full' } }, { agent: agents.get(parent.id) }), /no open question/u);
    await assert.rejects(answer.execute({ agent: 'stranger', answers: {} }, { agent: agents.get(parent.id) }), /direct subagents/u);
  } finally {
    Object.assign(parentRuntime, { ctx: prior.ctx });
    outboxRuntime.notify = prior.notify;
  }
});

test('the user writing to the subagent settles a question for the parent; a late answer is refused', async () => {
  const { store } = ledger();
  const agents = new Map([[parent.id, { ...parent, steer() {} }], [child.id, { ...child, steer() {} }]]);
  const prior = { ctx: parentRuntime.ctx, notify: outboxRuntime.notify };
  parentRuntime.ctx = { get: name => name === 'agents' ? agents : undefined };
  outboxRuntime.notify = async () => 'sent';
  try {
    const asked = await questionToolDefinition({ store }).execute({ title: 'Go?', questions: [{ id: 'go', prompt: 'Go?', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }] }, { agent: agents.get(child.id) });
    await store.append(child.session, records.phase(latestOf(store.read(child.session), asked.id), 'unanswered', { via: 'message' }));
    await assert.rejects(answerToolDefinition({ store }).execute({ agent: child.id, card: asked.id, answers: { go: 'yes' } }, { agent: agents.get(parent.id) }), /wrote to this subagent directly/u);
  } finally {
    Object.assign(parentRuntime, { ctx: prior.ctx });
    outboxRuntime.notify = prior.notify;
  }
});

test('assign hands a subagent a confirmed task card: to a running child, or as the prompt that starts a new one', async () => {
  const signal = new AbortController().signal;
  const sent = [];
  const api = { enabled: () => true, read: () => blankTask(), ctx: { get: () => ({
    async resolveName(_agent, target) { return target === 'importer' ? child.id : target; },
    async listDescendants() { return [{ id: child.id, mode: 'continuable', depth: 1 }, { id: 'grandchild', mode: 'continuable', depth: 2 }]; },
    async sendMessage(sender, recipient, content, options) {
      assert.equal(sender, parent);
      if (recipient !== child.id) throw new Error('not a direct child');
      assert.equal(options.signal, signal);
      sent.push(content[0].text);
      return 'message-1';
    },
  }) } };
  const tool = taskToolDefinition({ api });
  const args = { action: 'assign', child: 'importer', title: 'Verify the importer',
    items: [{ section: 'goal', text: 'Run the importer smoke test' }, { section: 'constraint', text: 'Use the fixture directory' },
      { section: 'acceptance', text: 'Report the row count and exit code' }] };
  assert.deepEqual(await tool.execute(args, { agent: parent, signal }), { child: child.id, messageId: 'message-1', status: 'assigned, confirmed on the child' });
  assert.match(sent[0], /^\[Deep PTC task assignment\]\nVerify the importer\n- G1 goal: Run the importer smoke test\n- C1 constraint:/u);
  await assert.rejects(tool.execute({ ...args, child: 'grandchild' }, { agent: parent, signal }), /direct continuable/u);
  await assert.rejects(tool.execute({ ...args, items: args.items.slice(1) }, { agent: parent, signal }), /at least one goal/u);
  const { prompt } = await tool.execute({ ...args, child: undefined }, { agent: parent, signal });
  assert.equal(prompt, sent[0], 'without a child the same card comes back as a new subagent\'s prompt');

  // The child's card: confirmed as it arrives, from the first prompt or a later parent message.
  let state = { ...blankTask(), delegated: true };
  state = foldTask(state, { type: 'user/message', seq: 3, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: prompt + '\nStart with the CSV files.' }] } });
  assert.equal(taskStatus(state), 'confirmed');
  assert.equal(currentVersion(state).via, 'assign');
  assert.deepEqual(currentVersion(state).items.map(item => item.id), ['G1', 'C1', 'A1']);
  assert.equal(state.messages.length, 0, 'the parent\'s prompt is not the user\'s message');
  state = foldTask(state, { type: 'user/message', seq: 9, surfaceOp: 'append', data: { source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: 'Also check the TSV files.' }] } });
  assert.equal(taskStatus(state), 'confirmed', 'the user writing to a subagent directly does not demote its card');
});

test('task action=report files the user\'s words on the subagent\'s own card as a new confirmed version', async () => {
  let state = { ...blankTask(), delegated: true };
  state = foldTask(state, { type: 'user/message', seq: 2, surfaceOp: 'append', data: { source: { kind: 'agent-message' }, content: [{ type: 'text', text: '[Deep PTC task assignment]\nImport\n- G1 goal: Import the CSV files' }] } });
  let seq = 10;
  const api = { enabled: () => true, read: () => state, append: async (_session, record) => { state = foldTask(state, { type: 'plugin:dsh-deep-ptc-mode/task', seq: ++seq, data: record }); } };
  const reported = [];
  const prior = interventionRuntime.report;
  interventionRuntime.report = async (_session, card) => { reported.push(card); return { reported: 1, words: 1 }; };
  try {
    const result = await taskToolDefinition({ api }).execute({ action: 'report', title: 'TSV too', summary: 'Adds TSV files to the import.',
      items: [{ section: 'goal', text: 'Also import the TSV files' }, { section: 'acceptance', text: 'TSV rows are counted' }] }, { agent: child });
    assert.equal(reported.length, 1, 'the parent gets the internal card');
    assert.equal(result.card, 'v2');
    const version = currentVersion(state);
    assert.equal(version.via, 'direct');
    assert.deepEqual(version.items.map(item => `${item.id} ${item.text}`), ['G1 Import the CSV files', 'G2 Also import the TSV files', 'A1 TSV rows are counted']);
    assert.equal(taskStatus(state), 'confirmed', 'no confirmation card: the user\'s words take effect at once');
  } finally { interventionRuntime.report = prior; }
});

test('disposing a per-preset question-tool row never clears parentRuntime.ctx for other open conversations', () => {
  const prior = parentRuntime.ctx;
  const profileDisposers = [];
  const profileCtx = {
    on: () => () => {},
    effect: fn => { const off = fn(); if (typeof off === 'function') profileDisposers.push(off); },
    plugin: () => ({ await: async () => {} }),
    logger: { warn() {}, debug() {} },
  };
  const features = { effective: () => true };
  applyInteraction(profileCtx, { features, watch: () => () => {} });
  assert.equal(parentRuntime.ctx, profileCtx, 'profile-level interaction binds parentRuntime.ctx');
  const mountRow = () => {
    const disposers = [];
    const rowCtx = {
      tools: { register: () => () => {} },
      effect: fn => { const off = fn(); if (typeof off === 'function') disposers.push(off); },
    };
    applyQuestionTool(rowCtx);
    return () => { for (const off of disposers) off(); };
  };
  const disposeA = mountRow();
  const disposeB = mountRow();
  disposeB();
  assert.equal(parentRuntime.ctx, profileCtx, 'closing one conversation or preset lease leaves parentRuntime.ctx intact');
  disposeA();
  for (const off of profileDisposers) off();
  assert.equal(parentRuntime.ctx, undefined);
  parentRuntime.ctx = prior;
});

test('child interview actions verify live ancestry and compete with the parent for exactly one answer', async () => {
  const { act } = await import('../lib/interaction/ledger.mjs');
  const { cardWireView } = await import('../lib/interaction/card-owner.mjs');
  const { store } = ledger();
  const messages = [], target = { ...child, steer: message => messages.push(message) };
  const agents = new Map([[parent.id, parent], [target.id, target]]);
  const ctx = { get: key => key === 'agents' ? agents : undefined };
  const { version } = await store.post(child.session, 'choice', {
    kind: 'question', title: 'Folder', questions: [{ id: 'q', type: 'text', prompt: 'Where?' }],
  }, { to: 'parent' });
  const state = { ...store.read(child.session), sessionId: child.id };
  const wire = cardWireView(ctx, state).versions[0];
  assert.equal(wire.commandOwner, parent.id);
  assert.equal(cardWireView(ctx, { ...state, own: 20 }).versions[0].commandOwner, undefined);
  const gate = Promise.withResolvers();
  const runtime = { store, handlers: new Map([['question', { answer: async () => {
    await gate.promise;
    return { text: 'user choice' };
  } }]]) };
  const send = (overrides = {}, agent = parent) => act(ctx, { agent, rawInput: JSON.stringify({
    via: 'dock', action: 'answer', answers: { q: 'here' }, sessionId: child.id,
    id: version.id, rev: version.rev, commandOwner: wire.commandOwner, ...overrides,
  }) }, store, runtime);
  assert.equal((await send({ commandOwner: 'other' }, { session: { id: 'other' } })).kind, 'error');
  assert.equal((await send({ action: 'act' })).kind, 'error');
  assert.equal((await send({ rev: 99 })).kind, 'error');
  agents.delete(child.id);
  assert.equal((await send()).kind, 'error');
  assert.equal(isWaiting(latestOf(store.read(child.session), version.id)), true);
  agents.set(child.id, target);
  const first = send();
  const before = parentRuntime.ctx;
  try {
    parentRuntime.ctx = ctx;
    await assert.rejects(answerToolDefinition(runtime).execute({ agent: child.id, answers: { q: 'there' } },
      { agent: parent }), /in progress/);
    assert.equal((await send()).kind, 'error');
  } finally { parentRuntime.ctx = before; gate.resolve(); }
  assert.equal((await first).kind, 'success');
  assert.equal((await send()).kind, 'error');
  assert.equal(messages.length, 1);
  assert.equal(store.read(parent.session).versions.length, 0);
});
