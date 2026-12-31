// node scripts/check-active-task.mjs <dir with React 18, ReactDOM 18 and playwright-core> [installed package]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const deps = createRequire(resolve(process.argv[2] ?? '.', 'test.cjs'));
const { chromium } = deps('playwright-core');
const browser = await chromium.launch({ channel: process.env.PTC_BROWSER_CHANNEL || 'msedge', headless: true, chromiumSandbox: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<main></main>');
  for (const pkg of ['react', 'react-dom']) {
    await page.addScriptTag({ path: join(dirname(deps.resolve(pkg)), 'umd', pkg + '.production.min.js') });
  }
  await page.evaluate(() => {
    window.__ModuleLoader__ = { load: definition => { window.plugin = definition.factory(() => React); } };
  });
  await page.addScriptTag({ path: resolve(process.argv[3] ?? '.', 'lib/client.js') });
  await page.evaluate(() => {
    let renderCard;
    const ctx = {
      uiConversation: { events: { register() {} } }, remote: { commands: {} },
      locale: { bind: () => key => key, register() {} }, effect: fn => fn(),
      configForms: { get: () => undefined, whileServed: (_, fn) => fn() },
      inject: (_, fn) => fn(ctx),
      slots: { inject: (_, fn) => fn(), register(slot, render) {
        if (slot.name === 'conversation.chat.node' && (slot.id ?? slot.key) === 'deep-ptc-active-task') renderCard = render;
        return () => {};
      } },
    };
    window.plugin.apply(ctx);
    const items = [
      { id: 'G1', section: 'goal', text: '核对项目设置以及任务进度，检查网页和桌面端的显示。' },
      { id: 'C1', section: 'constraint', text: 'module-' + 'x'.repeat(120) },
      { id: 'A1', section: 'acceptance', text: '核对结果' },
    ];
    const state = { current: 1, versions: [{ seq: 3, v: 1, via: 'auto', items }], progress: {} };
    const root = ReactDOM.createRoot(document.querySelector('main'));
    ReactDOM.flushSync(() => root.render(React.createElement(renderCard, {
      node: { data: { anchor: '3' } }, useProjection: key => key === 'deepPtcTask' ? state : undefined,
    })));
  });
  for (const width of [360, 580, 780]) for (const dark of [false, true]) {
    const result = await page.evaluate(({ width, dark }) => {
      document.body.dataset.dsDarkTheme = String(dark);
      const main = document.querySelector('main');
      main.style.width = width + 'px';
      const card = main.querySelector('.dpt-cards > .dpt-cc');
      const details = card.querySelector('details');
      details.open = false;
      const collapsed = card.offsetHeight;
      details.querySelector('summary').click();
      const body = card.querySelector('.dpt-tb-body');
      return { width, dark, body: body.offsetWidth, text: body.querySelector('.dpt-tb-main').offsetWidth,
        expanded: card.offsetHeight > collapsed, overflow: card.scrollWidth > card.clientWidth,
        background: getComputedStyle(body.querySelector('.dpt-tb-item')).backgroundColor };
    }, { width, dark });
    assert.ok(result.body >= width - 4 && result.text >= width - 110, JSON.stringify(result));
    assert.notEqual(result.background, 'rgba(0, 0, 0, 0)');
    assert.ok(result.expanded && !result.overflow);
    console.log(JSON.stringify(result));
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
