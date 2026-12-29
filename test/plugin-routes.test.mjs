// The plugin's own HTTP routes (alert sounds, skill list) must exist on the web host, where the web
// server mounts after this plugin: apply() has to wait for it rather than read it once. Reading it once
// left /deep-ptc/sounds answering 404 there while /deep-ptc/skills, which waited, worked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'deep-ptc-routes-'));
process.env.DSH_HOME = home;
const { installLayers: apply, Config } = await import('../lib/index.mjs');

test.after(() => rmSync(home, { recursive: true, force: true }));

test('both plugin routes register once the web server mounts after the plugin', async () => {
  const injections = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    plugin: () => ({ await: async () => {}, dispose: async () => {} }),
    effect: run => run(),
    on: () => () => {},
    // No web server yet when apply() runs, as on the web host.
    get: () => undefined,
    inject: (names, callback) => { injections.push({ names, callback }); },
    agentPresets: { register: async () => () => {}, readDocument: async () => undefined, list: async () => [], compositionInventory: async () => [] },
  };
  await apply(ctx, Config({}));

  const routes = [];
  const server = { register: route => { routes.push(route.path); return () => {}; } };
  const child = { get: name => (name === 'webServer' ? server : undefined), effect: run => run(), logger: ctx.logger };
  for (const { names, callback } of injections) if (names.length === 1 && names[0] === 'webServer') callback(child);
  assert.deepEqual(routes.sort(), [
    '/deep-ptc/cards/received',
    '/deep-ptc/group/action',
    '/deep-ptc/group/clis',
    '/deep-ptc/group/models',
    '/deep-ptc/group/options',
    '/deep-ptc/group/state',
    '/deep-ptc/group/stream',
    '/deep-ptc/group/team',
    '/deep-ptc/notices/open',
    '/deep-ptc/skills',
    '/deep-ptc/sounds',
    '/deep-ptc/task/advice',
    '/deep-ptc/task/view',
  ]);
});
