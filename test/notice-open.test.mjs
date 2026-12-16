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

test('the DSH Desktop main document is allowed by its real product API, not its hostname alone', () => {
  const originalEventSource = globalThis.EventSource;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const originalDesktop = Object.getOwnPropertyDescriptor(globalThis, 'dshDesktop');
  class FakeEventSource {
    static last;
    constructor(url) { this.url = url; this.onmessage = undefined; this.closed = false; FakeEventSource.last = this; }
    close() { this.closed = true; }
  }
  const productApi = { protocolVersion: 1, fileActions: { save() {} } };
  function probe({ protocol = 'https:', hostname, desktop, notifyHost = 'native' }) {
    FakeEventSource.last = undefined;
    globalThis.location = { protocol, hostname };
    if (desktop === undefined) delete globalThis.dshDesktop;
    else globalThis.dshDesktop = desktop;
    const opened = [];
    const effects = [];
    const child = { effect: callback => { const dispose = callback(); effects.push(dispose); return dispose; } };
    createNoticeOpen().installOpenBridge(child, {
      setting: key => key === 'notifyHost' ? notifyHost : true,
      workspace: () => ({ openSession: id => opened.push(id) }),
    });
    return { source: FakeEventSource.last, opened, effects };
  }
  globalThis.EventSource = FakeEventSource;
  try {
    const desktop = probe({ protocol: 'dsh-app:', hostname: 'app', desktop: productApi });
    assert.ok(desktop.source, 'the DSH Desktop main document connects');
    assert.equal(desktop.source.url, '/deep-ptc/notices/open');
    desktop.source.onmessage({ data: JSON.stringify({ sessionId: 'desktop-session', token: 1 }) });
    assert.deepEqual(desktop.opened, ['desktop-session']);
    desktop.effects.forEach(dispose => dispose());
    assert.equal(desktop.source.closed, true);

    assert.equal(probe({ protocol: 'dsh-app:', hostname: 'app', desktop: undefined }).source, undefined,
      'the application hostname without the main-frame product API is not enough');
    assert.equal(probe({ protocol: 'dsh-app:', hostname: 'app', desktop: { protocolVersion: 1 } }).source, undefined,
      'a subframe protocol marker is not the main-window product API');
    assert.equal(probe({ protocol: 'https:', hostname: 'app', desktop: productApi }).source, undefined,
      'a remote page cannot copy the desktop hostname and receive navigation');
    assert.equal(probe({ protocol: 'dsh-app:', hostname: 'app', desktop: productApi, notifyHost: 'client' }).source, undefined,
      'a client without native notices does not connect');
  } finally {
    if (originalEventSource === undefined) delete globalThis.EventSource; else globalThis.EventSource = originalEventSource;
    if (originalLocation === undefined) delete globalThis.location; else Object.defineProperty(globalThis, 'location', originalLocation);
    if (originalDesktop === undefined) delete globalThis.dshDesktop; else Object.defineProperty(globalThis, 'dshDesktop', originalDesktop);
  }
});
