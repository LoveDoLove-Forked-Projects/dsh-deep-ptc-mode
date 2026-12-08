import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPACTION_NOTE, GUIDANCE_KIND, installContextModules, STATE_KIND, SUPERSEDED_KIND, syncModules } from '../lib/context/context-modules.mjs';
import { isManaged, registerPart } from '../lib/context/context-parts.mjs';
import { catalogSource, catalogText, CATALOG_KIND } from '../lib/skill/skill-catalog.mjs';

// A session log with DSH's surface semantics: appends add a node, a replace swaps one node.
function fixture() {
  const log = [{ seq: 0, type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'SYSTEM' }] } } }];
  const nodes = [0], ops = [];
  return {
    currentBatchPublication: undefined, header: { agentPreset: 'deep-ptc' }, ops,
    surface: { nodes }, eventAt: seq => log[seq], deriveEventMessage: event => event.data,
    get seq() { return log.length; },
    append(batch) {
      for (const [type, data, opts] of batch) {
        const seq = log.length;
        log.push({ seq, type, data, ...opts });
        ops.push(opts.surfaceOp === 'append' ? 'append' : 'replace');
        if (opts.surfaceOp === 'append') nodes.push(seq);
        else nodes[nodes.indexOf(opts.surfaceOp.startSeq)] = seq;
      }
    },
    visible() { return nodes.slice(1).map(seq => log[seq]); },
    texts() { return this.visible().map(event => event.data.content.map(block => block.text).join('')); },
    last() { return log.at(-1); },
  };
}

const part = (name, text, title = name) => ({ name, title, text });
const appendMessage = (session, data) => session.append([['user/message', { role: 'user', ...data }, { surfaceOp: 'append' }]]);

const plan = ['goal: ship the parser', ...Array.from({ length: 12 }, (_, i) => `step ${i + 1}: do part ${i + 1} of the work`)];
const planText = (last = plan.at(-1)) => [...plan.slice(0, -1), last].join('\n');

test('a part change appends a note and never rewrites the record before it', () => {
  const s = fixture();
  syncModules(s, { parts: [part('brief', planText()), part('cards', 'CARD')] });
  assert.equal(s.last().data.source.kind, STATE_KIND);
  assert.equal(s.last().data.source.form, 'full');
  const full = s.last().seq;
  assert.equal(syncModules(s, { parts: [part('brief', planText()), part('cards', 'CARD')] }), 0);

  syncModules(s, { parts: [part('brief', planText('step 12 done'), 'Task brief'), part('cards', 'CARD')] });
  const note = s.last();
  assert.deepEqual(s.ops, ['append', 'append']);
  assert.equal(note.data.source.form, 'delta');
  assert.equal(note.data.source.base, full);
  assert.match(s.texts()[1], /- step 12: do part 12 of the work\n\+ step 12 done/u);
  assert.doesNotMatch(s.texts()[1], /CARD|step 3:/u);
  assert.match(s.texts()[0], /step 12: do part 12 of the work$/mu, 'the first record keeps its original text');

  // The next change compares against the state the latest note left, not the first record.
  syncModules(s, { parts: [part('brief', planText('step 12 done'))] });
  assert.match(s.texts()[2], /cards — removed/u);
  assert.doesNotMatch(s.texts()[2], /step 12/u);
  assert.deepEqual(s.ops, ['append', 'append', 'append']);
});

test('a change note longer than the whole state is appended as a fresh full record', () => {
  const s = fixture();
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  syncModules(s, { parts: names.map(name => part(name, 'old')) });
  syncModules(s, { parts: names.map(name => part(name, 'new')) });
  assert.equal(s.last().data.source.form, 'full');
  assert.deepEqual(s.ops, ['append', 'append']);
  // A later note builds on the newest full record.
  syncModules(s, { parts: names.map(name => part(name, name === 'a' ? 'newer' : 'new')) });
  assert.equal(s.last().data.source.form, 'delta');
  assert.equal(s.last().data.source.base, s.visible()[1].seq);
});

