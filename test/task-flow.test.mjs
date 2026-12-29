// The task card end to end through the tool and the card command: file → propose → revise → confirm →
// demote → keep → adjust → progress → complete; then continuation, deep sleep and the feature tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LEDGER_EVENT, blankLedger, foldLedger, isWaiting, latestOf, records as ledgerRecords } from '../lib/interaction/ledger-state.mjs';
import { act, ledgerRuntime } from '../lib/interaction/ledger.mjs';
import { CARD_SOURCE, CHANNELS, SYSTEM_SOURCE } from '../lib/interaction/sources.mjs';
import { TASK_EVENT, blankTask, currentVersion, foldTask, records, taskStatus } from '../lib/tasks/task-state.mjs';
import { taskToolDefinition } from '../lib/tasks/task-tool.mjs';
import { registerTaskHandlers } from '../lib/tasks/task-handlers.mjs';
import { taskRuntime } from '../lib/tasks/task-tool.mjs';
import { apply as applyTasks } from '../lib/tasks/task-context.mjs';
import { installContinuation } from '../lib/tasks/continuation.mjs';
import { SLEEP_EVENT, blankSleep, foldSleep, records as sleepRecords, runCap } from '../lib/sleep/sleep-state.mjs';
import { SLEEP_CONFIRM } from '../lib/sleep/sleep-body.mjs';
import { apply as applySleep, install as installSleep, sleepRuntime } from '../lib/sleep/sleep-context.mjs';
import { unfiledText } from '../lib/tasks/task-text.mjs';
import { settingsOf } from '../lib/core/settings.mjs';
import { FEATURES, featureTree } from '../lib/core/features.mjs';
import { cardDecisions } from '../lib/cards/decisions.mjs';

test('host shutdown is revision-only even through raw commands and mobile decisions, then a changed scope needs confirmation', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    c.say('更新插件');
    const refused = await c.call({ action: 'file', requiresHostShutdown: true, reason: '需要释放正在使用的文件',
      items: [{ section: 'goal', text: '更新插件', quote: '更新插件' },
        { section: 'acceptance', text: '检查版本', inferred: true }] });
    assert.equal(taskStatus(c.task()), 'pending');
    const card = latestOf(c.cards(), refused.card);
    assert.equal(card.requiresHostShutdown, true);
    assert.equal(card.note, '需要释放正在使用的文件');
    const [mobile] = cardDecisions(c.cards(), 'zh');
    assert.equal(mobile.tone, 'danger');
    assert.deepEqual(mobile.buttons.map(b => b.id), ['revise']);
    assert.equal((await c.answer(card.id, { decision: 'confirm' })).kind, 'error');
    assert.equal(currentVersion(c.task()), undefined);
    const note = '只准备更新包，由我重启';
    const revision = mobile.build('revise', { revision: note }).payload.answers;
    assert.equal((await c.answer(card.id, revision)).kind, 'success');
    await c.call({ action: 'file', items: [{ section: 'context', text: 'Windows', inferred: true }] });
    const retry = await c.call({ action: 'propose' });
    assert.equal(latestOf(c.cards(), retry.card).requiresHostShutdown, true);
    c.say(note);
    await c.call({ action: 'file', items: [{ id: 'G1', section: 'goal', text: note, quote: note }] });
    const revised = await c.call({ action: 'propose' });
    assert.equal(taskStatus(c.task()), 'pending');
    assert.equal((await c.answer(revised.card, { decision: 'confirm' })).kind, 'success');
    assert.equal(currentVersion(c.task()).items[0].text, note);
  } finally { restore(); }
});

test('discovering host shutdown mid-task stops continuation even after chat interrupts the warning', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    await c.call({ action: 'file', items: [{ section: 'goal', text: 'Restart a virtual DSH', inferred: true },
      { section: 'acceptance', text: 'Check the version', inferred: true }] });
    const normal = await c.call({ action: 'propose' });
    assert.equal((await c.answer(normal.card, { decision: 'confirm' })).kind, 'success');
    const refused = await c.call({ action: 'propose', requiresHostShutdown: true, reason: 'Would interrupt the active host' });
    assert.equal((await c.answer(refused.card, { decision: 'confirm' })).kind, 'error');
    c.say('继续');
    assert.equal(taskStatus(c.task()), 'pending');
    assert.equal((await c.call({ action: 'read' })).draft.requiresHostShutdown, true);
    for (const action of ['sleep', 'keep', 'complete', 'assign', 'adjust']) await assert.rejects(c.call({ action }), /revise/);
    assert.equal(currentVersion(c.task()).v, 1);
  } finally { restore(); }
});

const session = { id: 's1', header: { agentPreset: 'deep-ptc' } };

