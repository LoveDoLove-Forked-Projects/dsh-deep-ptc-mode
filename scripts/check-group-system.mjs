// Offline RC Web host integration. Only detection and the native executables are
// replaced in the test copy. Never start a signed-in model or use a real profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '../lib/creative/virtual-client.mjs';
import { callBridge } from '../lib/group/mcp-server.mjs';

const src = path.resolve(import.meta.dirname, '..');
assert.ok(process.env.PTC_RUNTIME_MODULES, 'Set PTC_RUNTIME_MODULES to an isolated npm installation');
const modules = path.resolve(process.env.PTC_RUNTIME_MODULES);
const cli = path.join(modules, '@deepseek-ai/dsh/lib/bin.js');
assert.ok(fs.existsSync(cli));
const root = path.dirname(modules);
const test = fs.mkdtempSync(path.join(root, 'gs-web-'));
const home = path.join(test, 'dsh'), profile = path.join(home, 'profiles/web'), user = path.join(test, 'user');
const packageRoot = process.env.GS_PACKAGE_ROOT ? path.resolve(process.env.GS_PACKAGE_ROOT) : src;
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const local = JSON.parse(fs.readFileSync(path.join(src,'package.json'),'utf8'));
assert.equal(manifest.name,local.name);
assert.deepEqual(manifest.files,local.files);
const dir = path.join(profile, 'node_modules', manifest.name);
const clean = text => text.replace(/https?:\/\/\S+/gu, '[url]').replaceAll(test, '$TEST');
const env = { HOME:user, USERPROFILE:user, DSH_HOME:home, APPDATA:user, LOCALAPPDATA:user, NO_COLOR:'1' };
for (const k of ['PATH','SystemRoot','ComSpec','PATHEXT','TEMP','TMP','WINDIR','ProgramFiles','LANG']) if (process.env[k]) env[k] = process.env[k];
let server, output = '', http, sessionId, last, url;
async function until(probe, n=200) {
  for (let i = 0; i < n && server.exitCode === null; i++) {
    const res = await probe();
    if (res) return res;
    await wait(150);
  }
  throw Error('Host or condition timed out: ' + clean(output).slice(-1400));
}
async function start() {
  output = '';
  server = spawn(process.execPath, [cli,'--profile','web','--port','0','--host','127.0.0.1','--no-open'],
    { cwd:test, env, windowsHide:true, stdio:['ignore','pipe','pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', b => { output += b.toString(); });
  url = await until(() => output.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s"'<>]*/u)?.[0], 600);
  http = await connect(url);
}
async function stop() {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const done = once(server,'exit');
    server.kill();
    await done;
  }
}
async function request(api, body) {
  const route = '/deep-ptc/group/' + api + (body ? '' : '?sessionId=' + sessionId);
  const response = await fetch(http.origin + route, { method:body ? 'POST':'GET',
    headers:{ cookie:http.cookie, origin:http.origin, 'content-type':'application/json' },
    body:body && JSON.stringify({ sessionId, ...body }), signal:AbortSignal.timeout(15000) });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw Error(api + ' ' + (body?.op ?? '') + ': ' + JSON.stringify(data.error));
  return data;
}
const team = body => request('team', body);
const act = body => request('action', body);
const read = async () => last = (await team()).data;
const check = fn => until(async () => fn(await read()));
try {
  fs.mkdirSync(user);
  fs.mkdirSync(dir, { recursive:true });
  for (const f of ['package.json', ...manifest.files, 'node_modules/js-yaml', 'node_modules/argparse']) {
    fs.cpSync(path.join(f.startsWith('node_modules/') ? src : packageRoot, f), path.join(dir, f), { recursive:true });
  }
  fs.writeFileSync(path.join(profile,'package.json'), JSON.stringify({name:'dsh-profile-web', private:true,
    dependencies:{[manifest.name]:manifest.version}, dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',manifest.name]}}}));
  fs.copyFileSync(path.join(src,'scripts/group-system-fixture.mjs'), path.join(dir,'lib/fixture.mjs'));
  const entry = path.join(dir,'lib/index.mjs');
  const code = fs.readFileSync(entry,'utf8');
  assert.ok(code.includes('applyDeepGroup(ctx, { host,'));
  const browser = !!process.env.GS_BROWSER_MODULE;
  if (browser) fs.appendFileSync(path.join(dir,'cordis.patch.yml'), '\n- id: subagent-model-selection-settings\n  config:\n    enabled: true\n    allowedModels:\n      - provider: deep-group-codex\n        model: fixture-review\n');
  fs.writeFileSync(entry, "import { fixture, setupBoard, localModel } from './fixture.mjs';\n" +
    code.replace('applyDeepGroup(ctx, { host,','applyDeepGroup(ctx, { ...fixture, host,')
      .replace('installLayers(ctx, config);', 'installLayers(ctx, config); localModel(ctx);' + (browser ? ' setupBoard(ctx);' : '')));
  await start();
  ({ sessionId } = await http.call('session/create',{request:{agentPreset:'deep-ptc',cwd:test}},AbortSignal.timeout(30000)));
  if (browser) await until(async()=> fs.existsSync(path.join(home,'model-checks.txt')) &&
    !(await http.call('session/state',{request:{sessionId}})).running);
  if (browser && process.argv.includes('--native-chat')) {
    await (await import('./check-group-system-browser.mjs')).authorize(url,undefined,{ native:true });
    await check(b=>b.task.status==='done' && b.items.some(i=>i.phase==='accepted'));
    console.log('PASS native UI task, delegated work, accepted delivery, and completed main task');
  } else {
  for (const member of ['codex','claude']) await act({op:'wake',member});
  await team({op:'leader.set',leader:'codex',leaderRev:0});
  await act({op:'send',member:'codex',text:'propose-fixture'});
  await check(b => b.decision?.id && !b.roster.find(m => m.id === 'codex').busy);
  const line = '/deep-ptc-card-act ' + JSON.stringify({action:'answer',id:last.decision.id,rev:last.decision.rev,
    via:'dock',sessionId,answers:{decision:'confirm'}});
  await http.call('commands/execute',{agentId:sessionId,line,submittedAttachments:[]},AbortSignal.timeout(30000));
  await check(b => b.task.status === 'confirmed');
  await team({op:'item.create',title:'并发模块',owner:'codex',reviewers:['claude']});
  await team({op:'item.create',title:'集成测试',owner:'dsh',reviewers:['codex'],dependsOn:['W1']});
  const propose = async () => {
    await act({op:'send',member:'codex',text:'plan-fixture',taskVersion:last.task.version});
    await check(b => b.system.status === 'pending' && !b.roster.find(m => m.id === 'codex').busy);
    assert.equal(last.system.dispatches.length,0);
    console.log('PASS live task confirmation, Leader preview, no dispatch before permission');
  };
  if (browser) await (await import('./check-group-system-browser.mjs')).authorize(url,propose);
  else {
    await propose();
    await team({op:'plan.authorize',opId:'allow-1',taskVersion:last.task.version,leaderRev:last.leaderRev,expectRev:last.system.planRev});
  }
  await check(b => b.system.dispatches.some(d => d.stage === 'uncertain') ||
    b.items[0]?.phase === 'accepted' && b.system.dispatches.length === 3 && b.system.dispatches.every(d => d.stage === 'finished'));
  assert.ok(last.system.dispatches.every(d => d.stage === 'finished'));
  assert.deepEqual(last.system.dispatches.map(d => d.target).sort(),['claude','codex','dsh']);
  const modelCalls = () => {
    const records = fs.readFileSync(path.join(home,'model-checks.txt'),'utf8').trim().split('\n').map(JSON.parse);
    const auxiliary = records.filter(r => r.purpose !== 'conversation');
    if (auxiliary.length) console.log('Host auxiliary calls', auxiliary.map(r => r.purpose));
    assert.ok(auxiliary.every(r => r.purpose === 'session-title'),JSON.stringify(auxiliary));
    const turns = records.filter(r => r.purpose === 'conversation').map(r=>r.work);
    if (browser) assert.equal(turns.shift(),null,'one explicit fixture-opening turn');
    return turns;
  };
  assert.deepEqual(modelCalls(),['W2']);
  console.log('PASS one start, one independent review, and one DSH turn through the real loop and offline adapter');
  const {result:{pairingFile}} = await team({op:'pair',id:'x-observer',label:'test',scopes:['read']});
  const seq = (await read()).seq;
  await stop();
  if (browser) fs.writeFileSync(entry, fs.readFileSync(entry,'utf8').replace('setupBoard(ctx);',''));
  await start();
  let reconnectError;
  const view = await until(async () => {
    try { return await callBridge('deep_group_team',{op:'overview'},{pairingFile}); }
    catch (e) { reconnectError = e; return false; }
  }, 85).catch(e => { throw reconnectError ?? e; });
  assert.equal(view.seq,seq);
  assert.equal(view.system.plan,undefined);
  await wait(1000);
  assert.equal((await read()).system.dispatches.length,3);
  assert.deepEqual(modelCalls(),['W2']);
  assert.equal(last.items[0].phase,'accepted');
  assert.equal(last.seq,seq);
  console.log('PASS restart, scoped reads and no replay');
  // Replace the Leader, leave the main task open and verify the legacy 700 ms
  // continuation cannot steal an extra turn before or after the one allowed wake.
  await team({op:'leader.set',leader:'dsh',leaderRev:last.leaderRev});
  await team({op:'item.create',title:'Leader-owned work',owner:'dsh',reviewers:['claude']});
  const fresh = await read();
  assert.equal(fresh.system.status,'stale');
  const change = { taskVersion:fresh.task.version,leaderRev:fresh.leaderRev,expectRev:fresh.system.planRev,
    plan:{rules:[{ id:'lead', when:{open:'W3'}, action:{start:'W3',target:'dsh'} }]} };
  const preview = await team({op:'plan.preview',...change});
  const published = await team({op:'plan.commit',...change,token:preview.result.token,opId:'replace'});
  const sign = {op:'plan.authorize',opId:'allow-2',taskVersion:fresh.task.version,leaderRev:fresh.leaderRev,expectRev:published.result.planRev};
  await team({op:'quota.set',member:'dsh',unit:'percent',value:0});
  await team(sign);
  await check(b => b.system.entries.some(r => r.reason === 'quota-empty'));
  await wait(1150);
  assert.equal(modelCalls().length,1);
  await team({op:'quota.set',member:'dsh',unit:'percent',value:65});
  await check(b => b.system.dispatches.some(d => d.rule === 'lead' && d.stage === 'finished'));
  await wait(1550);
  assert.deepEqual(modelCalls(),['W2','W3']);
  assert.equal((await read()).system.usage.total,4);
  console.log('PASS DSH Leader: quota stop, one recovery, no continuation polling');
  await team({...sign,op:'plan.revoke',opId:'stop-2'});
  const taskControl = async op => {
    const rev=(await read()).execution.rev;
    const line='/deep-ptc-task-control ' + JSON.stringify({op, sessionId, rev, via:'panel'});
    const result=await http.call('commands/execute',{agentId:sessionId,line,submittedAttachments:[]},AbortSignal.timeout(30000));
    assert.equal(result.result.kind,'success');
  };
  await taskControl('pause');
  await taskControl('resume');
  await wait(1050);
  assert.equal((await read()).system.status,'revoked');
  assert.deepEqual(modelCalls(),['W2','W3'],'resuming the main task does not revive revoked automation');
  console.log('PASS revoke, pause and resume without a legacy auto-continuation');
  await act({op:'wake',member:'antigravity'});
  for (const [leader,owner,itemId] of [['claude','antigravity','W4'],['antigravity','codex','W5']]) {
    const previous=await read();
    await team({op:'leader.set',leader,leaderRev:previous.leaderRev});
    await act({op:'send',member:leader,text:'lead-fixture',taskVersion:previous.task.version});
    await check(b=>b.system.status==='pending' && b.system.planRev===previous.system.planRev+1);
    assert.equal(last.system.usage.total,previous.system.usage.total);
    await team({op:'plan.authorize',opId:'grant-'+leader,taskVersion:last.task.version,
      leaderRev:last.leaderRev,expectRev:last.system.planRev});
    await check(b=>b.items.find(w=>w.id===itemId)?.phase==='accepted' &&
      b.system.dispatches.filter(d=>d.itemId===itemId && d.stage==='finished').length===2);
    assert.equal(last.briefs[0].receipts[owner]?.status,'acknowledged');
    assert.equal(last.system.usage.total,previous.system.usage.total+2);
    assert.deepEqual(modelCalls(),['W2','W3']);
    console.log('PASS Leader',leader,'owner',owner,'scoped brief, receipt, independent review');
  }
  }
} catch (err) {
  if (http && sessionId) {
    const page = await http.call('session/events',{request:{ address:{kind:'session',sessionId},maxMessages:300 }},AbortSignal.timeout(5000)).catch(()=>null);
    if (page) console.error(clean(JSON.stringify(page.records.flatMap(r => {
      const e = r.event ?? r;
      return ['turn/end','turn/start','user/message','model/select','step/end','step/start'].includes(e.type) ?
        [[e.type,e.data?.reason?.kind,e.data?.source?.kind,e.data?.reason?.error?.message?.slice(0,500)]] : [];
    }))).slice(-950));
  }
  console.error(clean(JSON.stringify({ status:last?.task?.status, plan:last?.system?.status,
    dispatches:last?.system?.dispatches?.map(d=>[d.stage,d.error]), output:clean(output).slice(-800) })));
  throw err;
} finally {
  await stop();
  if (path.dirname(test) === root && path.basename(test).startsWith('gs-web-')) fs.rmSync(test,{recursive:true,force:true,maxRetries:5});
}
