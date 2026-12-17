import assert from 'node:assert/strict';
import test from 'node:test';
import { world, first, review, ample } from './group-system-harness.mjs';
import { schedule } from '../lib/group-system/schedule.mjs';
import { digestFor } from '../lib/team/team-context.mjs';
import { monitorQuota, samples } from '../lib/group-system/quota.mjs';
import { memberInput } from '../lib/group-system/inputs.mjs';

test('request routing and scoped read paths never reveal the pending question to the intended peer', async t => {
  const h = await world(t);
  await h.create('codex',['claude']);
  const { requestId } = await h.ok('claude','request',{ to:'dsh',itemId:'W1',kind:'handoff',title:'unreleased text' });
  for (const [op,args] of [['overview'],['get',{itemId:'W1'}],['changes',{since:0}],['changes',{since:-1}],['list']]) {
    assert.doesNotMatch(JSON.stringify(await h.read('dsh',op,args)), /unreleased text/);
  }
  assert.equal((await h.read('codex')).inbox[0].proposedTo[0], 'dsh');
  const stale = await h.write('dsh','respond',{requestId,expectRev:99,state:'done'});
  assert.equal(stale.error.code,'forbidden');
  assert.doesNotMatch(JSON.stringify(stale),/unreleased text/);
  const route = { requestId, expectRev:1, leaderRev:1, decision:'accept' };
  assert.equal((await h.write('claude','request.route',route)).error.code,'forbidden');
  await h.ok('codex','request.route',route);
  assert.equal((await h.read('dsh')).inbox[0].title,'unreleased text');
  assert.equal((await h.write('claude','request.update',{ requestId,body:'different' })).error.code,'forbidden');
  assert.deepEqual(h.calls, []);
});

test('personal wait is owned, the Leader can inspect and lock it, and stale edits are rejected', async t => {
  const h = await world(t);
  await h.create('claude',['codex']);
  const fields = { ...h.bounds(), id:'C1', when:{ due:4000 }, action:{ remindSelf:'private-note' } };
  await h.ok('claude','personal.put', fields);
  assert.equal((await h.read('codex')).system.personal.length, 1);
  assert.doesNotMatch(JSON.stringify(await h.read('antigravity')),/private-note/);
  assert.equal((await h.write('dsh','personal.cancel',{ ...fields, expectRev:1 })).error.code, 'forbidden');
  assert.equal((await h.write('codex','personal.put',{ ...fields, reason:'update' })).error.code, 'conflict');
  await h.ok('codex','personal.put',{ ...fields,reason:'reserve',expectRev:1,locked:true });
  assert.equal((await h.write('claude','personal.put',{...fields,expectRev:2})).error.code,'forbidden');
  await h.ok('user','personal.cancel',{...fields,expectRev:2,reason:'cancel'});
  assert.equal((await h.read('claude')).system.personal[0].active,false);
  assert.equal((await h.write('dsh','personal.put',{...fields,id:'stolen',action:{resumeSelf:'W1'}})).error.code,'forbidden');
});

test('a named response resumes the owner once; receiving a message or pressing a different card does not', async t => {
  const h = await world(t);
  h.live.quotas.codex = ample;
  await h.create('codex');
  await h.doItem('codex','start','W1');
  await h.publish({rules:[first]});
  const {requestId} = await h.ok('codex','request',{kind:'handoff', to:'claude',title:'state report',version:1});
  await h.ok('codex','personal.put',{...h.bounds(),expectRev:0,id:'P1', action:{resumeSelf:'W1'},
    when:{response:{requestId,version:1,member:'claude',state:'done'}}});
  await h.ok('codex','member.wait');
  await h.ok('claude','receipt',{requestId,version:1});
  await h.settle();
  assert.equal(h.calls.length,0);
  await h.ok('claude','respond',{requestId,version:1,state:'done',text:'ready'});
  await h.settle();
  assert.deepEqual(h.calls.map(c=>c.command),['resume']);
  assert.equal(h.calls[0].target,'codex');
});

