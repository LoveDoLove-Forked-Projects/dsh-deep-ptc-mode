// The brief helpers the task system still uses (quotes, coverage, clauses, work detection) and the
// fold that keeps reading task briefs from before 2.8.2.
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyUpdate, blankBrief, clauses, coverage, substantive } from '../lib/tasks/task-brief.mjs';
import { install as installTask } from '../lib/tasks/task-context.mjs';
import { asksWork } from '../lib/tasks/brief-work.mjs';
import { acceptanceProgress } from '../lib/tasks/brief-progress.mjs';
import { BRIEF_EVENT, briefView, cardAnswerText, foldBrief } from '../lib/tasks/brief-state.mjs';

const MESSAGE = '并且卡片展示给人类的样子，我们已经有了雏形，但是卡片展示给模型的样子，以什么形式进入上下文，则是我们这次需要额外做的，毕竟卡片本身的视觉信息并不都有价值，模型也不需要好看，而是需要效率与准确';
const withMessage = (text = MESSAGE) => ({ ...blankBrief(), turn: 3, messages: [{ ref: 'm40', seq: 40, turn: 3, text }] });

function assertNoUndefined(value, path = 'state') {
  if (value === undefined) assert.fail(path + ' is undefined');
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) assertNoUndefined(child, path + '.' + key);
}

test('items that restate the user must quote their words exactly; implicit needs are marked inferred', () => {
  const { brief, rejected, text } = applyUpdate(withMessage(), { items: [
    { section: 'goal', text: '设计卡片进入模型上下文的形式', quote: '卡片展示给模型的样子，以什么形式进入上下文' },
    { section: 'constraint', text: '模型面追求效率与准确', quote: '模型也不需要好看，而是需要效率与准确' },
    { section: 'constraint', text: '保留人看的卡片样式', inferred: true },
    { section: 'goal', text: '编造的需求', quote: '这句话用户没说过' },
    { section: 'goal', text: '没有出处' },
  ] }, 3);
  assert.equal(text, '+G1 +C1 +C2');
  assert.equal(rejected.length, 2);
  assert.match(rejected[0], /not in the recent user messages/u);
  assert.match(rejected[1], /inferred:true/u);
  assert.deepEqual(brief.items.map(item => [item.id, item.basis, item.from]), [['G1', 'user', 'm40'], ['C1', 'user', 'm40'], ['C2', 'inferred', undefined]]);
});

test('coverage lists the text no item quotes, verbatim, until it is filed or skipped', () => {
  let { brief } = applyUpdate(withMessage(), { items: [
    { section: 'goal', text: '设计模型面', quote: '卡片展示给模型的样子，以什么形式进入上下文' },
    { section: 'constraint', text: '效率与准确', quote: '模型也不需要好看，而是需要效率与准确' }] }, 3);
  const first = coverage(brief.messages[0], brief.items);
  assert.deepEqual(first.unfiled, ['并且卡片展示给人类的样子，我们已经有了雏形，但是', '则是我们这次需要额外做的，毕竟卡片本身的视觉信息并不都有价值']);
  ({ brief } = applyUpdate(brief, { items: [{ section: 'context', text: '人看的卡片已有雏形', quote: '卡片展示给人类的样子，我们已经有了雏形' },
    { section: 'constraint', text: '视觉信息对模型不都有价值', quote: '卡片本身的视觉信息并不都有价值' }], skip: [{ quote: '则是我们这次需要额外做的' }, { quote: '但是' }, { quote: '并且' }, { quote: '毕竟' }] }, 3));
  const after = coverage(brief.messages[0], brief.items);
  assert.deepEqual(after.unfiled, []);
  assert.equal(after.covered, after.total);
});

test('clauses keep file names, decimals, versions, paths and times whole', () => {
  const slices = text => clauses(text).map(clause => text.slice(clause.start, clause.end));
  assert.deepEqual(slices('task-brief.mjs'), ['task-brief.mjs']);
  assert.deepEqual(slices('v2.7.8'), ['v2.7.8']);
  assert.deepEqual(slices('1.5'), ['1.5']);
  assert.deepEqual(slices('D:\\code\\app.ts'), ['D:\\code\\app.ts']);
  assert.deepEqual(slices('打开 D:\\code\\app.ts'), ['打开 D:\\code\\app.ts']);
  assert.deepEqual(slices('https://example.com/a.ts'), ['https://example.com/a.ts']);
  assert.deepEqual(slices('10:30'), ['10:30']);
});

