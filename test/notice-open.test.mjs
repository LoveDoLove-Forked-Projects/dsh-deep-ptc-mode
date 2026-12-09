import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createNoticeOpener, openFrame } from '../lib/notify/notice-open.mjs';
import { installNoticeRoutes } from '../lib/notify/notice-routes.mjs';
import { createNoticeOpen } from '../src/client/notice-open.js';

class FakeRes {
  constructor() { this.chunks = []; this.headers = {}; this.status = 0; this.ended = false; }
  writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; }
  write(chunk) { this.chunks.push(String(chunk)); return true; }
  end() { this.ended = true; }
  on() { return this; }
}

test('a notice open request becomes an SSE frame and replays to a late client', () => {
  const opener = createNoticeOpener({ now: () => 1000, ttlMs: 5000 });
  const request = new EventEmitter();
  const first = new FakeRes();
  opener.attach(request, first);
  assert.equal(first.status, 200);
  assert.match(first.headers['Content-Type'], /text\/event-stream/u);
  assert.equal(opener.clientCount(), 1);
  assert.match(first.chunks.at(-1), /^: deep-ptc notice stream/u);
  opener.publish('session-a');
  assert.match(first.chunks.at(-1), /^data: \{.*"sessionId":"session-a".*\}\n\n$/u);
  const second = new FakeRes();
  opener.attach(new EventEmitter(), second);
  assert.ok(second.chunks.some(chunk => chunk.includes('"sessionId":"session-a"')), 'a late client still learns the request');
  opener.stop();
  assert.equal(opener.clientCount(), 0);
  assert.equal(first.ended, true);
  assert.equal(second.ended, true);
});

test('the frame uses the default event name so EventSource.onmessage receives it', () => {
  assert.match(openFrame({ sessionId: 's', token: 3 }), /^data: /u);
  assert.doesNotMatch(openFrame({ sessionId: 's', token: 3 }), /event:/u);
});

test('the notice route is exact, GET-only and attaches the stream', () => {
  let route;
  const server = { register: value => { route = value; return () => {}; } };
  const ctx = { get: name => name === 'webServer' ? server : undefined, logger: { warn() {} } };
  const opener = createNoticeOpener();
  const dispose = installNoticeRoutes(ctx, opener);
  assert.equal(typeof dispose, 'function');
  assert.equal(route.kind, 'exact');
  assert.equal(route.path, '/deep-ptc/notices/open');
  const stream = new FakeRes();
  route.handler({ method: 'GET' }, stream);
  assert.equal(stream.status, 200);
  assert.equal(opener.clientCount(), 1);
  const refused = new FakeRes();
  route.handler({ method: 'POST' }, refused);
  assert.equal(refused.status, 405);
  assert.equal(refused.headers.Allow, 'GET');
  opener.stop();
});

test('the client bridge opens the requested conversation once and closes with the plugin', () => {
  const originalEventSource = globalThis.EventSource;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  class FakeEventSource {
    static last;
    constructor(url) { this.url = url; this.onmessage = undefined; this.closed = false; FakeEventSource.last = this; }
    close() { this.closed = true; }
  }
  globalThis.EventSource = FakeEventSource;
  Object.defineProperty(globalThis, 'location', { value: { hostname: '127.0.0.1' }, configurable: true });
  try {
    const effects = [];
    const child = { effect: callback => { const dispose = callback(); effects.push(dispose); return dispose; } };
    const opened = [];
    const workspace = { openSession: id => opened.push(id) };
    createNoticeOpen().installOpenBridge(child, { setting: key => key === 'notifyHost' ? 'native' : true, workspace: () => workspace });
    const source = FakeEventSource.last;
    assert.ok(source, 'the bridge connects');
    assert.equal(source.url, '/deep-ptc/notices/open');
    source.onmessage({ data: JSON.stringify({ sessionId: 'session-a', token: 1 }) });
    assert.deepEqual(opened, ['session-a']);
    source.onmessage({ data: 'not json' });
    assert.deepEqual(opened, ['session-a']);
    effects.forEach(dispose => dispose());
    assert.equal(source.closed, true);
    const before = FakeEventSource.last;
    Object.defineProperty(globalThis, 'location', { value: { hostname: '192.168.1.10' }, configurable: true });
    createNoticeOpen().installOpenBridge(child, { setting: () => 'native', workspace: () => workspace });
    assert.equal(FakeEventSource.last, before, 'a remote browser does not listen');
    Object.defineProperty(globalThis, 'location', { value: { hostname: '127.0.0.1' }, configurable: true });
    createNoticeOpen().installOpenBridge(child, { setting: () => 'client', workspace: () => workspace });
    assert.equal(FakeEventSource.last, before, 'a host without native notices does not listen');
  } finally {
    if (originalEventSource === undefined) delete globalThis.EventSource; else globalThis.EventSource = originalEventSource;
    if (originalLocation === undefined) delete globalThis.location; else Object.defineProperty(globalThis, 'location', originalLocation);
  }
});