// One conversation log: every event goes through both folds, in order.
function conversation() {
  let seq = 0, cards = blankLedger(), task = blankTask();
  const delivered = [];
  const event = data => { seq += 1; const e = { ...data, seq }; cards = foldLedger(cards, e); task = foldTask(task, e); return e; };
  const store = {
    enabled: () => true,
    read: () => cards,
    async append(_s, record) { event({ type: LEDGER_EVENT, data: record }); },
    async post(_s, id, body, extra = {}) {
      await store.append(session, ledgerRecords.show(cards, id, body, extra));
      return { state: cards, version: latestOf(cards, id) };
    },
  };
  const api = { enabled: () => true, read: () => task, async append(_s, record) { event({ type: TASK_EVENT, data: record }); },
    ctx: { logger: { warn() {} }, get: () => undefined } };
  const agent = { id: 'a1', session, steer: message => delivered.push(message) };
  const say = text => event({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user', rpcId: 'r' + seq } } });
  const tool = taskToolDefinition({ api });
  const call = args => tool.execute(args, { agent, rootCallId: 'root' });
  const answer = async (id, answers, via = 'chat') => {
    const version = latestOf(cards, id);
    return act({ logger: { warn() {} } }, { agent, rawInput: JSON.stringify({ id, rev: version.rev, action: 'answer', answers, sessionId: session.id, via }) }, store);
  };
  return { store, api, agent, say, call, answer, delivered, event, task: () => task, cards: () => cards };
}

test('clear scope starts once, three inquiries keep evidence, changed instructions need review', async () => {
  const c = conversation(), restore = installed(c);
  try {
    c.api.smart = () => true;
    c.say('检查数据库');
    await c.call({ action: 'file', items: [
      { section: 'goal', text: '检查数据库', quote: '检查数据库' },
      { section: 'acceptance', text: '报告结果', inferred: true },
    ] });
    const active = await c.call({ action: 'propose', clear: true });
    assert.equal(active.via, 'auto');
    assert.equal(c.cards().versions.length, 0);
    await c.call({ action: 'progress', done: [{ id: 'G1', evidence: 'report' }] });
    for (const q of ['进度怎样？', '现在进展如何？', 'Status?']) {
      c.say(q);
      assert.equal((await c.call({ action: 'keep', clear: true })).via, 'unchanged');
      assert.equal(currentVersion(c.task()).v, 1);
      assert.equal(c.task().progress.G1.evidence, 'report');
    }
    c.say('进度怎样，先别发布');
    assert.ok((await c.call({ action: 'keep', clear: true })).card);
    assert.equal(taskStatus(c.task()), 'was-confirmed');
  } finally { restore(); }
});

test('a stale proposal cannot silently ignore later instructions, even across a skip or a card reply', async () => {
  for (const [text, filing] of [
    ['取消'], ['停下'], ['暂停'], ['别发了'], ['只准备本地安装包'], ['cancel'],
    ['只准备本地安装包', 'skip'], ['停止', 'quote'], ['本地安装包', 'card'],
  ]) {
    const c = conversation(), restore = installed(c);
    try {
      c.api.smart = () => true;
      c.say('发布新版');
      await c.call({ action: 'file', items: [
        { section: 'goal', text: '发布新版', quote: '发布新版' },
        { section: 'acceptance', text: '检查版本', inferred: true },
      ] });
      if (filing === 'card') c.event({ type: 'user/message', data: { source: { kind: CARD_SOURCE },
        content: [{ type: 'text', text: 'q = «' + text + '»' }] } });
      else c.say(text);
      if (filing === 'skip') await c.call({ action: 'file', skip: [text] });
      if (filing === 'quote') await c.call({ action: 'file', items: [{ section: 'context', text, quote: text }] });
      assert.ok((await c.call({ action: 'propose', clear: true })).card, text);
      assert.equal(taskStatus(c.task()), 'pending');
    } finally { restore(); }
  }
});

test('a filed clarification can start a clear task after unrelated conversation', async () => {
  const c = conversation(), restore = installed(c);
  try {
    c.api.smart = () => true;
    c.say('你好');
    c.say('准备安装包');
    await c.call({ action: 'file', items: [
      { section: 'goal', text: '准备安装包', quote: '准备安装包' },
      { section: 'acceptance', text: '验证结果', inferred: true },
    ] });
    c.event({ type: 'user/message', data: { source: { kind: CARD_SOURCE },
      content: [{ type: 'text', text: 'q = «仅本地使用»' }] } });
    await c.call({ action: 'file', items: [{ section: 'constraint', text: '仅本地使用', quote: '仅本地使用' }] });
    assert.equal((await c.call({ action: 'propose', clear: true })).via, 'auto');
  } finally { restore(); }
});

test('progress inquiries cannot hide an earlier instruction after the message window rolls over', async () => {
  const c = conversation(), restore = installed(c);
  try {
    c.api.smart = () => true;
    c.say('准备安装包');
    await c.call({ action: 'file', items: [
      { section: 'goal', text: '准备安装包', quote: '准备安装包' },
      { section: 'acceptance', text: '验证结果', inferred: true },
    ] });
    await c.call({ action: 'propose', clear: true });
    c.say('取消');
    for (let i = 0; i < 20; i++) c.say('进度怎样？');
    assert.ok((await c.call({ action: 'keep', clear: true })).card);
    assert.equal(taskStatus(c.task()), 'was-confirmed');
  } finally { restore(); }
});

test('typing after a posted manual review cannot turn that draft into automatic approval', async () => {
  const c = conversation(), restore = installed(c);
  try {
    c.api.smart = () => true;
    c.say('检查数据库');
    await c.call({ action: 'file', items: [
      { section: 'goal', text: '检查数据库', quote: '检查数据库' },
      { section: 'acceptance', text: '报告结果', inferred: true },
    ] });
    assert.ok((await c.call({ action: 'propose' })).card);
    c.say('继续');
    await c.call({ action: 'file', skip: ['继续'] });
    assert.ok((await c.call({ action: 'propose', clear: true })).card);
    assert.equal(taskStatus(c.task()), 'pending');
  } finally { restore(); }
});

test('manual policy, review request and inferred external work keep the decision pending', async () => {
  for (const [smart, text, check] of [[false, '写报告', '核对数据'], [true, '等我确认再写报告', '核对数据'], [true, '写报告', '发布报告']]) {
    const c = conversation(), restore = installed(c);
    try {
      c.api.smart = () => smart;
      c.say(text);
      await c.call({ action: 'file', items: [
        { section: 'goal', text, quote: text }, { section: 'acceptance', text: check, inferred: true },
      ] });
      assert.ok((await c.call({ action: 'propose', clear: true })).card);
      assert.equal(taskStatus(c.task()), 'pending');
    } finally { restore(); }
  }
});

test('unrelated chat and a different negative clause cannot authorize publication', async () => {
  for (const text of ['写报告', '写报告，不要发布']) {
    const c = conversation(), restore = installed(c);
    try {
      c.api.smart = () => true;
      c.say('发布是什么意思？');
      c.say(text);
      await c.call({ action: 'file', items: [
        { section: 'goal', text, quote: text },
        { section: 'acceptance', text: '发布报告，不改原稿', inferred: true },
      ] });
      assert.ok((await c.call({ action: 'propose', clear: true })).card);
    } finally { restore(); }
  }
});

test('switching tasks off during an edit preserves the lock until explicit discard', async () => {
  const c = conversation(), restore = installed(c);
  const previous = { kick: taskRuntime.kick, canGroup: taskRuntime.canGroup };
  let command, enabled = true;
  const handlers = [];
  const ctx = {
    get: name => name === 'agents' ? { get: () => c.agent } : undefined,
    effect() {},
    on(name, fn) { if (name === 'tools/pre-execute') handlers.push(fn); },
    plugin: layer => ({ await: async () => {
      if (layer.name === 'deep-ptc-task-control') layer.apply({ commands: { register: row => { command = row.handler; } } });
    } }),
  };
  const send = (op, extra) => command({ agent: c.agent, rawInput: JSON.stringify({
    op, via: 'panel', sessionId: session.id, rev: c.task().rev, editId: c.task().editing?.seq, ...extra }) });
  const read = () => handlers.reduceRight((next, handler) =>
    () => handler({ agent: c.agent, name: 'read' }, next), () => ({ kind: 'allow' }))().kind;
  try {
    await applyTasks(ctx, { enabled: () => enabled, advisor: () => ({ kind: 'success' }) });
    await c.api.append(session, records.confirm([
      { id: 'G1', section: 'goal', text: 'Check A' }, { id: 'A1', section: 'acceptance', text: 'Report' },
    ], 'new'));
    assert.equal((await send('edit')).kind, 'success');
    enabled = false;
    assert.equal(read(), 'deny');
    assert.equal((await send('discard-edit', { editId: -1 })).kind, 'error');
    assert.equal((await send('apply-edit')).kind, 'error');
    assert.equal((await send('pause')).kind, 'error');
    assert.equal((await send('advisor')).kind, 'error');
    assert.equal((await send('advisor-stop')).kind, 'success');
    assert.ok(c.task().editing);
    assert.equal((await send('discard-edit')).kind, 'success');
    assert.equal(read(), 'allow');
    assert.equal(c.task().editing, undefined);
    assert.equal(currentVersion(c.task()).v, 1);
    assert.equal(c.delivered.length, 0);
  } finally { restore(); Object.assign(taskRuntime, previous); }
});

async function requestRevision(c, answers) {
  c.say('检查数据库');
  await c.call({ action: 'file', items: [
    { section: 'goal', text: '检查数据库', quote: '检查数据库' },
    { section: 'acceptance', text: '报告连接结果', inferred: true },
  ] });
  const posted = await c.call({ action: 'propose' });
  assert.equal((await c.answer(posted.card, { decision: 'revise', ...answers })).kind, 'success');
  // Feed the actual command delivery back through the host surface. No extra chat message.
  const data = c.delivered.at(-1);
  const event = c.event({ type: 'user/message', surfaceOp: 'append', data });
  return { ref: 'm' + event.seq, data };
}

test('#105 overall and per-item notes are quotable without the card title, old item or instructions', async () => {
  const c = conversation(), restore = installed(c);
  try {
    const note = '我只是不要报告，没说不要md', detail = '保留 «md» = 原文';
    const { ref, data } = await requestRevision(c, { note, notes: { A1: detail } });
    const original = session.eventAt;
    try {
      session.eventAt = () => ({ data });
      assert.equal((await c.call({ action: 'source', ref })).text, [note, detail].join('\n'));
    } finally { if (original) session.eventAt = original; else delete session.eventAt; }
    const first = await c.call({ action: 'file', items: [
      { id: 'A1', text: '只保留文件', quote: note, from: ref },
      { section: 'context', text: '旧描述', quote: '报告连接结果', from: ref },
    ] });
    assert.equal(first.rejected.length, 1);
    assert.match(first.rejected[0], /items\.1/);
    assert.equal(first.unfiled[0].ref, ref);
    await assert.rejects(c.call({ action: 'propose' }), /File or skip/);
    const second = await c.call({ action: 'file', items: [{ section: 'constraint', text: detail, quote: detail }] });
    assert.equal(second.rejected, undefined);
    assert.match(second.next, /action=propose/);
    await assert.rejects(c.call({ action: 'adjust' }), /draft.*propose/i);
    const revised = await c.call({ action: 'propose' });
    assert.equal((await c.answer(revised.card, { decision: 'confirm' })).kind, 'success');
    assert.deepEqual(currentVersion(c.task()).items.slice(1).map(item => item.from), [ref, ref]);
    assert.deepEqual(unfiledText(c.task()), []);
  } finally { restore(); }
});

test('#105 a later revision supersedes old wording and can be a single complete character', async () => {
  const c = conversation(), restore = installed(c);
  try {
    const { ref } = await requestRevision(c, { notes: { G1: '检查连接', A1: '只给结论' } });
    const first = await c.call({ action: 'file', items: [
      { id: 'G1', text: '检查连接', quote: '检查连接', from: ref },
      { id: 'A1', text: '只给结论', quote: '只给结论', from: ref },
    ] });
    assert.equal(first.rejected, undefined);
    const posted = await c.call({ action: 'propose' });
    await c.answer(posted.card, { decision: 'revise', notes: { A1: '简' } });
    c.event({ type: 'user/message', data: c.delivered.at(-1) });
    const second = await c.call({ action: 'file', items: [{ id: 'A1', text: '简明说明', quote: '简' }] });
    assert.equal(second.rejected, undefined);
    assert.equal(second.unfiled, undefined);
    assert.ok((await c.call({ action: 'propose' })).card);
  } finally { restore(); }
});

test('#105 replay reads prior structured receipts only from card answers', () => {
  const receipt = { v: 1, kind: 'task-confirm', event: 'revision-requested', answers: { decision: 'revise', note: '只跑测试' } };
  const text = '[Card answer: task-confirm-42]\n[Deep PTC result] ' + JSON.stringify(receipt) + '\nOverall: «只跑测试»';
  const replay = (kind, value) => foldTask(blankTask(), { type: 'user/message', seq: 42,
    data: { source: { kind }, content: [{ type: 'text', text: value }] } });
  assert.equal(replay(CARD_SOURCE, text).messages[0].text, '只跑测试');
  assert.equal(replay('user', text).messages[0].text, text);
  assert.equal(replay('user', text).messages[0].revision, undefined);
  assert.deepEqual(replay(CARD_SOURCE, text.replace('{"v"', '{broken')).messages, []);
  assert.equal(replay(CARD_SOURCE, 'Question\nQ1 = «原有答案»').messages[0].text, '原有答案');
});

test('#105 rejected revision cannot silently repost an old draft, an explicit skip can resolve a retry', async () => {
  const c = conversation(), restore = installed(c);
  try {
    const note = '你再试一下';
    const { ref } = await requestRevision(c, { note });
    await assert.rejects(c.call({ action: 'propose' }), /你再试一下/);
    const result = await c.call({ action: 'file', items: [{ id: 'G1', text: '重试', quote: '重新连接' }] });
    assert.match(result.next, /action=file/);
    assert.doesNotMatch(result.next, /action=propose/);
    assert.deepEqual(result.unfiled, [{ ref, unfiled: [note] }]);
    for (let i = 0; i < 20; i++) c.say('消息' + i);
    await assert.rejects(c.call({ action: 'propose' }), /你再试一下/);
    await c.call({ action: 'file', skip: [{ from: ref, quote: note }] });
    const card = await c.call({ action: 'propose' });
    assert.equal(taskStatus(c.task()), 'pending');
    assert.equal((await c.answer(card.card, { decision: 'confirm' })).kind, 'success');
  } finally { restore(); }
});

test('#105 file reports missing fields and keeps rejected item indices aligned', async () => {
  const c = conversation(), restore = installed(c);
  try {
    const result = await c.call({ action: 'file', items: [
      { section: 'unknown', text: 'X' }, { section: 'goal', text: 'Y', quote: '不存在' },
    ] });
    assert.ok(result.missingGoal && result.missingAcceptance);
    assert.match(result.rejected[1], /^items\.1/);
    assert.match(result.next, /action=file/);
    const partial = await c.call({ action: 'file', items: [{ section: 'goal', text: 'Y', inferred: true }] });
    assert.ok(!partial.missingGoal && partial.missingAcceptance);
    assert.doesNotMatch(partial.next, /action=propose/);
  } finally { restore(); }
});

function installed(c) {
  const prior = { store: ledgerRuntime.store, api: taskRuntime.api };
  ledgerRuntime.store = c.store;
  taskRuntime.api = c.api;
  const off = registerTaskHandlers();
  return () => { off(); ledgerRuntime.store = prior.store; taskRuntime.api = prior.api; };
}

test('no draft and no confirmation cannot bypass the gate, and chat cannot approve the reissued task', async () => {
  const c = conversation();
  const handlers = [];
  const ctx = { get() {}, effect() {}, on(name, fn) { if (name === 'tools/pre-execute') handlers.push(fn); },
    plugin: () => ({ await: async () => {} }) };
  await applyTasks(ctx);
  const restore = installed(c);
  const run = (name, args = {}) => handlers.reduceRight((next, handler) =>
    () => handler({ agent: c.agent, name, arguments: args }, next), () => ({ kind: 'allow' }))().kind;
  try {
    c.say('Check CSV');
    assert.equal(run('read'), 'allow');
    assert.equal(run('bash'), 'deny');
    assert.equal(run('cua', { method: 'click' }), 'deny');
    assert.equal(run('task', { action: 'assign' }), 'deny');
    await c.call({ action: 'file', items: [{ section: 'goal', text: 'Check CSV', quote: 'Check CSV' },
      { section: 'acceptance', text: 'Report errors', inferred: true }] });
    const a = await c.call({ action: 'propose' });
    c.say('Yes, I confirm');
    assert.equal((await c.answer(a.card, { decision: 'confirm' })).kind, 'error');
    assert.equal(taskStatus(c.task()), 'pending');
    assert.equal(run('write'), 'deny');
    const b = await c.call({ action: 'propose' });
    assert.equal((await c.answer(b.card, { decision: 'confirm' })).kind, 'success');
    assert.equal(run('write'), 'allow');
    await assert.rejects(c.call({ action: 'progress', done: [{ id: 'G1' }] }), /evidence/u);
    await assert.rejects(c.call({ action: 'complete', verdicts: ['G1','A1'].map(id => ({ id, pass: true })) }), /evidence/u);
    c.say('What time is it?');
    assert.equal(run('bash'), 'deny');
    await assert.rejects(c.call({ action: 'complete' }), /Confirm/u);
  } finally { restore(); }
});

test('a task card goes from the user\'s words to a confirmed card, survives a revision, and closes only with every check passed', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    c.say('把导入器的冒烟测试跑一遍。必须用 fixtures 目录。最后报告行数和退出码。');
    assert.equal(taskStatus(c.task()), 'none');
    const filed = await c.call({ action: 'file', items: [
      { section: 'goal', text: 'Run the importer smoke test', quote: '把导入器的冒烟测试跑一遍' },
      { section: 'constraint', text: 'Use the fixtures directory', quote: '必须用 fixtures 目录' },
      { section: 'acceptance', text: 'Report the row count and exit code', quote: '最后报告行数和退出码' },
      { section: 'goal', text: 'Made up', quote: '这句话用户没说过' }] });
    assert.equal(filed.items, 3);
    assert.match(filed.rejected.join(' '), /not in/u, 'a quote the user never wrote is refused');
    assert.equal(taskStatus(c.task()), 'pending');
    assert.equal(c.task().draft.items[0].from, 'm1', 'every item points at the message it quotes');

    const proposed = await c.call({ action: 'propose' });
    assert.equal(isWaiting(latestOf(c.cards(), proposed.card)), true);
    await assert.rejects(c.call({ action: 'file', items: [{ section: 'context', text: 'x', inferred: true }] }), /waits for the user/u,
      'nothing is filed while the card waits');

    assert.equal((await c.answer(proposed.card, { decision: 'revise', note: '还要检查日志里没有报错。' })).kind, 'success');
    assert.equal(taskStatus(c.task()), 'pending', 'a revision keeps the draft');
    assert.equal(c.delivered.at(-1).source.kind, CARD_SOURCE);
    c.event({ type: 'user/message', data: c.delivered.at(-1) });
    await c.call({ action: 'file', items: [{ section: 'acceptance', text: 'The log has no errors', quote: '还要检查日志里没有报错' }] });
    const again = await c.call({ action: 'propose' });
    assert.equal((await c.answer(again.card, { decision: 'confirm' })).kind, 'success');
    assert.equal(taskStatus(c.task()), 'confirmed');
    const v1 = currentVersion(c.task());
    assert.equal(v1.via, 'new');
    assert.deepEqual(v1.items.map(item => item.id), ['G1', 'C1', 'A1', 'A2']);
    assert.match(c.delivered.at(-1).content[0].text, /confirm/iu);

    // The user writes after confirming: the card has to be confirmed again; keep confirms it unchanged.
    c.say('顺便说一下，今天网络比较慢。');
    assert.equal(taskStatus(c.task()), 'was-confirmed');
    const kept = await c.call({ action: 'keep' });
    await c.answer(kept.card, { decision: 'confirm' });
    assert.equal(taskStatus(c.task()), 'confirmed');
    assert.equal(currentVersion(c.task()).via, 'keep');

    // Progress survives an adjustment for items it keeps word for word.
    await c.call({ action: 'progress', done: [{ id: 'G1', evidence: 'smoke test ran' }] });
    await assert.rejects(c.call({ action: 'progress', done: ['G9'] }), /unknown item G9/u);
    const adjusted = await c.call({ action: 'adjust', reason: 'The fixtures moved', rows: [{ op: 'edit', id: 'C1', text: 'Use test/fixtures', because: 'moved' }] });
    assert.equal(currentVersion(c.task()).v, 2, 'the card stays as it is until the user applies the change');
    await c.answer(adjusted.card, { decision: 'apply' });
    const v3 = currentVersion(c.task());
    assert.equal(v3.via, 'adjust');
    assert.equal(v3.items.find(item => item.id === 'C1').text, 'Use test/fixtures');
    assert.ok(c.task().progress.G1, 'G1 kept its progress');

    const { checklist } = await c.call({ action: 'complete' });
    assert.deepEqual(checklist.map(item => item.id), ['G1', 'A1', 'A2']);
    await assert.rejects(c.call({ action: 'complete', verdicts: [{ id: 'G1', pass: true }] }), /missing A1 A2/u);
    await assert.rejects(c.call({ action: 'complete', verdicts: [{ id: 'G1', pass: true }, { id: 'A1', pass: true }, { id: 'A2', pass: false }] }), /A2 did not pass/u);
    const closed = await c.call({ action: 'complete', summary: '1,204 rows, exit 0', verdicts: ['G1', 'A1', 'A2'].map(id => ({ id, pass: true, evidence: 'checked' })) });
    assert.equal(closed.status, 'done');
    assert.equal(taskStatus(c.task()), 'done');
    assert.equal(c.task().tasks.at(-1).summary, '1,204 rows, exit 0');
  } finally { restore(); }
});

