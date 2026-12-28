import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createGroupCatalog } from '../lib/group/group-catalog.mjs';
import { detectCli, detectClis } from '../lib/group/cli-detect.mjs';
import { augmentedPath } from '../lib/group/platform-probe.mjs';
import { spawnSpecFor } from '../lib/group/cli-process.mjs';
import { installGroupRoutes, GROUP_CLIS_PATH, GROUP_STATE_PATH } from '../lib/group/group-routes.mjs';

const noProbes = { windowsPathDirs: () => [], macPathDirs: () => [], msixCodexPath: () => '', npmGlobalRoot: () => '' };
const winEnv = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' };

// ---------------------------------------------------------------------------------------------------
// Cross-platform discovery: MSIX desktop Codex, registry/shell PATH, official agy dir, npm prefix,
// explicit overrides, and the exception-free contract.
// ---------------------------------------------------------------------------------------------------

test('#113: an eval-bootstrapped host can load real file workers through the catalog', () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^DEEP_GROUP_.*_PATH$/iu.test(key)) delete env[key];
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', [
    "import { detectClisAsync } from './lib/group/cli-detect-async.mjs';",
    "import { createGroupCatalog } from './lib/group/group-catalog.mjs';",
    "const customPaths = () => ({codex:process.execPath,claude:process.execPath,antigravity:process.execPath,opencode:process.execPath});",
    "const catalog = createGroupCatalog({detect:detectClisAsync,customPaths,onChange(){}});",
    "console.log(JSON.stringify((await catalog.loadClis()).map(r=>[r.id,r.source,r.path===process.execPath])));",
  ].join('\n')], { cwd: new URL('../', import.meta.url), env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(child.status, 0, child.error?.message || child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ['codex','claude','antigravity','opencode'].map(id => [id,'config',true]));
});

test('custom CLI locations accept a quoted file, a folder and an installation root on different drives', () => {
  const files = ['E:\\开发 工具\\Codex\\bin\\codex.exe', 'F:\\My Tools\\claude.cmd', 'G:\\agy\\custom.mjs', 'H:\\开发 工具\\bin\\opencode.exe'];
  const rows = detectClis({ platform: 'win32', env: winEnv, home: 'C:\\Users\\u', probes: noProbes,
    customPaths: { codex: '"E:\\开发 工具\\Codex"', claude: 'F:\\My Tools', antigravity: '"G:\\agy\\custom.mjs"', opencode: '"H:\\开发 工具"' },
    exists: p => files.includes(p) });
  assert.deepEqual(rows.map(r => r.path), files);
  assert.ok(rows.every(r => r.available && r.source === 'config'));
  assert.equal(rows[2].transport, 'node-script');
});

test('PATH handles Unicode and stale overrides, ignoring relative entries and the Antigravity GUI', () => {
  const files = ['codex.exe', 'C:\\Apps\\Antigravity.exe', 'E:\\命令 行\\codex.cmd', 'E:\\命令 行\\agy.exe'];
  const rows = detectClis({ platform: 'win32', env: { Path: ';.;"E:\\命令 行"' }, home: 'C:\\u', probes: noProbes,
    customPaths: { codex: 'D:\\old', claude: 'D:\\missing', antigravity: files[1] }, exists: p => files.includes(p) });
  assert.equal(rows[0].path, files[2]);
  assert.equal(rows[0].source, 'path');
  assert.equal(rows[1].source, 'invalid-path');
  assert.equal(rows[2].path, files[3]);
});

test('POSIX custom folders support home expansion, bin and explicit environment precedence', () => {
  for (const platform of ['darwin','linux']) {
    const files = ['/home/me/tools/bin/codex','/opt/other cli/claude','/custom/antigravity','/home/me/tools/bin/opencode'];
    const rows = detectClis({ platform, home: '/home/me', probes: noProbes, exists: p => files.includes(p),
      env: { DEEP_GROUP_CLAUDE_PATH: '/opt/other cli', DEEP_GROUP_OPENCODE_PATH: '~/tools' },
      customPaths: { codex: '~/tools', claude: '/wrong', antigravity: '/custom', opencode: '/wrong' } });
    assert.deepEqual(rows.map(r => r.path), files);
    assert.equal(rows[1].source, 'env');
    assert.equal(rows[3].source, 'env');
  }
});