test('guidance changes are appended against the frozen baseline and the latest note', () => {
  const s = fixture();
  const base = { brief: 'Brief rules' };
  const view = live => ({ id: 'b1', baseline: base, live, names: ['brief', 'creative'] });
  syncModules(s, { guidance: view({ brief: 'Brief rules' }) });
  assert.equal(s.seq, 1, 'nothing changed against the baseline');
  syncModules(s, { guidance: view({ brief: 'Brief rules', creative: 'Deep creative mode is on.' }) });
  assert.equal(s.last().data.source.kind, GUIDANCE_KIND);
  assert.match(s.texts()[0], /creative — added:\nDeep creative mode is on\./u);
  syncModules(s, { guidance: view({ brief: 'Brief rules', creative: 'Deep creative mode is on.' }) });
  assert.equal(s.seq, 2);
  syncModules(s, { guidance: view({ brief: 'Brief rules' }) });
  assert.match(s.texts()[1], /creative — removed/u);
  // A note written for an older baseline no longer counts.
  syncModules(s, { guidance: { id: 'b2', baseline: { brief: 'Brief rules' }, live: { brief: 'Brief rules' }, names: ['brief'] } });
  assert.equal(s.seq, 3);
  assert.deepEqual(s.ops, ['append', 'append']);
});

test('the rebase after a compaction leaves one current copy of every module', () => {
  const s = fixture();
  const snapshot = rows => {
    const text = '<system-reminder>\nThe following information describes your current session:\n\n' + rows.map(row => row.text).join('\n\n') + '\n</system-reminder>';
    appendMessage(s, { content: [{ type: 'text', text }], source: { kind: 'runtime-context', form: 'snapshot', sections: rows } });
  };
  snapshot([{ name: 'cwd', text: 'Working directory: /w' }, { name: 'deep-ptc:brief', text: 'OLD BRIEF' }]);
  snapshot([{ name: 'deep-ptc:brief', text: 'ONLY OURS' }]);
  syncModules(s, { parts: [part('brief', 'B1')] });
  syncModules(s, { parts: [part('brief', 'B2')] });
  syncModules(s, { parts: [part('brief', 'B2')], guidance: { id: 'g', baseline: {}, live: { x: 'X' }, names: ['x'] } });
  appendMessage(s, { content: [{ type: 'text', text: 'draft' }], source: { kind: 'deep-ptc-module' } });
  const one = [{ name: 'alpha', description: 'A' }], two = [...one, { name: 'beta', description: 'B' }];
  appendMessage(s, { content: [{ type: 'text', text: catalogText(one) }], source: catalogSource(one) });
  appendMessage(s, { content: [{ type: 'text', text: 'beta added' }], source: { ...catalogSource(two, { update: true }), form: 'changes' } });
  appendMessage(s, { content: [{ type: 'text', text: 'user words' }] });
  const before = s.visible().length;

  syncModules(s, { parts: [part('brief', 'B2')], guidance: { id: 'g2', baseline: { x: 'X' }, live: { x: 'X' }, names: ['x'] } }, { rebase: true });
  const texts = s.texts();
  assert.equal(s.visible().length, before + 1);
  assert.match(texts[0], /Working directory: \/w/u);
  assert.doesNotMatch(texts.join('\n'), /OLD BRIEF|ONLY OURS|B1|draft|beta added/u);
  assert.equal(texts.filter(text => text.includes('B2')).length, 1);
  assert.equal(s.visible().filter(event => event.data.source?.kind === SUPERSEDED_KIND).length, 6);
  const catalogs = s.visible().filter(event => event.data.source?.kind === CATALOG_KIND);
  assert.equal(catalogs.length, 1);
  assert.equal(catalogs[0].data.source.update, undefined);
  assert.match(texts.join('\n'), /`beta`/u);
  assert.equal(texts.at(-2), 'user words');
  assert.equal(s.last().data.source.form, 'full');
});

test('parts the first request sent in the host snapshot are amended, not sent again', () => {
  const s = fixture();
  const sections = [{ name: 'cwd', text: 'Working directory: /w' }, { name: 'deep-ptc:brief', text: planText() }, { name: 'deep-ptc:cards', text: 'CARD' }];
  appendMessage(s, { content: [{ type: 'text', text: 'snapshot' }], source: { kind: 'runtime-context', form: 'snapshot', sections } });
  assert.equal(syncModules(s, { parts: [part('deep-ptc:brief', planText()), part('deep-ptc:cards', 'CARD')] }), 0);
  syncModules(s, { parts: [part('deep-ptc:brief', planText('step 12 done')), part('deep-ptc:cards', 'CARD')] });
  assert.equal(s.last().data.source.form, 'delta');
  assert.equal(s.last().data.source.base, s.visible()[0].seq);
  assert.doesNotMatch(s.texts()[1], /CARD/u);
});

