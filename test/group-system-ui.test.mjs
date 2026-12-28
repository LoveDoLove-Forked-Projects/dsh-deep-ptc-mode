import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import { createTeamView } from '../src/client/team-view.js';
import { createDictionaries } from '../src/client/i18n.js';
import { world, first } from './group-system-harness.mjs';

const dicts=createDictionaries();
const textOf = node => node == null ? '' : typeof node === 'string' ? node : Array.isArray(node) ?
  node.map(textOf).join('') : (node.children ?? []).map(textOf).join('');
async function render(t, h, language='zh', surfaces=['board']) {
  const original=globalThis.fetch;
  const posts=[];
  let view, team;
  const dictionary=dicts[language];
  const translate=key=>dictionary[key] || key;
  const {TeamProgressView,ApprovalTray}=createTeamView({React,h:React.createElement,tf:(_t,k)=>translate(k),
    useGroupState:()=>({state:{team}}),MEMBER_NAME:{codex:'Codex',claude:'Claude'}});
  const update=async (id='main')=>{
    team={ ...await h.read('user','list'),sessionId:h.session.id };
    const element=React.createElement(React.Fragment,null,...surfaces.map(key =>
      React.createElement(key==='board'?TeamProgressView:ApprovalTray,{key,sessionId:id,t:translate,team})));
    await act(async()=>{ if (view) view.update(element); else view=Renderer.create(element); });
  };
  globalThis.fetch=async (_,req)=>{
    const input=JSON.parse(req.body);
    posts.push(input);
    const res=await h.service.write(h.session,h.service.actorFor(h.session,'user'),input);
    return {ok:res.ok,status:res.ok?200:409,json:async()=>res};
  };
  t.after(async()=>{ globalThis.fetch=original; await act(async()=>view?.unmount()); });
  await update();
  function find(key) {
    return view.root.findAllByType('button').find(node=>node.children.includes(translate(key)));
  }
  const click=async key=>{
    const button=find(key);
    assert.ok(button && !button.props.disabled, key+' available');
    await act(async()=>{ await button.props.onClick(); });
    await h.settle();
    await update();
  };
  return {posts,view,click,find,update,content:()=>textOf(view.toJSON())};
}

for (const lang of ['zh','en']) test('plan builder preview, user authorization and revocation ('+lang+')',async t=>{
  const h=await world(t);
  await h.create('codex',['claude']);
  const ui=await render(t,h,lang);
  await ui.click('gs_preview');
  assert.equal(ui.posts[0].op,'plan.preview');
  assert.ok(ui.content().includes('Codex'));
  assert.equal(h.calls.length,0);
  await ui.click('gs_publish');
  assert.equal(h.state().system.plan.status,'pending');
  assert.equal(h.calls.length,0);
  const auth=ui.find('gs_authorize');
  await act(async()=>{ await Promise.all([auth.props.onClick(),auth.props.onClick()]); });
  await h.settle();
  await ui.update();
  assert.equal(ui.posts.filter(p=>p.op==='plan.authorize').length,1);
  assert.equal(h.calls.length,1);
  assert.ok(ui.content().includes(dicts[lang].gs_finished));
  await ui.click('gs_revoke');
  assert.equal(h.state().system.plan.status,'revoked');
  assert.equal(ui.find('gs_authorize'),undefined);
});

test('plan preview includes OpenCode as a built-in owner and reviewer without starting work', async t=>{
  const h=await world(t);
  await h.create('opencode',['codex']);
  await h.create('codex',['opencode']);
  const ui=await render(t,h);
  await ui.click('gs_preview');
  assert.deepEqual(ui.posts[0].plan.rules.map(rule=>rule.action),[
    {start:'W1',target:'opencode'},{review:'W1',target:'codex'},
    {start:'W2',target:'codex'},{review:'W2',target:'opencode'},
  ]);
  assert.equal(h.calls.length,0);
});

test('a plan cannot be approved from a different session or while paused', async t=>{
  const h=await world(t);
  await h.create('codex');
  await h.publish({rules:[first]},false);
  const ui=await render(t,h);
  assert.equal(ui.find('gs_authorize').props.disabled,false);
  h.live.execution.state='paused';
  await ui.update();
  assert.equal(ui.find('gs_authorize').props.disabled,true);
  await ui.update('other');
  assert.equal(ui.find('gs_authorize'),undefined);
  assert.doesNotMatch(ui.content(),/Work codex/);
  assert.deepEqual(ui.posts,[]);
});

