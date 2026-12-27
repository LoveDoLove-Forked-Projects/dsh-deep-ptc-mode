// Run with a dedicated npm install of @deepseek-ai/dsh. PTC_RUNTIME_MODULES is its node_modules.
// Uses a fresh loopback-only profile and an observation hook in a temporary plugin copy.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '../lib/creative/virtual-client.mjs';
import { builtinSkills } from '../lib/skill/skill-routes.mjs';

const src = path.resolve(import.meta.dirname, '..');
assert.ok(process.env.PTC_RUNTIME_MODULES, 'Set PTC_RUNTIME_MODULES to the isolated RC npm installation');
const modules = path.resolve(process.env.PTC_RUNTIME_MODULES);
const cli = path.join(modules, '@deepseek-ai/dsh/lib/bin.js');
assert.ok(fs.existsSync(cli));
const test = fs.mkdtempSync(path.join(path.dirname(modules), 'ptc-web-'));
const home = path.join(test, 'dsh'), profile = path.join(home, 'profiles/web'), user = path.join(test, 'user');
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
const dir = path.join(profile, 'node_modules', manifest.name);
const clean = text => text.replace(/https?:\/\/\S+/gu, '[url]').replaceAll(test, '$TEST');
const write = (file, object) => fs.writeFileSync(file, JSON.stringify(object));
let server, output = '';
try {
  fs.mkdirSync(user);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['package.json', ...manifest.files, 'node_modules/js-yaml', 'node_modules/argparse']) {
    fs.cpSync(path.join(src, f), path.join(dir, f), { recursive: true });
  }
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', manifest.name];
  if (process.argv.includes('--timeline')) bundles.push('@deepseek-ai/dsh-timeline');
  if (process.argv.includes('--resume')) bundles.push('@deepseek-ai/dsh-session-auto-resume');
  const search = process.argv.includes('--search');
  if (search) bundles.push('@deepseek-ai/dsh-experimental-session-search');
  write(path.join(profile, 'package.json'), { name: 'dsh-profile-web', private: true,
    dependencies: { [manifest.name]: manifest.version }, dsh: { profile: { bundles } } });
  fs.copyFileSync(path.join(src, 'scripts/rc-observer.mjs'), path.join(dir, 'lib/rc-observer.mjs'));
  const entry = path.join(dir, 'lib/index.mjs');
  const code = fs.readFileSync(entry, 'utf8');
  assert.ok(code.includes('installLayers(ctx, config);'));
  fs.writeFileSync(entry, "import { observe } from './rc-observer.mjs';\n" +
    code.replace('installLayers(ctx, config);', 'installLayers(ctx, config); observe(ctx);'));
  const env = { HOME: user, USERPROFILE: user, DSH_HOME: home, APPDATA: user, LOCALAPPDATA: user, NO_COLOR: '1' };
  for (const k of ['PATH','SystemRoot','ComSpec','PATHEXT','TEMP','TMP','WINDIR','ProgramFiles','LANG']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  server = spawn(process.execPath, [cli, '--profile','web','--port','0','--host','127.0.0.1','--no-open'],
    { cwd: test, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', b => { output += b.toString(); });
  const until = async (probe, n) => {
    for (let i = 0; i < n && server.exitCode === null; i++) {
      await wait(250);
      const ready = probe();
      if (ready) return ready;
    }
    throw Error('Host timed out or exited: ' + clean(output).slice(-1600));
  };
  const url = await until(() => output.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s"'<>]*/u)?.[0], 480);
  const client = await connect(url);
  const project = path.join(fs.realpathSync.native(test), 'project'), cwd = path.join(project, 'src');
  fs.mkdirSync(cwd, { recursive: true });
  const other = path.join(path.dirname(project), 'second-project');
  fs.mkdirSync(other);
  for (const agentPreset of search ? ['ptc', 'deep-ptc'] : ['deep-ptc', 'ptc']) {
    const created = await client.call('session/create', { request: { agentPreset, cwd } }, AbortSignal.timeout(30000));
    assert.equal(created.agentPreset, agentPreset);
    const file = path.join(home, agentPreset + '-facts.json');
    await until(() => fs.existsSync(file), 100);
    const facts = JSON.parse(fs.readFileSync(file));
    assert.ifError(facts.error ? Error(clean(facts.error)) : null);
    console.log(JSON.stringify(facts));
    assert.deepEqual(facts.direct, ['run_code']);
    assert.equal(facts.groupVisible, agentPreset === 'deep-ptc', agentPreset + ' Deep Group visibility');
    assert.ok(facts.updates > 0);
    if (agentPreset === 'ptc') continue;
    assert.equal(facts.timeline, process.argv.includes('--timeline'));
    assert.equal(facts.autoResume, process.argv.includes('--resume'));
    if (search) {
      assert.match(facts.searchResult, /projectmarkeralpha/u, 'PTC history is searchable from Deep PTC');
      for (const name of ['session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read']) {
        assert.ok(facts.bindings.includes(name), name + ' is registered');
        assert.ok(facts.searchSdk.includes(name), name + ' is visible to the model');
      }
    }
    assert.equal(facts.projectFile, 'workspace:' + facts.workspaceId, 'project cards use the registry identity');
    assert.equal(facts.workspaceRule,true);
    for (const dir of [project,cwd,other]) assert.equal(fs.existsSync(path.join(dir,'PROJECT-CARDS.md')),false);
    if (facts.reorderedFile !== undefined) {
      assert.equal(facts.reorderedFile, facts.projectFile, 'a reordered workspace keeps its attached session');
      assert.equal(facts.afterReorder, 'deferred');
    }
    assert.deepEqual(facts.layers, [true, true, true]);
    assert.equal(facts.writeDenied, true, 'hold denies a closing verdict through the RC tool pipeline');
    assert.equal(facts.sleepLock, true, 'sleep stays on until cancellation or completion');
    assert.deepEqual(facts.control, ['success', 'error', true, 'success', false]);
    assert.equal(facts.kind, 'main');
    assert.equal(facts.workspace, 'local');
    assert.deepEqual(facts.missing, []);
    assert.equal(facts.deferred, true, 'first SDK hides external schemas');
    assert.equal(facts.disclosed, true, 'load makes the selected schema visible');
    assert.equal(new Set(facts.bindings).size, facts.bindings.length);
    assert.ok(facts.matches > 0 && facts.skillSize > 0);
    const res = await fetch(client.origin + '/deep-ptc/skills/list', { signal: AbortSignal.timeout(10000),
      headers: { cookie: client.cookie, origin: client.origin } });
    assert.equal(res.status, 200);
    const { skills, origin } = await res.json();
    assert.equal(origin, 'live');
    for (const row of builtinSkills()) assert.ok(skills.some(s => s.name === row.name), row.name);
    console.log('PASS live skill catalog and binding pipeline');
  }
} finally {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  }
  fs.rmSync(test, { recursive: true, force: true, maxRetries: 4 });
}