test('snapshots with unknown framing and messages other plugins derived are left alone', () => {
  const s = fixture();
  const source = { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'deep-ptc:brief', text: 'old' }] };
  for (const text of ['custom framing', '<system-reminder>\nThe following information describes your current session:\n\nold\n</system-reminder>']) {
    appendMessage(s, { source, content: [{ type: 'text', text }] });
  }
  s.deriveEventMessage = event => event.seq === 2 ? { ...event.data } : event.data;
  syncModules(s, {}, { rebase: true });
  assert.equal(s.seq, 3);
});

function host(session) {
  const on = new Map(), warnings = [], disposers = [];
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    get: name => name === 'sessions' ? { get: id => id === 's1' ? session : undefined } : undefined,
    on: (name, fn) => { on.set(name, [...on.get(name) ?? [], fn]); },
    effect: fn => disposers.push(fn()),
    systemPrompt: { context: () => () => {} },
  };
  return { ctx, on, warnings, dispose: () => disposers.forEach(fn => fn?.()) };
}

test('the summarizer request gets the compaction note on its last message only', async () => {
  const session = fixture();
  const { ctx, on } = host(session);
  installContextModules(ctx, { record: () => true });
  const [stream] = on.get('llm/stream');
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'history' }] }, { role: 'user', content: [{ type: 'text', text: 'Summarize.' }] }];
  const options = { purpose: 'compaction', sessionId: 's1', messages };
  await stream(options, () => 'ok');
  assert.equal(options.messages[0], messages[0]);
  assert.deepEqual(options.messages[1].content.map(block => block.text), ['Summarize.', COMPACTION_NOTE]);
  assert.equal(messages[1].content.length, 1, 'the host’s frozen message is not mutated');
  const plain = { purpose: 'chat', sessionId: 's1', messages };
  await stream(plain, () => 'ok');
  assert.equal(plain.messages, messages);
});

test('each request delivers the parts; a compaction runs the rebase steps once', async () => {
  const session = fixture();
  const { ctx, on, dispose } = host(session);
  let brief = 'first';
  registerPart(ctx, { name: 'test:brief', order: 1, title: 'Task brief', text: () => brief });
  const modules = installContextModules(ctx, { record: () => true });
  const steps = [];
  modules.onRebase(({ session: target }) => { steps.push(target); });
  const request = async () => {
    for (const fn of on.get('agent/request')) await fn({ agent: { session } }, async () => 'config');
  };
  await request();
  assert.ok(isManaged(session));
  assert.match(session.texts()[0], /### Task brief\nfirst/u);
  brief = 'second';
  await request();
  assert.equal(session.last().data.source.form, 'delta');
  for (const fn of on.get('session/event')) fn(session, { type: 'compaction/end', data: {} });
  assert.equal(modules.rebasing(session), true);
  await request();
  assert.deepEqual(steps, [session]);
  assert.equal(modules.rebasing(session), false);
  assert.equal(session.visible().filter(event => event.data.source?.kind === STATE_KIND).length, 1);
  await request();
  assert.equal(steps.length, 1);
  // A failed compaction changes nothing.
  for (const fn of on.get('session/event')) fn(session, { type: 'compaction/end', data: { error: 'x' } });
  assert.equal(modules.rebasing(session), false);
  dispose();
});

test('a session the modules cannot manage keeps the inline runtime context', async () => {
  const session = fixture();
  delete session.currentBatchPublication;
  const { ctx, on, dispose } = host(session);
  registerPart(ctx, { name: 'test:inline', order: 1, text: () => 'x' });
  installContextModules(ctx, { record: () => true });
  for (const fn of on.get('agent/request')) await fn({ agent: { session } }, async () => 'config');
  assert.equal(isManaged(session), false);
  assert.equal(session.seq, 1);
  dispose();
});