test('an adjustment that drops the task closes it; a stale adjustment is refused and the card stays open', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    await c.api.append(session, records.confirm([{ id: 'G1', section: 'goal', text: 'Ship it' }, { id: 'A1', section: 'acceptance', text: 'It runs' }], 'new'));
    const stale = await c.call({ action: 'adjust', rows: [{ op: 'edit', id: 'A1', text: 'It runs twice', because: 'x' }] });
    await c.api.append(session, records.confirm([{ id: 'G1', section: 'goal', text: 'Ship it now' }, { id: 'A1', section: 'acceptance', text: 'It runs' }], 'adjust'));
    const result = await c.answer(stale.card, { decision: 'apply' });
    assert.match(result.text, /changed since/u);
    assert.equal(isWaiting(latestOf(c.cards(), stale.card)), true);
    await c.store.append(session, ledgerRecords.dismiss(latestOf(c.cards(), stale.card)));

    const drop = await c.call({ action: 'adjust', blocked: true, reason: 'The server is gone', rows: [{ op: 'drop', because: 'nothing to ship to' }] });
    await c.answer(drop.card, { decision: 'apply' });
    assert.equal(taskStatus(c.task()), 'dropped');
    assert.equal(currentVersion(c.task()), undefined);
  } finally { restore(); }
});