test('OpenCode finds installer and package-manager paths without launching a client', () => {
  for (const [platform, home, file, source] of [
    ['linux', '/home/u', '/home/u/.opencode/bin/opencode', 'opencode-home'],
    ['darwin', '/Users/u', '/opt/homebrew/bin/opencode', 'homebrew'],
    ['win32', 'C:\\Users\\u', 'C:\\Users\\u\\.opencode\\bin\\opencode.exe', 'opencode-home'],
    ['win32', 'C:\\Users\\u', 'D:\\工具\\opencode.exe', 'path-registry'],
  ]) {
    const row = detectCli('opencode', { platform, home, env: {}, exists: p => p === file,
      probes: { ...noProbes, windowsPathDirs: () => ['D:\\工具'] } });
    assert.equal(row.name, 'OpenCode');
    assert.equal(row.path, file);
    assert.equal(row.source, source);
    assert.equal(row.available, true);
  }
});

test('Windows OpenCode follows the native executable selected by npm even with both versions installed', () => {
  const prefix = winEnv.APPDATA + '\\npm';
  const shim = prefix + '\\opencode.cmd';
  const entries = ['@opencode\\cli', 'opencode-ai'].map(pkg => 'node_modules\\' + pkg + '\\bin\\opencode.exe');
  const files = new Set([shim, ...entries.map(file => prefix + '\\' + file)]);
  const base = { platform: 'win32', home: 'C:\\Users\\u', env: winEnv, probes: noProbes, exists: p => files.has(p) };
  for (const entry of entries) {
    const headerOf = path => Buffer.from(path === shim ? '@ECHO off\r\n"%dp0%\\' + entry + '"   %*\r\n' : '');
    const row = detectCli('opencode', { ...base, headerOf });
    assert.equal(row.path, prefix + '\\' + entry);
    assert.equal(row.source, 'npm-global');
    const spec = spawnSpecFor(row, ['models'], { platform: 'win32', env: winEnv, exists: base.exists });
    assert.equal(spec.command, row.path);
    assert.equal(spec.options.windowsHide, true);
  }
  const custom = detectCli('opencode', { ...base, customPaths: { opencode: shim }, headerOf: () => Buffer.from('@custom-launcher %*') });
  assert.equal(custom.path, shim);
  assert.equal(custom.source, 'config');
});

test('OpenCode skips Desktop launchers and can use their separate CLI or another PATH entry', () => {
  const dir = winEnv.LOCALAPPDATA + '\\Programs\\OpenCode';
  const gui = dir + '\\OpenCode.exe';
  const cli = dir + '\\resources\\opencode-cli.exe';
  const files = new Set([gui.toLowerCase()]);
  const base = { platform: 'win32', home: 'C:\\Users\\u', env: { ...winEnv, Path: dir + ';D:\\工具' },
    probes: noProbes, exists: p => files.has(p.toLowerCase()) };
  const desktop = detectCli('opencode', base);
  assert.equal(desktop.appOnly, true);
  assert.equal(desktop.available, false);
  assert.match(desktop.note, /DEEP_GROUP_OPENCODE_PATH/u);
  files.add('d:\\工具\\opencode.exe');
  assert.equal(detectCli('opencode', base).path, 'D:\\工具\\opencode.exe');
  files.add(cli.toLowerCase());
  assert.equal(detectCli('opencode', { ...base, customPaths: { opencode: gui } }).path, cli);
  const mac = '/Applications/OpenCode.app/Contents/MacOS/OpenCode';
  assert.equal(detectCli('opencode', { platform: 'darwin', env: {}, home: '/Users/u', customPaths: { opencode: mac },
    probes: noProbes, exists: p => p === mac }).appOnly, true);
});

test('Windows OpenCode distinguishes a portable CLI from a same-named GUI by reading the executable header', () => {
  const headerOf = subsystem => () => {
    const bytes = Buffer.alloc(256);
    bytes.write('MZ');
    bytes.writeUInt32LE(120, 0x3c);
    bytes.write('PE', 120);
    bytes.writeUInt16LE(subsystem, 212);
    return bytes;
  };
  const select = (path, subsystem) => detectCli('opencode', {
    platform: 'win32', home: 'C:\\Users\\u', env: winEnv, customPaths: { opencode: path },
    probes: noProbes, exists: p => p === path, headerOf: headerOf(subsystem),
  });
  assert.equal(select('D:\\Tools\\opencode.exe', 2).appOnly, true);
  assert.equal(select(winEnv.LOCALAPPDATA + '\\Programs\\OpenCode\\opencode.exe', 3).available, true);
});

