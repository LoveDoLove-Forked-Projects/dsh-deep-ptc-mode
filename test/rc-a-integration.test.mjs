import test from 'node:test';
import assert from 'node:assert/strict';
import { blankTask, foldTask, records, TASK_EVENT } from '../lib/tasks/task-state.mjs';
import { blankLedger, foldLedger, records as cards, waiting, LEDGER_EVENT } from '../lib/interaction/ledger-state.mjs';
import { advancesWork, installExecutionGate, readExecution } from '../lib/tasks/execution-control.mjs';
import { canRecover, installRecovery } from '../lib/sleep/recovery.mjs';

const confirmed = () => foldTask(blankTask(), { type:TASK_EVENT, seq:1,
  data:records.confirm([{id:'G1',section:'goal',text:'verify'}], 'new') });
const running = { on:true, phase:'running', task:1, rounds:3, from:2 };

test('host recovery checks authorization, current version, stop, hold and original round budget', () => {
  const task = { ...confirmed(), rounds:4 };
  assert.equal(canRecover(running,task),true);
  assert.equal(canRecover({...running,phase:'idle'},task),false);
  assert.equal(canRecover({...running,task:2},task),false);
  for (const patch of [{rounds:5},{paused:true},{hold:{source:'card'}},{demoted:5}]) {
    assert.equal(canRecover(running,{...task,...patch}),false);
  }
  assert.equal(canRecover({on:false}, task),true);
});

test('after a gate wait, drop only a stale restart instruction and retain actual user input', async () => {
  let hook;
  const task = confirmed();
  installRecovery({on: (_,fn) => {hook=fn;}}, {main:()=>true,enabled:()=>true,sleep:()=>running,task:()=>task});
  const restart = {source:{kind:'session-auto-resume'}}, user = {source:{kind:'user'}};
  const payload = {agent:{session:{}},messages:[restart]};
  const next = async () => {task.hold={source:'panel'};return {kind:'enter',messages:[restart,user]};};
  assert.deepEqual(await hook(payload,next),{kind:'enter',messages:[user]});
  assert.deepEqual(await hook(payload,async()=>({kind:'enter',messages:[restart]})),{kind:'reject'});
});

test('a fork waits for its own cards only and cannot mutate its source assignment', async () => {
  let state = {...blankLedger(),side:true,own:3};
  const question = {kind:'question',title:'Test',questions:[{id:'go',prompt:'Test',options:[{value:'x',label:'X'},{value:'y',label:'Y'}]}]};
  for (const [id,seq] of [['original',1],['local',3]]) {
    state = foldLedger(state,{type:LEDGER_EVENT,seq,data:cards.show(state,id,question)});
  }
  assert.deepEqual(waiting(state).map(v=>v.id),['local']);
  let gate;
  installExecutionGate({on:(_,fn)=>{gate=fn;}},{applies:()=>true});
  const agent = {session:{header:{origin:'side',parentSession:'main'}}};
  for (const name of ['enter_worktree','exit_worktree','apply_patch','change_host']) {
    assert.ok(advancesWork(name,{}));
    assert.equal(gate({agent,name},()=>true).kind,'deny');
  }
  assert.equal(gate({agent,name:'read'},()=>true),true);
});

test('the Group reader sees the original pause after replay and rejects stale releases', () => {
  const held = foldTask(confirmed(),{type:TASK_EVENT,seq:2,data:records.hold({source:'card',reason:'testing'})});
  let task = JSON.parse(JSON.stringify(held));
  const state = () => readExecution({}, { tasks:{api:{read:()=>task}}, awaiting:()=>false,busy:()=>false }).state;
  assert.equal(state(),'paused');
  task=foldTask(task,{type:TASK_EVENT,seq:3,data:records.release({rev:held.rev-1,via:'panel'})});
  assert.equal(state(),'paused');
  task=foldTask(task,{type:TASK_EVENT,seq:4,data:records.release({rev:held.rev,via:'tui'})});
  assert.equal(state(),'ready');
});