test('a card answer never demotes the task card; the user\'s chat message does, and stopping pauses the run', () => {
  let state = blankTask();
  let seq = 0;
  const fold = data => { state = foldTask(state, { ...data, seq: ++seq }); };
  fold({ type: TASK_EVENT, data: records.confirm([{ id: 'G1', section: 'goal', text: 'x' }], 'new') });
  fold({ type: 'user/message', data: { content: [{ type: 'text', text: '[Card answer] ok' }], source: { kind: CARD_SOURCE } } });
  assert.equal(taskStatus(state), 'confirmed');
  fold({ type: 'user/message', data: { content: [{ type: 'text', text: '[Deep PTC · continue] round' }], source: { kind: SYSTEM_SOURCE, channel: CHANNELS.continue } } });
  assert.equal(state.rounds, 1, 'a continuation round counts against the cap');
  fold({ type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } });
  assert.equal(state.paused, true);
  fold({ type: 'user/message', data: { content: [{ type: 'text', text: 'go on' }], source: { kind: 'user', rpcId: 'r' } } });
  assert.equal(state.paused, false, 'the user\'s next message ends the pause');
  assert.equal(taskStatus(state), 'was-confirmed');
});

// ---- Continuation -----------------------------------------------------------------------------

function continuationHarness({ status = 'confirmed', ...options } = {}) {
  const sent = [];
  const agent = { status: 'idle', inbox: { hasPending: false }, followup: message => sent.push(message) };
  const ctx = { on() {}, effect() {}, get: () => ({ get: () => agent }) };
  let state = blankTask();
  if (status !== 'none') state = foldTask(state, { type: TASK_EVENT, seq: 1, data: records.confirm([{ id: 'G1', section: 'goal', text: 'x' }, { id: 'A1', section: 'acceptance', text: 'y' }], 'new') });
  const { maybeContinue } = installContinuation(ctx, { read: () => state, applies: () => true, blocked: () => false, ...options });
  return { sent, agent, maybeContinue, set: next => { state = next(state); } };
}

