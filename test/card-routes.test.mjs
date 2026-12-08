import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { installCardRoutes, CARDS_RECEIVED_PATH, BRIEF_VIEW_PATH } from '../lib/cards/card-routes.mjs';

// A stand-in web server: the routes the plugin registers, by path.
function harness() {
  const routes = new Map();
  const received = [];
  const views = [];
  const server = { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } };
  const ctx = { get: name => name === 'webServer' ? server : undefined, logger: { warn() {} } };
  const dispose = installCardRoutes(ctx, {
    received: (sessionId, key) => { received.push([sessionId, key]); },
    viewing: sessionId => views.push(sessionId),
    viewBrief: sessionId => sessionId === 'known' ? { rev: 3, versions: [] } : undefined,
  });
  return { routes, received, views, dispose };
}

function request(method, url, body) {
  const stream = new EventEmitter();
  stream.method = method;
  stream.url = url;
  setImmediate(() => {
    if (body !== undefined) stream.emit('data', Buffer.from(JSON.stringify(body)));
    stream.emit('end');
  });
  return stream;
}

function response() {
  const out = { status: 0, headers: undefined, body: '' };
  out.writeHead = (status, headers) => { out.status = status; out.headers = headers; };
  out.end = chunk => { out.body += chunk ?? ''; };
  return out;
}

// Wait for the response (or the recorded receipt) instead of guessing a delay: the full suite runs
// other files beside this one, so a fixed sleep is not reliable.
const settle = async (res, received) => {
  for (let i = 0; i < 200; i++) {
    if (res !== undefined && res.status !== 0) return;
    if (received !== undefined && received.length > 0) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
};

test('the conversation view reports a drawn card to the wait (#69)', async () => {
  const h = harness();
  const res = response();
  h.routes.get(CARDS_RECEIVED_PATH)(request('POST', CARDS_RECEIVED_PATH, { sessionId: 's1', key: 'brief:2' }), res);
  await settle(res, h.received);
  assert.deepEqual(h.received, [['s1', 'brief:2']]);
  assert.equal(res.status, 200);
  assert.match(res.body, /"ok":true/u);
});

test('session presence is separate from receipts, and ambiguous reports are refused', async () => {
  const h = harness();
  for (const [extra, status] of [[{ viewing: true }, 200], [{ viewing: true, key: 'brief:2' }, 400],
    [{ key: '' }, 400], [{ key: 'x'.repeat(201) }, 400]]) {
    const res = response();
    h.routes.get(CARDS_RECEIVED_PATH)(request('POST', CARDS_RECEIVED_PATH, { sessionId: 's1', ...extra }), res);
    await settle(res);
    assert.equal(res.status, status);
  }
  assert.deepEqual(h.views, ['s1']);
  assert.deepEqual(h.received, []);
});

test('a receipt without a session is refused', async () => {
  const h = harness();
  const res = response();
  h.routes.get(CARDS_RECEIVED_PATH)(request('POST', CARDS_RECEIVED_PATH, { key: 'brief:2' }), res);
  await settle(res, h.received);
  assert.deepEqual(h.received, []);
  assert.equal(res.status, 400);
});

test('a view whose projection stopped advancing can read the current brief', async () => {
  const h = harness();
  const res = response();
  h.routes.get(BRIEF_VIEW_PATH)(request('GET', BRIEF_VIEW_PATH + '?sessionId=known'), res);
  assert.equal(res.status, 200);
  assert.match(res.body, /"rev":3/u);
});

test('an unknown session has no brief to read', async () => {
  const h = harness();
  const res = response();
  h.routes.get(BRIEF_VIEW_PATH)(request('GET', BRIEF_VIEW_PATH + '?sessionId=other'), res);
  assert.equal(res.status, 404);
});

test('another method on either route is refused', async () => {
  const h = harness();
  const post = response();
  h.routes.get(CARDS_RECEIVED_PATH)(request('GET', CARDS_RECEIVED_PATH), post);
  assert.equal(post.status, 405);
  const get = response();
  h.routes.get(BRIEF_VIEW_PATH)(request('POST', BRIEF_VIEW_PATH), get);
  assert.equal(get.status, 405);
});

test('a web host without the server keeps the plugin working', () => {
  const ctx = { get: () => undefined, logger: { warn() {} } };
  assert.equal(typeof installCardRoutes(ctx, { received() {}, viewBrief() {} }), 'function');
});