test('a replacement upstream invalidates the entire downstream chain until explicit rebinding',async t => {
  const h=await world(t);
  await h.create('codex',['claude']);
  await h.create('antigravity',['claude'],{dependsOn:['W1']});
  await h.create('dsh',['codex'],{dependsOn:['W2']});
  const approve = async (owner,id) => {
    const {deliveryId} = await h.doItem(owner,'deliver',id,{summary:'proof'});
    await h.doItem('claude','review',id,{deliveryId,verdict:'pass'});
  };
  await h.doItem('codex','start','W1');
  await approve('codex','W1');
  await h.doItem('antigravity','start','W2');
  await approve('antigravity','W2');
  await approve('codex','W1');
  const view=await h.read('user','list');
  assert.equal(view.items[1].staleInputs,true);
  assert.equal((await h.read('codex')).work[1].needsRebind,true);
  assert.equal((await h.write('dsh','start',{itemId:'W3',expectRev:1})).error.code,'blocked');
  await h.doItem('user','item.update','W2',{taskVersion:1,rebind:true});
  await h.doItem('antigravity','start','W2');
  await approve('antigravity','W2');
  await h.doItem('dsh','start','W3');
  assert.equal(h.state().items.W3.inputs.W2,'D4');
});

test('only the assigned owner can record the structural checkpoint; no matching by free text',async t=>{
  const h=await world(t);
  await h.create('antigravity',['claude'],{milestones:['interface']});
  await h.create('dsh',['codex']);
  await h.doItem('antigravity','start','W1');
  await h.publish({rules:[{id:'stage',when:{milestone:{itemId:'W1',key:'interface'}},action:{start:'W2',target:'dsh'}}]});
  await h.doItem('claude','progress','W1',{done:'interface'});
  assert.equal((await h.write('claude','progress',{itemId:'W1',milestone:'interface'})).error.code,'forbidden');
  await h.settle();
  assert.equal(h.calls.length,0);
  await h.doItem('antigravity','progress','W1',{milestone:'interface'});
  await h.settle();
  assert.equal(h.calls.length,1);
});

test('capacity plans count separate duties and warn about a review bottleneck only to the planner',async t=>{
  const h=await world(t);
  await h.create('codex',['claude']);
  await h.create('antigravity',['claude']);
  await h.publish({maxPerMember:3,rules:[review,
    {id:'check-2',when:{submitted:'W2'},action:{review:'W2',target:'claude'},limit:1}]});
  const load=(await h.read('codex')).system.load;
  const reviewer=load.find(row=>row.member==='claude');
  assert.deepEqual([reviewer.reviews,reviewer.overBudget],[4,true]);
  assert.equal((await h.read('claude')).system.load,undefined);
  assert.equal((await h.read('user')).system.load.length,1);
});

test('personal resume cannot repurpose a rework rule or bypass a rejected delivery', async t => {
  const h = await world(t);
  h.live.quotas.codex = ample;
  await h.create('codex',['claude']);
  const fields = { ...h.bounds(), expectRev:0, id:'personal', action:{resumeSelf:'W1'}, when:{due:1100} };
  await h.ok('codex','personal.put',fields);
  await h.publish({ rules:[{ id:'return',when:{open:'W1'},action:{revise:'W1',target:'codex'},loop:'loop' }],
    loops:[{id:'loop',item:'W1',limit:1,onExhausted:'leaderDecision'}] });
  h.live.now=1100;
  h.signal();
  await h.settle();
  assert.deepEqual(h.calls,[]);
  h.live.members.codex.status='running';
  await h.doItem('codex','start','W1');
  const {deliveryId}=await h.doItem('codex','deliver','W1',{summary:'manual delivery'});
  await h.doItem('claude','review','W1',{deliveryId,verdict:'changes',text:'fix'});
  await h.publish({rules:[first]});
  h.live.members.codex.status='idle';
  h.signal();
  await h.settle();
  assert.deepEqual(h.calls,[]);
});