test('a confirmed task continues by itself with a continue notice; deep sleep tells the model to decide', async () => {
  const h = continuationHarness();
  await h.maybeContinue(session);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].source.channel, CHANNELS.continue);
  assert.match(h.sent[0].content[0].text, /Round 1\/256[\s\S]*Open: G1 A1[\s\S]*ask the user on a card/u);
  const asleep = continuationHarness({ sleeping: () => true, capOf: () => 5 });
  await asleep.maybeContinue(session);
  assert.match(asleep.sent[0].content[0].text, /Round 1\/5[\s\S]*Deep sleep: decide/u);
});

test('continuation stops for a waiting card, a pause, the cap, a running agent, an unconfirmed card or the switch', async () => {
  const cases = [
    ['blocked', { blocked: () => true }],
    ['cap', { capOf: () => 0 }],
    ['switch', { enabled: () => false }],
    ['not covered', { applies: () => false }],
    ['unconfirmed', { status: 'none' }],
  ];
  for (const [name, options] of cases) {
    const h = continuationHarness(options);
    await h.maybeContinue(session);
    assert.equal(h.sent.length, 0, name);
  }
  const paused = continuationHarness();
  paused.set(state => ({ ...state, paused: true }));
  await paused.maybeContinue(session);
  assert.equal(paused.sent.length, 0, 'paused');
  const busy = continuationHarness();
  busy.agent.status = 'running';
  await busy.maybeContinue(session);
  assert.equal(busy.sent.length, 0, 'running');
});

