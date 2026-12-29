import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { createDiscussion } from '../src/client/discussion.js';
import { advise, createAdvisor } from '../lib/tasks/task-advisor.mjs';
import { createControl, readExecution } from '../lib/tasks/execution-control.mjs';
import { blankTask, foldTask, records, TASK_EVENT, currentVersion, parseTask } from '../lib/tasks/task-state.mjs';
import { foldSleep } from '../lib/sleep/sleep-state.mjs';
import { clearScope } from '../lib/tasks/confirmation.mjs';

const items = [{ id: 'G1', section: 'goal', text: 'Check A', quote: 'Check A' },
  { id: 'A1', section: 'acceptance', text: 'Report', inferred: true }];
const revised = [{ ...items[0], text: 'Check B' }, items[1]];
function fixture() {
  let state = blankTask(), seq = 0, wakes = 0;
  const session = { id: 's' };
  const append = (_, data) => { state = foldTask(state, { type: TASK_EVENT, seq: ++seq, data }); };
  const api = { read: () => state, append, enabled: () => true };
  append(session, records.confirm(items, 'new'));
  append(session, records.progress([{ id: 'G1', evidence: 'ran A' }]));
  const control = createControl({ tasks: { api }, kick: () => ++wakes });
  const send = (op, extra) => control({ agent: { session }, rawInput: JSON.stringify({
    sessionId: 's', via: 'panel', op, rev: state.rev, editId: state.editing?.seq, ...extra }) });
  return { send, api, session, wakes: () => wakes };
}

test('editor restores its lock, drains work, rejects stale writes and hands off once', async () => {
  const { send, api, session, wakes } = fixture();
  assert.equal((await send('edit')).kind, 'success');
  assert.equal(readExecution(session, { tasks: { api } }).reason, 'editing');
  const state = parseTask(JSON.parse(JSON.stringify(api.read())));
  const update = { rev: state.rev, editId: state.editing.seq, items: revised };
  api.busy = () => true;
  assert.equal((await send('apply-edit', update)).kind, 'error');
  api.busy = () => false;
  assert.equal((await send('apply-edit', { ...update, rev: 0 })).kind, 'error');
  assert.equal((await send('apply-edit', update)).kind, 'success');
  assert.equal((await send('apply-edit', update)).kind, 'error');
  assert.equal(wakes(), 1);
  const version = currentVersion(api.read());
  assert.equal(version.v, 2);
  assert.equal(version.items[0].quote, undefined);
  assert.equal(version.evidence.G1.evidence, 'ran A');
  assert.deepEqual(api.read().progress, {});
});

test('discard, manual pause, stale sleep and legacy scope remain separate', async () => {
  const { send, api, wakes } = fixture();
  await send('pause');
  await send('edit');
  assert.equal((await send('resume')).kind, 'error');
  await send('discard-edit');
  assert.equal(currentVersion(api.read()).v, 1);
  await send('edit');
  await send('apply-edit', { items: revised });
  assert.ok(api.read().hold);
  assert.equal(wakes(), 0);
  const prior = { phase: 'running', run: { task: 1 } };
  assert.notEqual(foldSleep(prior, { type: TASK_EVENT, data: records.edit(1, true) }).phase, 'running');
  const old = foldTask(blankTask(), { type: TASK_EVENT, seq: 2, data: { v: 1, op: 'confirm', items } });
  assert.equal(old.legacy, true);
  assert.equal(clearScope(old, { action: 'keep', clear: true }, true), false);
});

test('discussion isolates history, masks sensitive text and refuses incomplete responses', async () => {
  let sent;
  const call = { async *stream(input) {
    sent = input;
    yield { type: 'text-delta', text: JSON.stringify({ reply: 'Review this', items: revised }) };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } };
  const history = [{ role: 'user', text: 'token=examplevalue' }, { role: 'assistant', text: 'earlier' }];
  const signal = new AbortController().signal;
  assert.deepEqual((await advise(call, { items }, history, signal)).items, revised);
  assert.match(JSON.stringify(sent), /earlier/);
  assert.doesNotMatch(JSON.stringify(sent), /examplevalue|sessionId|tools/);
  await assert.rejects(advise({ async *stream() {} }, {}, history, signal));
  await assert.rejects(advise(call, {}, history, AbortSignal.abort()));
  const fallback = createAdvisor({ on() {}, effect() {}, get() {} });
  const f = fixture();
  await f.send('edit');
  const state = f.api.read();
  assert.equal((await fallback.request({ session: f.session }, {
    requestId: 'f'.repeat(64), rev: state.rev, editId: state.editing.seq,
  }, f.api)).kind, 'error');
  assert.ok(f.api.read().editing);
});

test('a running driver stops with its inbox intact and cannot hand off until quiescent', async () => {
  const { api, send, wakes } = fixture();
  const calls = [];
  const driver = { status: 'running', cancel: (...args) => calls.push(args) };
  api.ctx = { get: () => ({ get: () => driver }) };
  await send('edit');
  assert.equal(calls[0][0].kind, 'hook');
  assert.equal(calls[0][1].keepInbox, true);
  assert.equal((await send('apply-edit', { items: revised })).kind, 'error');
  driver.status = 'idle';
  assert.equal((await send('apply-edit', { items: revised })).kind, 'success');
  assert.equal(wakes(), 1);
});