test('a substantive message is long, has several clauses or carries a rule word', () => {
  assert.equal(substantive('好的谢谢'), false);
  assert.equal(substantive('继续'), false);
  assert.equal(substantive('不要改公共接口'), true);
  assert.equal(substantive('改一下标题，加个图标，再跑测试'), true);
});

// A host that folds every appended event into the projection, with a session surface.
function fakeHost({ failRegister = 0 } = {}) {
  const states = new Map();
  const handlers = new Map();
  const listeners = new Map();
  let projection;
  let registerCalls = 0;
  const ctx = {
    logger: { warn() {} },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    on(name, listener) { listeners.set(name, listener); return () => {}; },
    sessionProjections: { async register(definition) {
      registerCalls += 1;
      if (registerCalls <= failRegister) throw new Error('the projection key is already registered');
      projection = definition;
      return { stateOf: session => states.get(session), dispose() {} };
    } },
    commands: { register(definition) { handlers.set(definition.name, definition.handler); } },
    get: () => undefined,
  };
  const fold = (session, event) => states.set(session, projection.apply(states.get(session) ?? projection.init(), event));
  const records = async () => (session, type, data) => fold(session, { type, data });
  function session(id) {
    const log = [];
    const s = { id, header: { agentPreset: 'deep-ptc' }, surface: { nodes: [] },
      eventAt: seq => log.find(event => event.seq === seq),
      append(type, data, opts) {
        const event = { seq: log.length + 1, type, data, ...opts };
        log.push(event);
        if (opts?.surfaceOp === 'append') s.surface.nodes.push(event.seq);
        else if (opts?.surfaceOp?.op === 'replace') s.surface.nodes = s.surface.nodes.map(seq => seq === opts.surfaceOp.startSeq ? event.seq : seq);
        fold(s, event);
        listeners.get('session/event')?.(s, event);
        return event;
      } };
    return s;
  }
  const say = (s, text) => s.append('user/message', { id: `u${Math.random()}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }, { surfaceOp: 'append' });
  const out = { ctx, records, handlers, listeners, session, say, state: s => states.get(s), registerCalls: () => registerCalls };
  // The context modules run their rebase steps in the request right after a compaction.
  out.modules = { onRebase: step => { out.rebase = step; return () => {}; } };
  return out;
}

test('a task card does not register a history rewrite after a host checkpoint', async () => {
  const host = fakeHost();
  await installTask(host.ctx, host.records, { modules: host.modules, main: () => true });
  assert.equal(host.rebase, undefined);
});

test('a one-line task asks for work, while greetings and acknowledgements do not', () => {
  assert.equal(asksWork('好的谢谢'), false);
  assert.equal(asksWork('好的，谢谢！'), false);
  assert.equal(asksWork('嗯嗯'), false);
  assert.equal(asksWork('把标题改一下'), true);
  assert.equal(asksWork('继续'), true);
});

test('a card answer is the user\'s words: the brief can quote the chosen option and the typed text', () => {
  const view = ['[Card answer: trip «周末一日游»]', 'city = philadelphia «费城»    # 想去哪个城市？', 'budget = «300 美元以内»    # 预算多少？',
    'These answers settle the card. Continue the work that waited on them; do not ask them again.'].join('\n');
  assert.equal(cardAnswerText(view), '想去哪个城市？：费城\n预算多少？：300 美元以内');
  let state = foldBrief(blankBrief(), { type: 'user/message', seq: 65, surfaceOp: 'append',
    data: { content: [{ type: 'text', text: view }], source: { kind: 'deep-ptc-card', form: 'notice', summary: '回答 · 周末一日游' } } });
  assert.equal(state.messages[0].card, true);
  const { brief, rejected } = applyUpdate(state, { items: [{ section: 'constraint', text: '去费城', quote: '费城' },
    { section: 'constraint', text: '预算 300 美元以内', quote: '300 美元以内' }] }, 1);
  assert.deepEqual(rejected, []);
  assert.deepEqual(brief.items.map(item => [item.basis, item.from]), [['user', 'm65'], ['user', 'm65']]);
});

test('brief snapshots replace drafts and retain decisions across turns', () => {
  const item = basis => ({ id: 'G1', section: 'goal', text: 'Keep this behavior', basis, quote: 'Keep this behavior', from: 'm7', status: 'open' });
  const record = (rev, turn, items) => ({ type: BRIEF_EVENT, data: { v: 1, rev, updatedTurn: turn, next: { G: 2, C: 1, A: 1, K: 1, O: 1 }, items, marks: {} } });
  let state = foldBrief(blankBrief(), { type: 'turn/start', data: { turn: 2 } });
  state = foldBrief(state, record(1, 2, [item('user')]));
  assert.equal(state.versions.length, 1);
  assert.equal(state.versions[0].turn, 2);
  assert.deepEqual(state.versions[0].items.map(row => row.basis), ['user']);
  assert.deepEqual(state.versions[0].messages, []);
  // A confirmation adds its own version of the same turn; the tail renders the newest one.
  state = foldBrief(state, record(2, 2, [item('confirmed')]));
  assert.deepEqual(state.versions.map(row => row.rev), [2]);
  assert.equal(state.versions.at(-1).items[0].basis, 'confirmed');
  // Replaying the same record never duplicates a version.
  state = foldBrief(state, record(2, 2, [item('confirmed')]));
  assert.equal(state.versions.length, 1);
  for (let rev = 3; rev <= 20; rev++) state = foldBrief(state, record(rev, 2 + rev, [item('confirmed')]));
  assert.equal(state.versions.length, 19, 'the first settled approval remains in history');
  assert.equal(state.versions.at(-1).rev, 20);
  assert.equal(briefView(state).versions.length, 19, 'the view carries the history');
});

test('a folded brief never stores undefined, including waiting and settled rounds', () => {
  const item = status => ({ id: 'G1', section: 'goal', text: 'Keep this behavior', basis: 'user', quote: 'Keep this behavior', from: 'm7', status });
  const record = (rev, items) => ({ type: BRIEF_EVENT, seq: rev, data: { v: 1, single: true, rev, updatedTurn: 2, next: { G: 2, C: 1, A: 1, K: 1, O: 1 }, items, marks: {} } });
  let state = foldBrief(blankBrief(), { type: 'turn/start', data: { turn: 2 } });
  state = foldBrief(state, record(1, [item('open')]));
  assertNoUndefined(state);
  assert.equal(Object.hasOwn(state.versions.at(-1), 'waiting'), false, 'a new waiting round has no undefined waiting key');
  state = foldBrief(state, record(2, [item('done')]));
  assertNoUndefined(state);
  assert.equal(Object.hasOwn(state.versions.at(-1), 'waiting'), false, 'a settled round drops the waiting key');
  let open = foldBrief(blankBrief(), { type: 'turn/start', data: { turn: 2 } });
  open = foldBrief(open, record(1, [item('open')]));
  const completing = record(2, [item('done')]);
  completing.data.completed = { title: 'done' };
  open = foldBrief(open, completing);
  assertNoUndefined(open);
});

test('the brief holds two hundred items after the old forty-item cap', () => {
  const first = applyUpdate(blankBrief(), { items: Array.from({ length: 120 }, (_, index) => ({ section: 'context', text: `背景 ${index + 1}`, inferred: true })) });
  assert.deepEqual(first.rejected, []);
  assert.equal(first.brief.items.length, 120);
  const grown = applyUpdate(first.brief, { items: Array.from({ length: 100 }, (_, index) => ({ section: 'context', text: `补充 ${index + 1}`, inferred: true })) });
  assert.equal(grown.brief.items.length, 200);
  assert.equal(grown.rejected.length, 20, 'the two-hundredth item is the last one accepted');
});

test('acceptance is verified as work goes and the brief states its progress', () => {
  let { brief } = applyUpdate(withMessage(), { items: [
    { section: 'goal', text: '设计模型面', quote: '以什么形式进入上下文' },
    { section: 'acceptance', text: '模型能按 id 引用条目', quote: '以什么形式进入上下文' },
    { section: 'acceptance', inferred: true, text: '状态行显示验收进度' },
  ] }, 3);
  assert.deepEqual(acceptanceProgress(brief), { done: 0, total: 2, open: ['A1', 'A2'] });
  ({ brief } = applyUpdate(brief, { done: ['A1'] }, 4));
  assert.deepEqual(acceptanceProgress(brief), { done: 1, total: 2, open: ['A2'] });
});