test('a worker failure after changing paths never reports the old executable or a missing installation', async () => {
  let path = '/one', fail = false;
  const catalog = createGroupCatalog({ customPaths: () => ({ codex: path }), onChange() {},
    detect() { if (fail) throw Error('startup failure'); return [{ id: 'codex', path, available: true }]; } });
  assert.equal((await catalog.cliRow('codex')).path, '/one');
  path = '/two';
  fail = true;
  assert.deepEqual(catalog.listClis(), []);
  const rows = await catalog.loadClis();
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => !r.available && !r.path && r.source === 'probe-error' && r.note));
  fail = false;
  assert.equal((await catalog.loadClis(true))[0].path, '/two');
});

test('#118 Windows npm Codex launches its own hidden native executable, skipping the JS grandchild', () => {
  const dir = 'D:\\My Tools\\node_modules\\@openai\\codex';
  const path = dir + '\\bin\\codex.js';
  const vendor = dir + '\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc';
  const exe = vendor + '\\bin\\codex.exe';
  const helper = vendor + '\\path';
  const env = { Path: 'C:\\Windows' };
  const opts = { platform: 'win32', arch: 'x64', env, exists: file => [path, exe, helper].includes(file) };
  for (const entry of [path, 'D:\\My Tools\\codex.cmd']) {
    for (const args of [['--help'], ['app-server', '--stdio']]) {
      const spec = spawnSpecFor({ path: entry }, args, opts);
      assert.equal(spec.command, exe);
      assert.deepEqual(spec.args, args);
      assert.equal(spec.options.windowsHide, true);
      assert.equal(spec.options.env.Path, helper + ';' + env.Path);
    }
  }
  assert.equal(spawnSpecFor({ path }, [], { ...opts, exists: () => false }).command, process.execPath);
  assert.equal(spawnSpecFor({ path: 'D:\\custom\\codex.js' }, [], opts).command, process.execPath);
  let msix = 0;
  const detected = detectClis({ platform: 'win32', env: { ...winEnv, PATH: 'D:\\My Tools' },
    probes: { ...noProbes, msixCodexPath: () => { msix++; return ''; } }, exists: p => p === 'D:\\My Tools\\codex.cmd' });
  assert.equal(detected[0].available, true);
  assert.equal(msix, 0);
});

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
  assert.equal(list.length, 4);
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

test('routes degrade gracefully when the group manager is unavailable', async () => {
  const h = routeHarness({ enabled: () => true, get manager() { return undefined; } });
  const res = response();
  await h.routes.get(GROUP_CLIS_PATH)(request('GET', GROUP_CLIS_PATH), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).clis, []);
  const stateRes = response();
  h.routes.get(GROUP_STATE_PATH)(request('GET', `${GROUP_STATE_PATH}?sessionId=s1`), stateRes);
  assert.equal(stateRes.status, 200);
  assert.equal(JSON.parse(stateRes.body).ok, true);
  h.dispose();
});

test('routes contain a throwing probe instead of crashing the host webServer', async () => {
  const h = routeHarness({ enabled: () => true, manager: { listClis() { throw new Error('probe blew up'); }, snapshotOf() { throw new Error('state blew up'); }, subscribe: () => () => {} } });
  // 2.8.7: the route waits for loadClis when the manager has it; a rejection degrades the same way.
  const asyncHarness = routeHarness({ enabled: () => true, manager: { async loadClis() { throw new Error('worker blew up'); }, listClis() { return []; } } });
  const asyncRes = response();
  await asyncHarness.routes.get(GROUP_CLIS_PATH)(request('GET', GROUP_CLIS_PATH), asyncRes);
  assert.equal(asyncRes.status, 200);
  assert.deepEqual(JSON.parse(asyncRes.body).clis, []);
  asyncHarness.dispose();
  const res = response();
  await h.routes.get(GROUP_CLIS_PATH)(request('GET', GROUP_CLIS_PATH), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body).clis, []);
  const stateRes = response();
  h.routes.get(GROUP_STATE_PATH)(request('GET', `${GROUP_STATE_PATH}?sessionId=s1`), stateRes);
  assert.equal(stateRes.status, 200);
  assert.equal(JSON.parse(stateRes.body).state, undefined);
  h.dispose();
});
