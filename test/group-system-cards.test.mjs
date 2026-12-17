import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroupCards } from '../lib/group/group-cards.mjs';
import { blankGroup, foldGroup, GROUP_EVENT, groupRecords, inboxCardsFor } from '../lib/group/group-state.mjs';
import { cardsFor, withLedger } from '../lib/group-system/cards.mjs';
import { ledgerRuntime } from '../lib/interaction/ledger.mjs';
import { world, first } from './group-system-harness.mjs';

function storeCards() {
  let state=blankGroup(), seq=0;
  const session={id:'T1'};
  const append=(_,data)=>{state=foldGroup(state,{type:GROUP_EVENT,data,seq:++seq});};
  for (const id of ['codex','claude','antigravity']) append(session,groupRecords.wake(id));
  const cards=createGroupCards({
    ctx:{}, store:{append}, readState:()=>state, snapshotOf:()=>state, agentOf:()=>undefined, emit(){},
    isTurnActive:()=>false, isDisposed:()=>false, executionOf:()=>({state:'ready'}),
    sendToCli(){throw Error('unexpected launch');},
  });
  return {session, cards, append:data=>append(session,data), state:()=>state};
}

test('broadcast receipt state is per recipient, even if two members used the same reply id', async () => {
  const {cards,session,state}=storeCards();
  const initial=await cards.sendGroupCard(session,'dsh',{kind:'bug_report', to:'all',title:'Check 3'});
  assert.equal(initial.autoWoke,false);
  const card=()=>state().cards.at(-1);
  const input={cardId:initial.id,status:'completed',text:'ok',replyId:'reply-1'};
  await cards.replyCard(session,'claude',input);
  assert.equal(card().status,'open');
  assert.equal(inboxCardsFor(state(),'codex').length,1);
  assert.equal(inboxCardsFor(state(),'claude').length,0);
  await assert.rejects(cards.replyCard(session,'claude',{...input,text:'different'}), /Conflicting/u);
  await Promise.all(['codex','antigravity','codex'].map(m=>cards.replyCard(session,m,input)));
  assert.equal(card().status,'completed');
  assert.equal(Object.keys(card().receipts).length,3);
  assert.equal(card().replies.length,3);
  assert.equal(inboxCardsFor(state(),'antigravity').length,0);
});

test('late epoch replies and stranger reads cannot cross team boundaries', async () => {
  const {cards,session,state,append}=storeCards();
  const msg=await cards.sendGroupCard(session,'codex',{to:'claude',title:'intended for Claude'});
  assert.equal(cardsFor(state(),'dsh').length,0);
  assert.equal(cardsFor(state(),'claude').length,1);
  const input={cardId:msg.id,status:'acknowledged',text:'read'};
  await assert.rejects(cards.replyCard(session,'antigravity',input));
  await assert.rejects(cards.replyCard(session,'claude',{ ...input,expectSeq:99 }));
  append(groupRecords.contextReset('ws:b'));
  assert.equal(inboxCardsFor(state(),'claude').length,0);
  assert.equal(cardsFor(state(),'codex').length,0);
});

test('UI reference follows its exact version with one owner and does not leak answers to a peer', async t => {
  const {cards,session,state}=storeCards();
  const versions=[];
  const prior=ledgerRuntime.store;
  t.after(()=>{ledgerRuntime.store=prior;});
  ledgerRuntime.store={async post(_,id,body) {
    const version={...body,id,rev:versions.length+1,phase:'open'};
    versions.push(version);
    return {version};
  }};
  const payload={id:'same',title:'Check',blocks:[{type:'text',text:'Fixture'}]};
  const a=await cards.postUiCard(session,'codex',payload);
  const b=await cards.postUiCard(session,'claude',payload);
  assert.notEqual(a.ledgerCardId,b.ledgerCardId);
  versions[0].phase='stopped';
  versions[0].result={secret:'local value'};
  const view=()=>withLedger(state(),{versions});
  assert.equal(view().cards[0].status,'completed');
  assert.equal(view().cards[1].status,'open');
  assert.doesNotMatch(JSON.stringify(view()),/local value/);
  await assert.rejects(cards.replyCard(session,'codex',{cardId:a.id,text:'approved'}));
  const next=await cards.postUiCard(session,'codex',payload);
  assert.equal(next.ledgerCardId,a.ledgerCardId);
  assert.equal(view().cards[0].status,'expired');
  assert.equal(view().cards[2].status,'open');
});

test('approval cards survive unrelated card history rollover without becoming model instructions', () => {
  const {append,state}=storeCards();
  append(groupRecords.addCard({id:'pending',kind:'cli_approval',status:'pending_auth',from:'codex',to:'user',title:'test'}));
  for(let i=0;i<160;i++) append(groupRecords.addCard({id:'N'+i,kind:'reminder',title:'note',from:'dsh',to:'claude'}));
  assert.equal(state().cards.find(c=>c.id==='pending').status,'pending_auth');
  assert.equal(cardsFor(state(),'codex').length,0);
});

test('timed personal reminder enters the recipient inbox without opening a model turn', async t => {
  const h=await world(t);
  await h.ok('codex','personal.put',{...h.bounds(),id:'alarm',when:{due:6000},action:{remindSelf:'please check'}});
  await h.settle();
  h.live.now=6000;
  for(const fn of [...h.timers.keys()]) fn();
  await h.settle();
  const mine=(await h.read('codex')).system.personal;
  assert.equal(mine[0].triggeredAt,6000);
  assert.equal(h.calls.length,0);
  assert.equal((await h.read('claude')).system.personal.length,0);
  await h.create('codex');
  await h.publish({rules:[first]});
  await h.settle();
  assert.equal(h.calls[0].reminders[0].text,'please check');
  assert.equal((await h.read('codex')).system.personal[0].delivered,true);
});