// ---- Deep sleep --------------------------------------------------------------------------------

test('sleep lock follows the task across old off records, interrupts and revisions without granting a run', () => {
  const body = { kind: SLEEP_CONFIRM, title: 'Start?', task: 1, rows: [{ label: 'Goal', value: 'Verify' }] };
  const show = { type: LEDGER_EVENT, data: ledgerRecords.show(blankLedger(), 'sleep-1', body) };
  const on = { type: SLEEP_EVENT, data: sleepRecords.toggle(true, 1) };
  const legacyOff = { type: SLEEP_EVENT, data: sleepRecords.toggle(false, 2) };
  const waiting = [on, show].reduce(foldSleep, blankSleep());
  assert.ok(waiting.taskOpen);
  assert.equal(waiting.phase, 'idle');
  const old = foldSleep(waiting, legacyOff);
  assert.equal(old.on, false, 'replaying an earlier off never grants permission');
  const restored = foldSleep(old, on);
  assert.ok(restored.on && restored.taskOpen);
  assert.equal(runCap(restored), undefined);
  const interrupted = foldSleep(restored, { type: 'user/message', data: { source: { kind: 'user' } } });
  const revised = foldSleep(interrupted, { type: TASK_EVENT, data: records.confirm([], 'adjust') });
  assert.ok(revised.taskOpen);
  assert.equal(runCap(revised), undefined);
  for (const status of ['done', 'dropped']) {
    const ended = foldSleep(revised, { type: TASK_EVENT, data: records.close({ status }) });
    assert.equal(ended.taskOpen, undefined);
    assert.equal(ended.phase, 'done');
    assert.equal(foldSleep(ended, show).taskOpen, true, 'next sleep task locks the switch again');
  }
});

