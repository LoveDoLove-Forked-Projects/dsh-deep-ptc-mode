import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotices } from '../src/client/notices.js';

// The client event service as the host builds it: `$on` registers under a private key, in order.
function client() {
  const hooks = {};
  const key = event => 'internal/api-gateway/remote-event/uuid/' + event;
  // Cordis wraps every listener in a Proxy (reflect.bind), so callback identity never matches
  // the function passed in; the fake reproduces that.
  const on = (name, callback, options = {}) => {
    const wrapped = new Proxy(callback, { apply: (target, thisArg, args) => Reflect.apply(target, thisArg, args) });
    const list = hooks[name] ??= [];
    const hook = { callback: wrapped };
    list[options.prepend ? 'unshift' : 'push'](hook);
    return () => list.splice(list.indexOf(hook), 1);
  };
  const child = { events: { _hooks: hooks }, on, effect: fn => fn(), remote: { $on: (event, listener) => on(key(event), listener) } };
  const dispatch = request => {
    const list = [...hooks[key('user-questions/request')]];
    const next = () => { const hook = list.shift(); return hook ? hook.callback.call({}, request, next) : Promise.resolve('next'); };
    return next();
  };
  return { child, dispatch };
}

test('a mirrored question stays open without reaching the host’s question box; any other question does', async () => {
  const { child, dispatch } = client();
  let drawn = 0;
  child.remote.$on('user-questions/request', async () => { drawn += 1; return 'answered'; });
  createNotices().installNotices(child, { setting: key => key === 'notifyHost' ? 'native' : true, deep: () => true });
  assert.equal(await dispatch({ questions: [{ id: 'plan' }] }), 'answered');
  assert.equal(drawn, 1);
  const controller = new AbortController();
  const held = dispatch({ questions: [{ id: 'dpt:card:a:1:0:plan' }], signal: controller.signal });
  assert.equal(await Promise.race([held, Promise.resolve('open')]), 'open');
  assert.equal(drawn, 1);
  controller.abort();
  await assert.rejects(held, { code: 'ASK_ABORTED' });
});

test('a held mirror marks its conversation as waiting for an answer until it settles', async () => {
  const { child, dispatch } = client();
  const notices = createNotices();
  notices.installNotices(child, { setting: () => true, deep: () => true });
  const published = new Map();
  let precedence;
  notices.installWaiting({ effect: fn => fn(), sessions: { scopeOf: () => 'session-a' },
    uiSession: { registerPendingInteraction(rank) { precedence = rank; return value => { published.set(value.key, value); return () => published.delete(value.key); }; } } });
  assert.ok(precedence({}) < 0, 'a real host question or approval wins the composer');
  const controller = new AbortController();
  const held = dispatch({ questions: [{ id: 'dpt:card:a:1:0:plan' }], signal: controller.signal });
  await Promise.resolve();
  assert.deepEqual([...published.values()].map(({ kind, sessionId }) => ({ kind, sessionId })), [{ kind: 'question', sessionId: 'session-a' }]);
  controller.abort();
  await assert.rejects(held, { code: 'ASK_ABORTED' });
  assert.equal(published.size, 0, 'the dot clears when the card settles');
  // A host without the service keeps the spinner and the mirror still holds.
  const bare = createNotices();
  const plain = client();
  bare.installNotices(plain.child, { setting: () => true, deep: () => true });
  bare.installWaiting({ effect: fn => fn() });
  const stop = new AbortController();
  const still = plain.dispatch({ questions: [{ id: 'dpt:x' }], signal: stop.signal });
  stop.abort();
  await assert.rejects(still, { code: 'ASK_ABORTED' });
});
