import assert from 'node:assert/strict';
import test from 'node:test';
import { installNotices, noticeFor } from '../lib/notify/notify.mjs';

function harness() {
  const hooks = new Map();
  const ctx = {
    logger: { warn() {} }, get: () => undefined, effect: callback => callback(),
    on: (name, listener) => { const list = hooks.get(name) ?? []; list.push(listener); hooks.set(name, list); return () => {}; },
  };
  const done = [];
  const attention = { onOpen: () => () => {}, onClose: () => () => {}, onDone: listener => { done.push(listener); return () => {}; }, submit: async () => ({}) };
  const calls = [];
  let onEvent;
  installNotices(ctx, attention, {
    native: true, language: 'zh', popup: () => 'always', sound: () => true, done: () => true,
    createPopup: options => {
      onEvent = options.onEvent;
      return { show: notice => calls.push({ type: 'show', notice }), close: id => calls.push({ type: 'close', id }),
        error: (id, text) => calls.push({ type: 'error', id, text }), sound: payload => calls.push({ type: 'sound', payload }), stop() {} };
    },
    openSession: id => calls.push({ type: 'openSession', id }),
  });
  return { calls, onEvent, done: entry => done.forEach(listener => listener(entry)), emit: (name, ...args) => (hooks.get(name) ?? []).forEach(listener => listener(...args)) };
}

test('clicking continue publishes the conversation id without launching another desktop app', () => {
  const h = harness();
  h.onEvent({ event: 'open', id: 'notice-a', sessionId: 'session-a' });
  assert.deepEqual(h.calls, [{ type: 'openSession', id: 'session-a' }, { type: 'close', id: 'notice-a' }]);
});

test('a finished turn shows a done notice; the next activity in that conversation closes it', () => {
  const h = harness();
  h.done({ sessionId: 'session-a', place: 'demo', failed: false, seq: 10, title: '演示会话' });
  const shown = h.calls.find(call => call.type === 'show' && call.notice.group === 'done');
  assert.ok(shown, 'the done notice is shown');
  assert.equal(shown.notice.hostPid, process.pid, 'focus targets the window owned by this host process');
  assert.equal(shown.notice.title, '任务完成');
  assert.equal(shown.notice.subtitle, '演示会话');
  assert.equal(shown.notice.sessionId, 'session-a');
  assert.match(shown.notice.kicker, /深度 PTC/u);
  h.emit('session/event', { id: 'session-a' }, { seq: 11, type: 'turn/start' });
  assert.ok(h.calls.some(call => call.type === 'close' && call.id === shown.notice.id), 'new activity closes the done notice');
});

test('a failed turn is marked failed, and a hide clears it without another close', () => {
  const h = harness();
  h.done({ sessionId: 'session-b', place: 'demo', failed: true, seq: 20, title: '演示会话二' });
  const shown = h.calls.find(call => call.type === 'show' && call.notice.group === 'done');
  assert.equal(shown.notice.title, '任务失败');
  h.onEvent({ event: 'hide', id: shown.notice.id });
  assert.equal(h.calls.filter(call => call.type === 'close').length, 0);
});

test('a second finished turn replaces the previous done notice', () => {
  const h = harness();
  h.done({ sessionId: 's1', place: 'a', failed: false, seq: 1, title: '一' });
  const first = h.calls.find(call => call.type === 'show').notice;
  h.done({ sessionId: 's2', place: 'b', failed: false, seq: 2, title: '二' });
  assert.ok(h.calls.some(call => call.type === 'close' && call.id === first.id), 'the old done notice is closed');
  assert.equal(h.calls.filter(call => call.type === 'show' && call.notice.group === 'done').length, 2);
});

test('a waiting notice carries its conversation and the aggregate wording', () => {
  const decision = { kicker: 'k', title: 't', subtitle: 's', tone: 'info', blocks: [], note: '', fields: [], buttons: [] };
  const notice = noticeFor({ id: 'n', sessionId: 'session-a', place: 'demo', decision }, 'zh');
  assert.equal(notice.sessionId, 'session-a');
  assert.equal(notice.group, 'waiting');
  assert.equal(notice.labels.aggregateNote, '当前超过3个会话需要回答，请前往dsh处理');
});