test('deep sleep: the switch, a run and its cap; the user\'s message voids a run and a closed task ends it', () => {
  let state = blankSleep();
  const fold = event => { state = foldSleep(state, event); };
  fold({ type: SLEEP_EVENT, data: sleepRecords.start({ task: 1, rounds: 10, from: 0, at: 1 }) });
  assert.equal(state.phase, 'off', 'no run without the switch');
  fold({ type: SLEEP_EVENT, data: sleepRecords.toggle(true, 2) });
  assert.equal(state.phase, 'idle');
  fold({ type: SLEEP_EVENT, data: sleepRecords.start({ task: 1, rounds: 10, from: 3, card: 'sleep-1', at: 3 }) });
  assert.equal(state.phase, 'running');
  assert.equal(runCap(state), 13);
  const stopped = foldSleep(state, { type: TASK_EVENT, data: records.draft({ requiresHostShutdown: true, items: [] }, []) });
  assert.equal(stopped.phase, 'idle');
  assert.equal(runCap(stopped), undefined);
  fold({ type: 'user/message', data: { source: { kind: CARD_SOURCE } } });
  assert.equal(state.phase, 'running', 'a card answer does not end the run');
  fold({ type: 'user/message', data: { source: { kind: 'user' } } });
  assert.equal(state.phase, 'idle');
  assert.equal(state.ended, 'void');
  fold({ type: SLEEP_EVENT, data: sleepRecords.start({ task: 2, rounds: 5, at: 4 }) });
  fold({ type: TASK_EVENT, data: records.close({ status: 'done' }) });
  assert.equal(state.phase, 'done');
  assert.equal(state.runs, 2);
  fold({ type: SLEEP_EVENT, data: sleepRecords.toggle(false, 5) });
  assert.deepEqual([state.on, state.phase, state.task], [false, 'off', undefined]);
  fold({ type: SLEEP_EVENT, data: { v: 1, op: 'toggle', on: true } });
  assert.equal(state.on, true, 'a switch written by an earlier release carries over');
});

// ---- The feature tree --------------------------------------------------------------------------

test('a feature takes effect only while every feature above it is on, and keeps its own value', () => {
  const settings = {};
  const tree = featureTree(name => settings[name]);
  assert.ok(FEATURES.every(name => tree.effective(name)), 'every switch defaults to on');
  settings.questionCards = false;
  assert.deepEqual(['questionCards', 'taskSystem', 'deepSleep'].map(tree.effective), [false, false, false]);
  assert.equal(tree.own('taskSystem'), true, 'the child keeps its own value');
  assert.equal(tree.effective('projectProposals'), true, 'a sibling branch is unaffected');
  settings.questionCards = true;
  assert.equal(tree.effective('deepSleep'), true);
  settings.conversationCards = false;
  assert.equal(tree.effective('notifySound'), false, 'the card sound needs the cards too');
  assert.equal(tree.effective('notifyDone'), true);
  assert.equal(tree.effective('nope'), false);
  const legacy = featureTree(name => ({ taskBrief: false })[name]);
  assert.equal(legacy.effective('taskSystem'), false, 'a profile that turned the task brief off keeps it off');
  const renamed = featureTree(name => ({ taskBrief: false, taskSystem: true })[name]);
  assert.equal(renamed.effective('taskSystem'), true, 'until the new switch is written');
});

