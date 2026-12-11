import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { detectCli, detectClis } from '../lib/group/cli-detect.mjs';
import { augmentedPath } from '../lib/group/platform-probe.mjs';
import { installGroupRoutes, GROUP_CLIS_PATH, GROUP_STATE_PATH } from '../lib/group/group-routes.mjs';

const noProbes = { windowsPathDirs: () => [], macPathDirs: () => [], msixCodexPath: () => '', npmGlobalRoot: () => '' };
const winEnv = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' };

// ---------------------------------------------------------------------------------------------------
// Cross-platform discovery: MSIX desktop Codex, registry/shell PATH, official agy dir, npm prefix,
// explicit overrides, and the exception-free contract.
// ---------------------------------------------------------------------------------------------------

test('Windows: Codex desktop MSIX package is discovered even when not on PATH', () => {
  const msix = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0_x64__abc\\app\\resources\\codex.exe';
  const row = detectCli('codex', {
    platform: 'win32', home: 'C:\\Users\\u', env: winEnv, where: () => [],
    exists: p => p === msix,
    probes: { ...noProbes, msixCodexPath: () => msix },
  });
  assert.equal(row.available, true);
  assert.equal(row.source, 'msix-desktop');
  assert.equal(row.path, msix);
});

test('Windows: a custom install dir recovered from the registry PATH is discovered (agy on D:)', () => {
  const list = detectClis({
    platform: 'win32', home: 'C:\\Users\\u', env: winEnv, where: () => [],
    exists: p => p === 'D:\\agy\\bin\\agy.exe',
    probes: { ...noProbes, windowsPathDirs: () => ['D:\\agy\\bin'] },
  });
  const agy = list.find(row => row.id === 'antigravity');
  assert.equal(agy.available, true);
  assert.equal(agy.source, 'path-registry');
  assert.equal(agy.path, 'D:\\agy\\bin\\agy.exe');
});

test('Windows: the official agy default dir (%LOCALAPPDATA%\\agy\\bin) is discovered', () => {
  const def = 'C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe';
  const row = detectCli('antigravity', {
    platform: 'win32', home: 'C:\\Users\\u', env: winEnv, where: () => [],
    exists: p => p === def, probes: noProbes,
  });
  assert.equal(row.available, true);
  assert.equal(row.source, 'agy-default');
});

test('explicit override wins: env var beats config, config beats auto-detection', () => {
  const exists = p => ['C:\\auto\\codex.exe', 'C:\\config\\codex.exe', 'C:\\env\\codex.exe'].includes(p);
  const base = { platform: 'win32', home: 'C:\\Users\\u', env: winEnv, exists,
    where: name => name === 'codex' ? ['C:\\auto\\codex.exe'] : [], probes: noProbes };
  assert.equal(detectCli('codex', { ...base, customPaths: { codex: 'C:\\config\\codex.exe' } }).source, 'config');
  assert.equal(detectCli('codex', { ...base, env: { ...winEnv, DEEP_GROUP_CODEX_PATH: 'C:\\env\\codex.exe' },
    customPaths: { codex: 'C:\\config\\codex.exe' } }).source, 'env');
  assert.equal(detectCli('codex', base).source, 'path');
});

test('macOS: path_helper / login-shell PATH and Homebrew prefix are searched', () => {
  const row = detectCli('codex', {
    platform: 'darwin', home: '/Users/u', env: {}, where: () => [],
    exists: p => p === '/opt/homebrew/bin/codex',
    probes: { ...noProbes, macPathDirs: () => ['/opt/homebrew/bin', '/usr/local/bin'] },
  });
  assert.equal(row.available, true);
  assert.equal(row.source, 'path-registry');
  const agy = detectCli('antigravity', {
    platform: 'darwin', home: '/Users/u', env: {}, where: () => [],
    exists: p => p === '/Users/u/.local/bin/agy', probes: noProbes,
  });
  assert.equal(agy.available, true);
  assert.equal(agy.source, 'local-bin');
});

test('a custom npm global prefix is respected on POSIX', () => {
  const row = detectCli('claude', {
    platform: 'linux', home: '/home/u', env: {}, where: () => [],
    exists: p => p === '/custom/npm/bin/claude',
    probes: { ...noProbes, npmGlobalRoot: () => '/custom/npm' },
  });
  assert.equal(row.available, true);
  assert.equal(row.source, 'npm-global');
});

test('detection is exception-free: throwing probes degrade to unavailable, never crash', () => {
  const boom = { windowsPathDirs: () => { throw new Error('reg fail'); }, macPathDirs: () => { throw new Error('shell fail'); },
    msixCodexPath: () => { throw new Error('ps fail'); }, npmGlobalRoot: () => { throw new Error('npm fail'); } };
  const list = detectClis({ platform: 'win32', home: 'C:\\Users\\u', env: winEnv, where: () => [], exists: () => false, probes: boom });
  assert.equal(list.length, 3);
  assert.ok(list.every(row => row.available === false));
});

test('augmentedPath merges host PATH, discovered dirs and defaults without duplicates', () => {
  const path = augmentedPath({ platform: 'darwin', env: { PATH: '/usr/bin:/opt/homebrew/bin' }, pathDirs: ['/opt/homebrew/bin', '/Users/u/.local/bin'] });
  const parts = path.split(':');
  assert.ok(parts.includes('/usr/bin'));
  assert.ok(parts.includes('/Users/u/.local/bin'));
  assert.equal(parts.filter(p => p === '/opt/homebrew/bin').length, 1);
});

// ---------------------------------------------------------------------------------------------------
// Fault isolation: Deep Group routes never throw into the host webServer, even when the manager is
// missing (core layer failed) or a probe errors. Other features keep working.
// ---------------------------------------------------------------------------------------------------

function routeHarness(service) {
  const routes = new Map();
  const server = { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } };
  const ctx = { get: name => name === 'webServer' ? server : undefined, logger: { warn() {} } };
  const dispose = installGroupRoutes(ctx, service);
  return { routes, dispose };
}
function request(method, url) { const s = new EventEmitter(); s.method = method; s.url = url; return s; }
function response() {
  const out = { status: 0, body: '' };
  out.writeHead = status => { out.status = status; };
  out.end = chunk => { out.body += chunk ?? ''; };
  out.write = chunk => { out.body += chunk ?? ''; };
  return out;
}

test('routes degrade gracefully when the group manager is unavailable', () => {
  const h = routeHarness({ enabled: () => true, get manager() { return undefined; } });
  const res = response();
  h.routes.get(GROUP_CLIS_PATH)(request('GET', GROUP_CLIS_PATH), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).clis, []);
  const stateRes = response();
  h.routes.get(GROUP_STATE_PATH)(request('GET', `${GROUP_STATE_PATH}?sessionId=s1`), stateRes);
  assert.equal(stateRes.status, 200);
  assert.equal(JSON.parse(stateRes.body).ok, true);
  h.dispose();
});

test('routes contain a throwing probe instead of crashing the host webServer', () => {
  const h = routeHarness({ enabled: () => true, manager: { listClis() { throw new Error('probe blew up'); }, snapshotOf() { throw new Error('state blew up'); }, subscribe: () => () => {} } });
  const res = response();
  h.routes.get(GROUP_CLIS_PATH)(request('GET', GROUP_CLIS_PATH), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).clis, []);
  const stateRes = response();
  h.routes.get(GROUP_STATE_PATH)(request('GET', `${GROUP_STATE_PATH}?sessionId=s1`), stateRes);
  assert.equal(stateRes.status, 200);
  assert.equal(JSON.parse(stateRes.body).state, undefined);
  h.dispose();
});