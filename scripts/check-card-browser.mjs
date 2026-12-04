// Optional offline smoke test. Arguments: package root, test dependency root.
// React 18, ReactDOM 18 and playwright-core are only needed by this harness.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const pkg = resolve(process.argv[2] ?? '.');
const deps = createRequire(join(resolve(process.argv[3] ?? '.'), 'probe.cjs'));
const plugin = name => import(pathToFileURL(join(pkg, 'lib', name + '.mjs')).href);
const { briefRecord, foldBrief, briefView, BRIEF_EVENT } = await plugin('brief-state');
const { blankBrief } = await plugin('task-brief');
const { chromium } = deps('playwright-core');
const browser = await chromium.launch({ channel: process.env.PTC_BROWSER_CHANNEL || 'msedge', headless: true });

// Register the released client in a small conversation host. Event handling,
// projection selection, DOM visibility checks and fetches use the real bundle.
function mount() {
  const kind = 'deep-ptc-task-brief';
  let definition, entry, bridge;
  const ctx = {
    uiConversation: { events: { register(d) { if (d.kind === kind) definition = d; } } },
    locale: { bind: () => (key, values) => key + JSON.stringify(values ?? {}), register() {} },
    effect: fn => fn(), configForms: { get: () => undefined, whileServed: (_, fn) => fn() },
    remote: { commands: {} }, inject: (_, fn) => fn(ctx),
    slots: { inject: (_, fn) => fn(), register(slot, render) {
      if (slot.key === kind) entry = { slot, render };
      if (slot.id === 'deep-ptc-session') bridge = render;
      return () => {};
    } },
  };
  window.plugin.apply(ctx);
  const root = ReactDOM.createRoot(document.getElementById('root'));
  window.draw = ({ events, view, session }) => {
    const matches = events.map(event => ({ event, location: { kind: 'session' } }));
    const { id } = definition.match[events[0].type](events[0]);
    const node = definition.buildViewNode({ start: matches[0], matches, id, key: kind + id });
    const header = React.createElement(bridge, { sessionId: session, useProjection: () => undefined });
    const card = React.createElement(entry.render, { ...entry.slot.inject(session), node, useProjection: () => view });
    ReactDOM.flushSync(() => root.render(React.createElement(React.Fragment, null, header, card)));
  };
}

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const receipts = [], views = [], errors = [], events = [];
  let state = blankBrief();
  function update(text) {
    const item = { id: 'G1', section: 'goal', basis: 'user', status: 'open', text, quote: text, from: 'm1' };
    const data = briefRecord({ ...state, rev: state.rev + 1, items: [item] });
    const event = { type: BRIEF_EVENT, seq: 12 + events.length, data };
    events.push(event);
    state = foldBrief(state, event);
    return briefView(state);
  }
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' });
    if (path === '/deep-ptc/brief/view') return route.fulfill({ json: { ok: true, view: briefView(state) } });
    if (path === '/deep-ptc/cards/received') {
      const body = route.request().postDataJSON();
      if (body.viewing) views.push(body.sessionId);
      else receipts.push(body);
      return route.fulfill({ json: { ok: true } });
    }
    return route.abort();
  });
  await page.goto('http://127.0.0.1/');
  for (const name of ['react', 'react-dom']) {
    await page.addScriptTag({ path: join(dirname(deps.resolve(name)), 'umd', name + '.production.min.js') });
  }
  await page.evaluate(() => { window.__ModuleLoader__ = { load: d => { window.plugin = d.factory(() => React); } }; });
  await page.addScriptTag({ path: join(pkg, 'lib/client.js') });
  await page.evaluate(mount);
  const draw = (view, session = 'A') => page.evaluate(args => window.draw(args), { events, view, session });
  const nextReceipt = () => page.waitForResponse(r => r.url().endsWith('/cards/received') && !!r.request().postDataJSON().key);
  const first = update('First draft');
  update('Second draft');
  const recovery = nextReceipt();
  await draw(first);
  assert.match(await page.locator('main').innerText(), /Second draft/u);
  assert.equal(await page.getByRole('radio').count(), 0);
  await recovery;
  assert.ok(await page.getByRole('radio').count() > 0);
  assert.deepEqual(receipts, [{ sessionId: 'A', key: 'brief:2' }]);
  assert.ok(views.includes('A'));

  await page.locator('main').evaluate(node => { node.hidden = true; });
  await draw(update('Third draft'));
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(receipts.length, 1);
  const visible = nextReceipt();
  await page.locator('main').evaluate(node => { node.hidden = false; });
  await visible;
  assert.deepEqual(receipts.at(-1), { sessionId: 'A', key: 'brief:3' });
  const switched = page.waitForResponse(r => r.url().endsWith('/cards/received') && r.request().postDataJSON().sessionId === 'B');
  await draw(undefined, 'B');
  await switched;
  assert.ok(views.includes('B'));
  assert.equal(await page.getByRole('radio').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: browser fallback, automatic refresh, live takeover, hidden container and session switch');
} finally { await browser.close(); }