test('the same request follows the user across chat tabs, but not across sessions or plan revisions',async t=>{
  const h=await world(t);
  await h.create('codex');
  const ui=await render(t,h,'zh',['chat','member']);
  assert.equal(ui.content(),'');
  await h.publish({title:'first',rules:[first]},false);
  await ui.update();
  assert.match(ui.content(),/Codex · 计划授权请求/u);
  assert.match(ui.content(),/first/u);
  const old = ui.find('gs_authorize').props.onClick;
  await ui.click('gs_later');
  assert.equal(ui.find('gs_authorize'),undefined);
  assert.equal(ui.view.root.findAllByProps({'data-collapsed':''}).length,2);
  await h.doItem('codex','progress','W1',{done:'report, not a decision'});
  await ui.update();
  assert.ok(ui.find('gs_reopen'));
  assert.equal(ui.posts.length,0);
  await ui.update('other');
  assert.equal(ui.content(),'');
  await h.publish({title:'second',rules:[first]},false);
  await ui.update();
  assert.ok(ui.find('gs_authorize'));
  assert.match(ui.content(),/second/u);
  assert.doesNotMatch(ui.content(),/first/u);
  await act(async()=>{await old();});
  assert.equal(h.state().system.plan.status,'pending');
  assert.equal(h.calls.length,0);
  h.live.execution.state='paused';
  await ui.update();
  assert.ok(ui.find('gs_authorize').props.disabled);
  await ui.click('gs_reject');
  assert.equal(h.state().system.plan.status,'rejected');
  assert.equal(ui.content(),'');
  assert.equal(h.calls.length,0);
});

test('chat and team progress share one submission lock; a late rejection cannot revoke granted work',async t=>{
  const h=await world(t);
  await h.create('codex');
  await h.publish({rules:[first]},false);
  const ui=await render(t,h,'en',['chat','board']);
  const actions=ui.view.root.findAllByType('button').filter(b=>b.children.includes(dicts.en.gs_authorize));
  assert.equal(actions.length,2);
  await act(async()=>{await Promise.all(actions.map(b=>b.props.onClick()));});
  await h.settle();
  assert.equal(ui.posts.length,1);
  assert.equal(h.calls.length,1);
  assert.equal((await h.write('user','plan.reject',h.bounds())).error.code,'conflict');
  assert.equal(h.state().system.plan.status,'active');
  await ui.update();
  assert.equal(ui.view.root.findAllByProps({'data-dpt-authorization':'plan'}).length,0);
  assert.ok(ui.find('gs_revoke'));
});

test('parallel approve and decline in separate clients settle the exact pending revision once',async t=>{
  for(const firstOp of ['plan.reject','plan.authorize']) {
    const h=await world(t);
    await h.create('codex');
    await h.publish({rules:[first]},false);
    assert.equal((await h.write('codex','plan.reject',h.bounds())).error.code,'forbidden');
    const [win,lose]=await Promise.all([firstOp,firstOp==='plan.reject'?'plan.authorize':'plan.reject']
      .map(op=>h.write('user',op,h.bounds())));
    await h.settle();
    assert.equal(win.ok,true);
    assert.equal(lose.error.code,'conflict');
    assert.equal(h.calls.length,Number(firstOp==='plan.authorize'));
  }
});

test('a one-time help card is directly actionable without granting plan rights',async t=>{
  const h=await world(t);
  await h.ok('codex','help.ask',{to:'claude',title:'Check a detail',body:'Review only',taskVersion:1,leaderRev:1});
  const ui=await render(t,h,'zh',['chat']);
  assert.match(ui.content(),/Codex → Claude/u);
  assert.match(ui.content(),/Review only/u);
  assert.equal(ui.find('gs_authorize'),undefined);
  await ui.click('teamAllowHelp');
  assert.equal(ui.posts[0].op,'help.decide');
  assert.equal(ui.posts[0].allow,true);
  assert.equal(ui.content(),'');
  assert.equal((await h.read('claude')).inbox.length,1);
  assert.equal(h.state().system?.plan,undefined);
});