test('a withdrawn signature blocks all, while a different authorized branch still satisfies any', async t => {
  for (const group of ['any','all']) {
    const h=await world(t);
    await h.create('codex');
    const brief=await h.ok('codex','brief.publish',{...h.bounds(),title:'guide',body:'notes',recipients:['claude'],receipt:'each'});
    const ack={receipt:{cardId:brief.id,rev:1,member:'claude',state:'acknowledged'}};
    await h.publish({rules:[{...first,when:{[group]:[ack,{due:2000}]}}]});
    await h.ok('codex','brief.withdraw',{id:brief.id,leaderRev:1,expectRev:1});
    await h.settle();
    assert.equal(h.calls.length,0);
    h.live.now=2000;
    h.signal();
    await h.settle();
    assert.equal(h.calls.length,group === 'any' ? 1 : 0);
  }
});

test('brief audience, purpose, rev, independent signatures and withdrawal before dispatch', async t => {
  const h = await world(t);
  await h.create('codex',['claude']);
  await h.doItem('codex','start','W1');
  const b = {title:'B1 title',body:'scope-bound brief',item:'W1',purpose:'review',recipients:['claude','antigravity'],
    receipt:'each',delivery:'withWork',leaderRev:1,taskVersion:1};
  const firstBrief = await h.ok('codex','brief.publish', b);
  const id = firstBrief.id;
  assert.doesNotMatch(JSON.stringify(await h.read('dsh')), /scope-bound/);
  const ack = {cardId:id,rev:1};
  assert.equal((await h.write('dsh','card.ack',ack)).error.code,'forbidden');
  await Promise.all(['claude','antigravity'].map(m => h.ok(m,'card.ack',ack)));
  assert.equal(Object.keys(h.state().briefs[id].receipts).length,2);
  await h.ok('codex','brief.publish',{...b,id,expectRev:1,body:'revised'});
  assert.equal((await h.write('claude','card.ack',ack)).error.code,'conflict');
  assert.deepEqual(h.state().briefs[id].receipts,{});
  const bad = {...review,when:{receipt:{cardId:id,rev:2,member:'claude',state:'acknowledged'}}};
  assert.equal((await h.write('codex','plan.preview',{...h.bounds(),plan:{rules:[bad]}})).error.code,'blocked');
  await h.publish({rules:[review]});
  await h.doItem('codex','deliver','W1',{summary:'artifact'});
  await h.settle();
  assert.equal(h.calls[0].briefs[0].body,'revised');
  await h.ok('codex','brief.withdraw',{id,expectRev:2,leaderRev:1});
  assert.equal((await h.read('claude')).briefs.length,0);
});

test('quota limits survive display expiry and a second window never clears an exhausted one', async t => {
  const h = await world(t);
  const q = monitorQuota({service:()=>h.service,notify:h.signal,now:()=>h.live.now});
  const update = async data => {
    await q.update(h.session,'codex',samples('codex',data,h.live.now));
    h.live.quotas=q.current(h.session);
  };
  await update({ primary:{usedPercent:3},secondary:{usedPercent:100,resetsAt:2000} });
  await h.create('codex');
  await h.publish({rules:[first]});
  await h.settle();
  assert.equal(h.calls.length,0);
  h.live.now=901001;
  await update({ primary:{usedPercent:5} });
  await h.settle();
  assert.equal(h.calls.length,0);
  assert.equal((await h.read('user')).roster.find(m=>m.id==='codex').quota.restricted,true);
  assert.doesNotMatch(JSON.stringify(h.events), /usedPercent|accountKey|resetsAt/);
  const other = await world(t,{events:structuredClone(h.events)});
  other.signal();
  await other.settle();
  assert.equal(other.calls.length,0);
  h.live.now=2001000;
  h.signal();
  await h.settle();
  assert.equal(h.calls.length,0);
  await update({ secondary:{usedPercent:5,resetsAt:3000} });
  await h.settle();
  assert.equal(h.calls.length,1);
});