test('resolve first, then prepare once on the displayed route and reject stale or CLI selections', async () => {
  const { api, send, session } = fixture();
  await send('edit');
  let calls = 0, provider = 'local';
  const llm = { prepareCall: async config => ({ config, async *stream(request) {
    ++calls;
    assert.equal(request.purpose, 'deep-ptc-discussion');
    assert.equal(request.sessionId, undefined);
    yield { type: 'text-delta', text: '{"reply":"ok"}' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } }) };
  const advisor = createAdvisor({ get: () => llm, on() {}, effect() {} }, async () => ({
    AuxiliaryModel: { bindSlot: () => ({ resolve: () => ({ route: { provider, model: 'small' } }) }) },
  }));
  const req = { requestId: 'a'.repeat(64), rev: api.read().rev, editId: api.read().editing.seq, history: [{ role: 'user', text: 'Compare' }] };
  const run = () => advisor.request({ session }, req, api);
  assert.deepEqual(await run(), { kind: 'success' });
  req.route = advisor.take(session.id, req.requestId).route;
  assert.equal(calls, 0);
  req.requestId = 'b'.repeat(64);
  assert.deepEqual(await run(), { kind: 'success' });
  assert.equal(advisor.take('another', req.requestId), undefined);
  assert.equal(advisor.take(session.id, 'a'.repeat(64)), undefined);
  assert.equal(advisor.take(session.id, req.requestId).reply, 'ok');
  assert.equal(advisor.take(session.id, req.requestId), undefined);
  provider = 'other';
  assert.equal((await run()).kind, 'error');
  provider = 'deep-group-codex';
  req.route = provider + '/small';
  assert.equal((await run()).kind, 'error');
  provider = 'local';
  req.route = 'local/small';
  await send('discard-edit');
  assert.equal((await run()).kind, 'error');
  assert.equal(calls, 1);
});

test('task-control never returns a discussion draft to command/done, including after abort or disposal', async () => {
  const { api, send, session } = fixture();
  await send('edit');
  let dispose;
  const llm = { prepareCall: async config => ({ config, async *stream() {
    yield { type: 'text-delta', text: JSON.stringify({ reply: 'this stays private', items: revised }) };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } }) };
  const advisor = createAdvisor({ get: () => llm, on(name, fn) { if (name === 'session/disposed') dispose = fn; }, effect() {} },
    async () => ({ AuxiliaryModel: { bindSlot: () => ({ resolve: () => ({ route: { provider: 'local', model: 'small' } }) }) } }));
  const control = createControl({ tasks: { api }, advisor: advisor.request });
  const run = (requestId, op = 'advisor') => control({ agent: { session }, rawInput: JSON.stringify({
    op, via: 'panel', requestId, route: 'local/small', sessionId: session.id,
    rev: api.read().rev, editId: api.read().editing.seq, history: [{ role: 'user', text: 'do not log' }],
  }) });
  assert.equal((await run('short')).kind, 'error');
  for (const action of ['cancel', 'dispose', 'discard']) {
    const requestId = action[0].repeat(64);
    assert.deepEqual(await run(requestId), { kind: 'success' });
    if (action === 'cancel') assert.deepEqual(await run(requestId, 'advisor-stop'), { kind: 'success' });
    if (action === 'dispose') dispose(session);
    if (action === 'discard') await send('discard-edit');
    assert.equal(advisor.take(session.id, requestId), undefined);
  }
});

test('two rounds of question discussion only fill valid choices on click', async () => {
  let view, values = {}, calls = [];
  const fetchReply = async (url, options) => {
    assert.equal(url, '/deep-ptc/task/advice');
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.mode, 'same-origin');
    const input = calls.at(-1);
    assert.match(input.requestId, /^[a-f0-9]{64}$/u);
    assert.deepEqual(JSON.parse(options.body), { sessionId: 's', requestId: input.requestId });
    return { ok: true, json: async () => input.route ?
      { reply: 'Try A', answers: { q: 'a', x: 'invalid' } } : { route: 'local/test' } };
  };
  const { QuestionDiscussion } = createDiscussion({ React, h: React.createElement, fetchReply });
  const run = async input => {
    calls.push(input);
    return { value: { result: { kind: 'success' } } };
  };
  const card = { id: 'c', rev: 3, questions: [{ id: 'q', type: 'single', options: [{ value: 'a' }] }] };
  await act(async () => { view = Renderer.create(React.createElement(QuestionDiscussion,
    { sessionId: 's', card, run, t: k => k, setAnswers: f => { values = f(values); } })); });
  const click = name => act(async () => view.root.findAllByType('button').find(b => b.props.children === name).props.onClick());
  await click('discuss');
  for (const value of ['options?', 'why?']) {
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value } }));
    await click('advisorSend');
  }
  assert.equal(calls.at(-1).history.length, 3);
  assert.equal(new Set(calls.map(call => call.requestId)).size, 3);
  assert.deepEqual(values, {});
  await click('fillSuggestion');
  assert.deepEqual(values, { q: 'a' });
  assert.ok(calls.every(c => c.op === 'advisor' && c.cardRev === 3));
  await act(async () => view.unmount());
});
