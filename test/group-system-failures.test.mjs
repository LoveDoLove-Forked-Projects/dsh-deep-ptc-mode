import test from 'node:test';
import assert from 'node:assert/strict';
import { world, first, review, ample } from './group-system-harness.mjs';

const plan = {rules:[first]};
const attempts = h => Object.values(h.state().system.dispatches ?? {});
const phase = h => attempts(h)[0]?.stage;

test('repeated pre-send deferrals have bounded backoff and never consume model starts', async t => {
  let count=0;
  const h=await world(t,{execute:async()=>{count++;return {deferred:true};}});
  await h.create('codex');
  await h.publish(plan);
  for(let n=1;n<=2;n++) {
    await h.settle();
    assert.equal(count,n);
    assert.equal(phase(h),'retry');
    const [[fn,delay]]=h.timers;
    assert.equal(delay,n*1000);
    h.live.now+=delay; fn();
  }
  await h.settle();
  assert.equal(count,3);
  assert.equal(phase(h),'failed');
  assert.equal(h.timers.size,0);
  assert.equal((await h.read('user')).system.usage.total,0);
});
const failed = async t => {
  const h = await world(t, {execute: async ({hooks, calls}) => {
    hooks.started();
    calls.push('lost');
    throw Error('response lost');
  }});
  await h.create('codex');
  await h.publish(plan);
  await h.settle();
  return h;
};

test('flush false leaves a quarantined receipt and never starts a native process', async t => {
  const h = await world(t, { flush: (record,live) => {
    if (record.op === 'system.reserve') live.durable = false;
  }});
  await h.create('codex');
  await h.publish(plan);
  await h.settle();
  assert.equal(h.calls.length,0);
  assert.equal(phase(h),'uncertain');
  assert.equal(attempts(h)[0].error,'flush-unconfirmed');
});

test('flush failure after an append cannot dispatch even when the host later recovers', async t => {
  let fail = true;
  const h = await world(t, { flush: record => {
    if (record.op === 'system.reserve' && fail) { fail = false; throw Error('unconfirmed write'); }
  }});
  await h.create('codex');
  await h.publish(plan);
  await h.settle();
  assert.equal(h.calls.length,0);
  assert.equal(h.warnings.length,1);
  assert.equal(phase(h),'uncertain','a failed flush must surface without another event');
  h.signal();
  await h.settle();
  assert.equal(phase(h),'uncertain');
  assert.equal(h.calls.length,0);
});

test('lost response: explicit user reconciliation and exact attempt are required', async t => {
  const h = await failed(t);
  const [d] = attempts(h);
  assert.equal(d.stage,'uncertain');
  const args = {key:d.key,attemptId:d.attemptId,result:'not_sent'};
  assert.equal((await h.write('codex','dispatch.resolve',args)).error.code,'forbidden');
  assert.equal((await h.write('user','dispatch.resolve',{...args,attemptId:'other'})).error.code,'conflict');
  h.live.execution.state='paused';
  await h.ok('user','dispatch.resolve',args);
  await h.settle();
  assert.equal(h.calls.length,1);
  assert.equal(phase(h),'retry');
  h.live.execution.state='ready';
  h.signal();
  await h.settle();
  assert.equal(h.calls.length,2);
  assert.notEqual(attempts(h)[0].attemptId,d.attemptId);
  assert.equal((await h.write('user','dispatch.resolve',args)).error.code,'conflict');
});

test('a recovery decision that the old attempt ran does not replay it', async t => {
  const h = await failed(t);
  const [{ key, attemptId }] = attempts(h);
  await h.ok('user','dispatch.resolve',{key,attemptId,result:'handled'});
  await h.settle();
  assert.equal(phase(h),'finished');
  assert.equal(h.calls.length,1);
});

for (const [label, mutate] of Object.entries({
  pause: h => { h.execution.state='paused'; },
  waiting: h => { h.execution.state='waiting'; },
  workspace: h => { h.group.contextEpoch++; },
  task: h => { h.task.version++; },
  sleep: h => { h.members.codex.awake=false; },
  quota: h => { h.quotas.codex = {level:'empty',until:2000}; },
  busy: h => { h.members.codex.status='running'; },
})) test('final authority at durable send boundary: ' + label, async t => {
  const h = await world(t,{flush(record,live) { if (record.op === 'system.reserve') mutate(live); }});
  await h.create('codex');
  await h.publish(plan);
  await h.settle();
  assert.deepEqual(h.calls,[]);
  assert.equal(phase(h),'retry');
  assert.equal((await h.read('user')).system.usage.total,0);
});