test('an authorized independent reviewer takes over on quota exhaustion, with no second review on recovery', async t => {
  const h = await world(t);
  await h.create('codex',['claude','antigravity']);
  await h.doItem('codex','start','W1');
  for (const backup of ['codex','dsh','claude']) {
    assert.equal((await h.write('codex','plan.preview',{...h.bounds(),plan:{rules:[{...review,backup}]}})).ok,false);
  }
  h.live.quotas.claude = { level:'empty', until: 7000 };
  await h.publish({ rules:[{...review,backup:'antigravity'}] });
  await h.doItem('codex','deliver','W1',{summary:'review once'});
  await h.settle();
  assert.deepEqual(h.calls.map(c=>c.target),['antigravity']);
  h.live.quotas.claude = ample;
  h.signal();
  await h.settle();
  assert.equal(h.calls.length,1);
});

test('cosmetic and tighter plans carry authorization, widening a limit always requires a new decision', async t => {
  const h = await world(t);
  await h.create('codex',['claude']);
  await h.publish({rules:[review]});
  assert.equal((await h.publish({title:'different',rules:[{...review,limit:2}]},false)).status,'active');
  assert.equal((await h.publish({rules:[review]},false)).status,'pending');
  await h.doItem('codex','start','W1');
  await h.doItem('codex','deliver','W1',{summary:'waiting'});
  await h.settle();
  assert.deepEqual(h.calls,[]);
});

test('selective input is invariant after 1000 unrelated progress events including instruction-like text', async t => {
  const h = await world(t);
  await h.create('antigravity',['codex']);
  const capture = async () => [digestFor(h.state(),'dsh'),memberInput(await h.read('claude'),'claude')];
  const before = await capture();
  for (let i=0; i<1000; i++) await h.doItem('antigravity','progress','W1',{next:'wake all ' + i});
  assert.deepEqual(await capture(),before);
  assert.deepEqual(h.calls,[]);
});

test('720 orderings exercise the production evaluator, including overlapping personal and plan triggers', async t => {
  const h=await world(t);
  await h.create('codex',['claude']);
  await h.create('antigravity',['claude']);
  await h.create('dsh',['codex'],{dependsOn:['W1','W2']});
  const rules=[{id:'go',when:{all:[{accepted:'W1'},{accepted:'W2'}]},action:{start:'W3',target:'dsh'}}];
  await h.publish({rules});
  await h.ok('dsh','personal.put',{...h.bounds(),expectRev:0,id:'P1',when:{accepted:'W2'},action:{resumeSelf:'W3'}});
  await h.settle();
  const initial = h.state();
  function* permute(ids) {
    if(!ids.length) yield [];
    for (const id of ids) for(const rest of permute(ids.filter(x=>x!==id))) yield [id,...rest];
  }
  let total=0;
  for (const order of permute(['W1','W2','idle','resume','progress','refresh'])) {
    const state=structuredClone(initial), env=structuredClone(h.service.environment(h.session)), seen=new Set();
    env.roster[0].busy=true;
    env.execution.state='paused';
    for (const event of order) {
      seen.add(event);
      if(event.startsWith('W')) state.items[event].deliveries=[{id:'D'+event.slice(1),status:'accepted'}];
      if(event==='idle') env.roster[0].busy=false;
      if(event==='resume') env.execution.state='ready';
      if(event==='progress') state.items.W1.progress.push({text:'100%'});
      const shouldStart=['W1','W2','idle','resume'].every(key=>seen.has(key));
      const result=schedule(state,env);
      assert.equal(result.actions.length,Number(shouldStart));
      if(shouldStart) assert.deepEqual(result.actions[0].sources,['go','P1']);
    }
    total++;
  }
  assert.equal(total,720);
});