test('adjusting a confirmed task skips retired quotes, rejects leaving no goals, and blocks while a sleep card waits', async () => {
  const c = conversation();
  const restore = installed(c);
  try {
    c.say('把导入器修好。另外生成一份 Word 报告。最后跑完所有单测。');
    await c.call({ action: 'file', items: [
      { section: 'goal', text: '修复导入器', quote: '把导入器修好' },
      { section: 'goal', text: '生成 Word 报告', quote: '另外生成一份 Word 报告' },
      { section: 'acceptance', text: '跑完所有单测', quote: '最后跑完所有单测' }] });
    const proposed = await c.call({ action: 'propose' });
    await c.answer(proposed.card, { decision: 'confirm' });

    const adj = await c.call({ action: 'adjust', reason: '不再生成 Word', rows: [{ op: 'remove', id: 'G2', because: '用户取消' }] });
    assert.equal((await c.answer(adj.card, { decision: 'apply' })).kind, 'success');
    assert.deepEqual(unfiledText(c.task()), [], 'retired item quote is skipped and does not return as unfiled text');

    const bad = await c.call({ action: 'adjust', reason: '删掉最后目标', rows: [{ op: 'remove', id: 'G1', because: '测试' }] });
    const refused = await c.answer(bad.card, { decision: 'apply' });
    assert.equal(refused.kind, 'error');
    assert.match(refused.text, /no goals/u);
    assert.equal(isWaiting(latestOf(c.cards(), bad.card)), true, 'a refused adjustment leaves the card open');
    await c.store.append(session, ledgerRecords.dismiss(latestOf(c.cards(), bad.card)));

    await c.store.post(session, 'sleep-1', { kind: SLEEP_CONFIRM, title: '开始深度睡眠？', task: 2, rows: [{ label: '目标', value: '修复导入器' }], rounds: 10 });
    await assert.rejects(c.call({ action: 'file', items: [{ section: 'context', text: 'x', inferred: true }] }), /waits for the user/u,
      'a waiting sleep confirmation card blocks task mutations too');
  } finally { restore(); }
});

test('deep sleep requires fresh approval after adjustment and respects the feature tree switch', async () => {
  let state = blankSleep();
  state = foldSleep(state, { type: SLEEP_EVENT, data: sleepRecords.toggle(true, 1) });
  state = foldSleep(state, { type: SLEEP_EVENT, data: sleepRecords.start({ task: 1, rounds: 10, from: 4, at: 2 }) });
  assert.equal(runCap(state), 14);
  state = foldSleep(state, { type: TASK_EVENT, data: records.confirm([{ id: 'G1', section: 'goal', text: 'updated' }], 'adjust') });
  assert.equal(state.phase, 'idle');
  assert.equal(state.ended, 'changed');
  assert.equal(runCap(state), undefined);
  state = foldSleep(state, { type: SLEEP_EVENT, data: sleepRecords.start({ task: 2, rounds: 7, from: 0, at: 3 }) });
  assert.equal(runCap(state), 7);

  let enabled = true;
  const hooks = new Map();
  const sections = [];
  const contexts = [];
  const priorRead = sleepRuntime.read;
  const ctx = {
    on: (name, fn) => { hooks.set(name, fn); return () => {}; },
    effect: fn => fn(),
    plugin: () => ({ await: async () => {} }),
    commands: { register() {} },
    sessionProjections: { async register() { return { stateOf: () => state, dispose() {} }; } },
    systemPrompt: { section: row => { sections.push(row); return () => {}; }, context: row => { contexts.push(row); return () => {}; } },
    logger: { warn() {} },
  };
  applySleep(ctx, { enabled: () => enabled });
  await installSleep(ctx, async () => async () => {}, { enabled: () => enabled, main: () => true });
  try {
    const pre = hooks.get('tools/pre-execute');
    const allow = () => ({ kind: 'allow' });
    assert.equal(pre({ name: 'ask_user', agent: { session } }, allow).kind, 'deny');
    assert.ok(sections[0].text({ agent: { session } }).length > 0);
    assert.ok(contexts[0].text({ agent: { session } }).length > 0);
    enabled = false;
    assert.equal(pre({ name: 'ask_user', agent: { session } }, allow).kind, 'allow', 'disabling deepSleep immediately stops blocking questions');
    assert.equal(sections[0].text({ agent: { session } }), '', 'disabling deepSleep hides SLEEP_RULES');
    assert.equal(contexts[0].text({ agent: { session } }), '', 'disabling deepSleep hides deep-sleep state');
  } finally {
    sleepRuntime.read = priorRead;
  }
});

test('settingsOf reflects creativeMode so preset-watch refreshes when it is toggled', () => {
  const values = {
    environment: 'auto', wslDistribution: '', shellExecutable: '', foregroundSeconds: 30,
    toolCompatibility: true, toolPreferences: [], compactToolCatalog: true,
    disabledShellTools: [], toolOverrides: [], surface: 'desktop', creativeMode: true,
  };
  const cfg = new Proxy({}, { get: (_t, key) => ({ get: () => values[key] }) });
  const ctx = { logger: { warn() {} } };
  assert.equal(settingsOf(ctx, cfg).pluginLab, true);
  values.creativeMode = false;
  assert.equal(settingsOf(ctx, cfg).pluginLab, false);
  values.creativeMode = true;
  values.surface = 'tui';
  assert.equal(settingsOf(ctx, cfg).pluginLab, false);
});