test('revoke while preparing, late result cannot authorize or release another attempt', async t => {
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const h=await world(t,{execute:async ({hooks,calls})=>{
    entered.resolve();
    await release.promise;
    if(!hooks.prepare()) return {deferred:true};
    hooks.started();
    calls.push('sent');
    return {ok:true};
  }});
  await h.create('codex');
  await h.publish(plan);
  await entered.promise;
  await h.ok('user','plan.revoke',h.bounds());
  await h.settle();
  assert.equal(h.interrupted.length,1);
  release.resolve();
  await h.settle();
  assert.deepEqual(h.calls,[]);
  assert.equal((await h.read('user')).system.status,'revoked');
});

test('host restart in mid-turn marks uncertain, old worker cannot complete the recovered attempt', async t => {
  const finish=Promise.withResolvers();
  const h=await world(t,{execute:async ({hooks})=>{
    hooks.started(); hooks.accepted('t0');
    return finish.promise;
  }});
  await h.create('codex');
  await h.publish(plan);
  await h.settle();
  assert.equal(phase(h),'accepted');
  assert.equal((await h.write('codex','item.update',{itemId:'W1',expectRev:1,leaderRev:1,owner:'claude'})).error.code,'blocked');
  h.dispose();
  const copy=await world(t,{events:h.events});
  copy.signal();
  await copy.settle();
  assert.equal(phase(copy),'uncertain');
  const seq=copy.events.length;
  finish.resolve({ok:true});
  await h.settle();
  assert.equal(copy.events.length,seq);
  assert.equal(copy.calls.length,0);
});

test('a deadline is a single host timer, not an active polling loop', async t => {
  const h=await world(t);
  await h.create('codex');
  await h.publish({rules:[{ ...first,when:{due:301000} }]});
  await h.settle();
  assert.equal(h.timers.size,1);
  assert.equal([...h.timers.values()][0],300000);
  h.live.now=301100;
  const callback=[...h.timers.keys()][0];
  callback(); callback();
  await h.settle();
  assert.equal(h.calls.length,1);
  assert.equal(h.timers.size,0);
});

test('a new delivery while a review is queued replaces its evidence', async t => {
  const h=await world(t);
  h.live.members.claude.status='running';
  await h.create('codex',['claude']);
  await h.doItem('codex','start','W1');
  await h.publish({rules:[review]});
  await h.doItem('codex','deliver','W1',{summary:'D1'});
  await h.doItem('codex','deliver','W1',{summary:'D2'});
  await h.settle();
  assert.equal(h.calls.length,0);
  h.live.members.claude.status='idle';
  h.signal();
  await h.settle();
  assert.deepEqual(h.calls.map(c=>c.work.deliveryId),['D2']);
});

test('quota cannot reset launch limits; outcomes of independent work remain isolated', async t => {
  const h = await world(t);
  await h.create('codex'); await h.create('claude');
  const second={id:'two',when:{open:'W2'},action:{start:'W2',target:'claude'},priority:5};
  await h.publish({rules:[first,second],maxStarts:1});
  await h.settle();
  h.live.quotas={codex:ample,claude:ample};
  h.signal();
  await h.settle();
  assert.deepEqual(h.calls.map(c=>c.target),['claude']);
  assert.ok((await h.read('user')).system.issues.some(i=>i.reason==='budget'));
});

test('an explicitly allowed stall decision is bounded and never starts subordinates in a loop', async t => {
  const h=await world(t);
  await h.create('codex');
  await h.publish({ rules:[first], onStall:true });
  await h.settle();
  for(let n=0;n<10;n++) h.signal();
  await h.settle();
  assert.deepEqual(h.calls.map(p=>p.command),['start','decide']);
  assert.equal(h.calls[1].decisions[0].reason,'stalled');
});
