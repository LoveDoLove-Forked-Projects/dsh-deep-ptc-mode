// Real parent and child AgentLoops with a deterministic offline model. Keep the child
// inside its first step past the parent's continuation window, then release it.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { taskRuntime } from '../../lib/tasks/task-tool.mjs';
import { records } from '../../lib/tasks/task-state.mjs';
import { CHANNELS } from '../../lib/interaction/sources.mjs';

export async function checkContinuation(ctx, presets, workspace, host) {
  for (const [backend, delivery] of [['spawn', 'parent'], ['fork', 'parent'], ['spawn', 'caller']]) {
    await verify(ctx, presets, workspace, host, backend, delivery);
  }
}

async function verify(ctx, presets, workspace, host, backend, delivery) {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const provider = 'offline-' + backend + '-' + delivery;
  class Worker extends host.LlmAdapter {
    listModels() { return ['parent', 'child'].map(id => ({ provider, id, name: id })); }
    async resolveModel(provider, id) { return { provider, id, name: id, context: { contextWindow: 131072 } }; }
    async *stream(request) {
      if (request.model === 'child') {
        started.resolve();
        await finish.promise;
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Offline result' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter([provider], new Worker());
  const { agent } = await ctx.agents.create({ sessionId: provider, agentOptions: { provider, model: 'parent' },
    meta: { cwd: workspace, agentPreset: 'deep-ptc' }, setup: async scope => { await presets.mount(scope, 'deep-ptc'); } });
  const session = agent.session;
  await (await ctx.get('workspaceRegistry').create(workspace)).attachSession(session.id);
  await taskRuntime.api.append(session, records.confirm([{ id: 'G1', section: 'goal', text: 'Review' }], 'new'));
  const activation = await ctx.get('subagents').startActivation({
    provider: backend, parent: agent, agentOptions: { provider, model: 'child' }, delivery,
    label: 'review', prompt: [{ type: 'text', text: 'Review this.' }], signal: AbortSignal.timeout(15000),
  });
  const timeout = setTimeout(() => { throw Error('child did not run'); }, 8000);
  await started.promise;
  clearTimeout(timeout);
  const child = ctx.get('agents').get(activation.childId);
  assert.equal(child.status, 'running');
  assert.equal(taskRuntime.api.busy(session), true, 'do not apply edits over a running child');
  agent.followup(host.createUserMessage({ source: { kind: 'system', channel: 'offline' }, content: [{ type: 'text', text: 'Wait for review' }] }));
  await agent.whenIdle();
  if (delivery === 'caller') {
    const { ledgerRuntime } = await import('../../lib/interaction/ledger.mjs');
    const { cardWireView } = await import('../../lib/interaction/card-owner.mjs');
    const store = ledgerRuntime.store;
    const { version } = await store.post(child.session, 'review-details', {
      kind: 'question', title: 'Boundary?', questions: [{ id: 'case', type: 'text', prompt: 'What input?' }],
    }, { to: 'parent' });
    const wire = cardWireView(ctx, store.read(child.session)).versions.at(-1);
    assert.equal(wire.commandOwner, session.id);
    const result = await ctx.commands.execute(agent, '/deep-ptc-card-act ' + JSON.stringify({
      id: version.id, rev: version.rev, sessionId: child.session.id, commandOwner: wire.commandOwner,
      action: 'answer', via: 'chat', answers: { case: 'Empty array' },
    }), [], AbortSignal.timeout(5000));
    assert.equal(result.result.kind, 'success', result.result.text);
    assert.equal(store.read(child.session).versions.at(-1).phase, 'answered');
    assert.equal(store.read(session).versions.length, 0);
    console.log('PASS DSH root command delivered the interview answer to the live child.');
  }
  const turns = () => session.snapshotEvents().filter(e => e.type === 'turn/start').length;
  const rounds = () => session.snapshotEvents().filter(e => e.type === 'user/message' && e.data.source?.channel === CHANNELS.continue).length;
  assert.equal(turns(), 1);
  await sleep(1100);
  assert.equal(rounds(), 0, 'no speculative round while a real DSH child runs');
  finish.resolve();
  await activation.result;
  for (let i = 0; i < 100 && turns() < 2; i++) await sleep(25);
  await agent.whenIdle();
  assert.equal(taskRuntime.api.busy(session), false, 'a historical entry cannot keep editing locked');
  assert.equal(turns(), 2);
  if (delivery === 'parent') {
    assert.equal(rounds(), 0, 'parent woke on the DSH completion notice');
    await sleep(1100);
  }
  assert.equal(rounds(), 1, 'normal continuation resumed once');
  await taskRuntime.api.append(session, records.hold({ source: 'panel', reason: 'test complete' }));
  console.log('PASS DSH', backend, delivery, 'no early continuation, one subsequent round.');
}
