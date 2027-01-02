// Exercise real AgentLoop, selection, card tools, projection, ACL and provider dispatch.
// No external CLI or model endpoint is used. The scripted runner only calls the temporary MCP bridge.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
const calls = [],
  connections = [];
const openCode = { provider: 'deep-group-opencode', model: 'local/alpha' };
export const offlineOptions = {
  detect: async () => ['codex', 'claude', 'antigravity', 'opencode'].map(id => ({ id, available: true, path: 'offline-' + id })),
  probeOptions: async member => ({
    available: true,
    member,
    restricted: true,
    source: member === 'opencode' ? 'opencode-acp' : member === 'antigravity' ? 'agy-acp' : 'fixture',
    permissions: member === 'opencode'
      ? [{ id: 'build' }, { id: 'plan' }]
      : [{ id: 'workspace-write' }, { id: 'plan' }, { id: 'acceptEdits' }, { id: 'sandbox-auto' }],
    models: (member === 'opencode' ? [openCode.model] : ['alpha', 'beta']).map(id => ({
      id,
      name: 'Offline ' + id,
      defaultEffort: 'low',
      efforts: [{ id: 'low', name: 'Low' }],
    })),
  }),
  connect: async (_ctx, agent, route) => {
    connections.push([agent.session.id, route.model]);
    return true;
  },
  runnerFactory(member, opts) {
    let stopped = false;
    return {
      async send(text, { settings, onDelta, onTool, signal, mcpScope }) {
        const input = JSON.parse(text);
        const row = { member, settings, input, previous: opts.initialSessionId, sessionId: opts.sessionId, mcpScope };
        calls.push(row);
        const team = async (op, args) => {
          const res = await fetch(opts.bridge.url + '/v1/team', {
            method: 'POST',
            signal,
            headers: {
              'x-deep-group-token': opts.bridge.issue(opts.sessionId, member),
              'content-type': 'application/json',
            },
            body: JSON.stringify({ ...args, op }),
          });
          const data = await res.json();
          assert.equal(res.status, 200, JSON.stringify(data));
          return data.data;
        };
        if (input.request.text === 'first' || input.request.text === 'switch-to-opencode')
          row.task = await team('host.task', { action: 'read' });
        if (input.role === 'child') {
          const current = input.work.items[0];
          const progress = await team('work.progress', {
            opId: 'checking',
            itemId: current.itemId,
            expectRev: current.rev,
            done: 'Read fixture',
            next: 'Report',
          });
          await team('work.deliver', {
            opId: 'delivery',
            itemId: current.itemId,
            expectRev: progress.rev,
            summary: 'Offline result',
            evidence: ['fixture verified'],
          });
        }
        if (input.request.text === 'cancel') await wait(10000, undefined, { signal });
        onTool('read');
        onDelta('Answer ');
        onDelta(input.request.text);
        assert.equal(stopped, false);
        return {
          text: 'Answer ' + input.request.text,
          nativeSessionId: 'thread-' + opts.sessionId + '-' + settings.model,
        };
      },
      interrupt() {
        stopped = true;
      },
      stop() {
        stopped = true;
      },
    };
  },
};

export async function checkNative(ctx, presets, workspace, host) {
  const provider = 'deep-group-codex';
  const route = { provider, model: 'alpha' };
  for (let i = 0; i < 80 && !ctx.llm.listProviders().some(p => p.id === provider); i++) await wait(20);
  assert.ok(
    ctx.llm.listProviders().some(p => p.id === provider),
    JSON.stringify(ctx.llm.listProviders())
  );
  assert.deepEqual(
    (await ctx.llm.listModels(provider)).map(m => m.id),
    ['alpha', 'beta']
  );
  assert.equal((await ctx.llm.resolveModelInfo(provider, 'alpha')).reasoning.defaultEffort, 'low');
  assert.equal(ctx.llm.providerRetryPolicy(provider).maxRetries, 0);
  const { agent } = await ctx.agents.create({
    sessionId: 'native-check',
    agentOptions: route,
    meta: { cwd: workspace, agentPreset: 'deep-ptc' },
    setup: async scope => {
      await presets.mount(scope, 'deep-ptc');
    },
  });
  await (await ctx.get('workspaceRegistry').create(workspace)).attachSession(agent.session.id);
  const say = async text => {
    agent.followup(host.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }));
    await agent.whenIdle();
    const messages = agent.session.deriveMessages();
    const answer = messages.filter(m => m.role === 'assistant').at(-1);
    assert.equal(
      answer?.content?.map(b => b.text).join(''),
      'Answer ' + text,
      JSON.stringify(agent.session.snapshotEvents().slice(-3)).slice(-1550)
    );
  };
  await say('first');
  assert.ok(calls[0].task);
  assert.equal(calls[0].settings.permission, 'read-only');
  await say('second');
  assert.equal(calls[1].previous, 'thread-native-check-alpha');
  assert.equal(calls[1].input.history.length, 0);
  agent.model.select({ provider, model: 'beta' });
  await say('third');
  assert.equal(calls[2].previous, '');
  assert.ok(calls[2].input.history.some(m => m.text === 'Answer second'));
  agent.model.select(route);
  await say('fourth');
  assert.equal(calls[3].previous, 'thread-native-check-alpha');
  assert.deepEqual(connections, [
    ['native-check', 'alpha'],
    ['native-check', 'beta'],
  ]);
  assert.ok(calls[3].input.history.some(m => m.text === 'Answer third'));
  const oneShot = async purpose => {
    const out = [];
    for await (const part of ctx.llm.stream({
      ...route,
      sessionId: agent.session.id,
      purpose,
      messages: [
        host.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'must not execute' }] }),
      ],
    }))
      out.push(part);
    assert.equal(out.at(-1).reason.kind, 'error');
  };
  await oneShot('session-title');
  await oneShot('auto-review');
  await oneShot('compaction');
  await oneShot(undefined);
  assert.equal(calls.length, 4);
  console.log(
    'PASS official LLM model directory, effort, 4 real AgentLoop turns, native resumption, switch, scoped MCP task read and auxiliary isolation.'
  );
  for (const channel of ['claude', 'antigravity']) {
    agent.model.select({ provider: 'deep-group-' + channel, model: 'alpha' });
    await say('switch-to-' + channel);
    assert.equal(calls.at(-1).member, channel);
    assert.equal(calls.at(-1).previous, '');
    assert.equal(calls.at(-1).settings.permission, 'plan');
  }
  assert.deepEqual((await ctx.llm.listModels(openCode.provider)).map(m => m.id), [openCode.model]);
  agent.model.select(openCode);
  await say('switch-to-opencode');
  const main = calls.at(-1);
  assert.equal(main.member, 'opencode');
  assert.equal(main.settings.model, openCode.model);
  assert.equal(main.previous, '');
  assert.equal(main.settings.permission, 'plan');
  assert.equal(main.input.access, 'discussion');
  assert.equal(main.mcpScope, 'native-plan');
  assert.ok(main.task);
  await say('resume-opencode');
  assert.equal(calls.at(-1).previous, 'thread-native-check-' + openCode.model);
  agent.model.select(route);
  await say('switch-back');
  assert.equal(calls.at(-1).previous, 'thread-native-check-alpha');
  console.log('PASS distinct Claude, Antigravity and OpenCode channels, OpenCode Plan resumption and return to the original Codex thread.');
  await checkWork(ctx, agent, host);
}

async function checkWork(ctx, agent, host) {
  const { groupRuntime } = await import('../../lib/group/group-context.mjs');
  const { taskRuntime } = await import('../../lib/tasks/task-tool.mjs');
  const { records } = await import('../../lib/tasks/task-state.mjs');
  const { executeBindings } = await import('../../lib/tools/bindings.mjs');
  const pipeline = await import('@deepseek-ai/dsh-tools/pipeline');
  const api = groupRuntime.api.collaboration;
  const session = agent.session;
  class Worker extends host.LlmAdapter {
    listModels(provider) {
      return [{ provider, id: 'worker', name: 'Worker' }];
    }
    async resolveModel(provider, model) {
      return { provider, id: model, name: 'Worker', context: { contextWindow: 131072 } };
    }
    async *stream() {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Reviewed the fixture.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['offline-provider'], new Worker());
  const cmd = async data => {
    const result = await ctx.commands.execute(
      agent,
      '/deep-ptc-group ' + JSON.stringify({ sessionId: session.id, ...data }),
      [],
      AbortSignal.timeout(10000)
    );
    assert.equal(result.result.kind, 'success', result.result.text);
    return JSON.parse(result.result.text);
  };
  const target = { provider: 'deep-group-codex', model: 'beta' };
  const worker = { provider: 'offline-provider', model: 'worker' };
  const policy = await cmd({
    op: 'model-policy',
    mode: 'selected',
    routes: [target, worker],
    permission: 'consult',
    concurrency: 2,
    rev: 0,
  });
  assert.equal(policy.routes.length, 2);
  const run = async (name, args) => {
    const call = { type: 'tool-call', id: 'fixture-' + Math.random(), name, arguments: JSON.stringify(args) };
    const result = await executeBindings(
      agent.ctx,
      { agent, signal: AbortSignal.timeout(15000), calls: [call] },
      pipeline
    );
    return result.results[0].result;
  };
  const waitWork = async id => {
    for (let i = 0; i < 160 && api.busy(session); i++) await wait(50);
    const item = api.board.itemOf(session, id);
    assert.equal(item.native.phase, 'settled', JSON.stringify(item).slice(-700));
    return item;
  };
  await taskRuntime.api.append(session, records.confirm([{ id: 'G1', section: 'goal', text: 'Check example' }], 'new'));
  const work = (op, args) => run('deep_group', { action: 'work', op, args });
  const base = { title: 'Inspect example', summary: 'Review only', acceptance: ['evidence'] };
  const first = await work('work.delegate', { ...base, ...target, opId: 'work1' });
  assert.equal(first.isError, false, JSON.stringify(first));
  const row = await waitWork(first.value.itemId);
  assert.equal(row.progress[0].done, 'Read fixture');
  assert.equal(row.deliveries.at(-1).evidence[0], 'fixture verified');
  assert.equal(row.deliveries.at(-1).status, 'submitted');
  const blocked = await run('task', {
    action: 'complete',
    verdicts: [{ id: 'G1', pass: true, evidence: 'not reviewed' }],
  });
  assert.equal(blocked.isError, true, 'unreviewed work prevents completion');
  const review = await work('work.review', {
    itemId: row.id,
    expectRev: row.rev,
    deliveryId: row.deliveries.at(-1).id,
    verdict: 'pass',
    text: 'Checked evidence.',
  });
  assert.equal(review.isError, false, JSON.stringify(review));
  const other = await run('subagent', { ...worker, description: 'check dependent', prompt: 'use approved data' });
  assert.equal(other.isError, false, JSON.stringify(other));
  const second = await waitWork('W2');
  assert.equal(second.deliveries.at(-1).status, 'submitted');
  assert.match(second.deliveries.at(-1).summary, /Reviewed/);
  const list = await work('work.list', {});
  assert.equal(list.isError, false, JSON.stringify(list));
  assert.equal(list.value.items.length, 2);
  const changes = await work('work.review', {
    itemId: second.id, expectRev: second.rev, deliveryId: second.deliveries.at(-1).id,
    verdict: 'changes', text: 'Check the fixture again with a boundary case.',
  });
  assert.equal(changes.isError, false, JSON.stringify(changes));
  const revision = (await work('work.list', {})).value.items.find(item => item.itemId === second.id);
  const retry = await work('work.start', { itemId: second.id, expectRev: revision.rev });
  assert.equal(retry.isError, false, JSON.stringify(retry));
  assert.equal(retry.value.childId, second.native.childId);
  assert.equal(retry.value.resumed, true);
  const revised = await waitWork(second.id);
  // The host sends a settlement notice after restoring a child. Let the parent consume it before counting CLI calls.
  await agent.whenIdle();
  assert.equal(revised.deliveries.length, 2);
  assert.equal(revised.native.attempt, 2);
  assert.equal(revised.deliveries.at(-1).status, 'submitted');
  console.log('PASS DSH deep_group JSON and same-session rework with a distinct delivery.');
  // Plan is a discussion mode. Reject strict read-only grants both when saving the policy
  // and at dispatch time, even if the user has already granted this model execution access.
  const grant = { op: 'model-policy', mode: 'selected', routes: [openCode], concurrency: 2, rev: policy.rev };
  await assert.rejects(
    api.command(agent, { ...grant, sessionId: session.id, permission: 'consult' }),
    /只读|read-only/iu
  );
  const execute = await cmd({ ...grant, permission: 'execute' });
  assert.deepEqual(execute.routes, [openCode]);
  const before = calls.length;
  const denied = await work('work.delegate', { ...base, ...openCode, opId: 'read-only', permission: 'consult' });
  assert.equal(denied.isError, true);
  assert.match(JSON.stringify(denied), /只读|read-only/iu);
  assert.equal(calls.length, before);
  assert.equal(api.board.view(session).length, 2);
  const dispatched = await work('work.delegate', {
    ...openCode, opId: 'work3', permission: 'execute',
    title: 'Run the fixture', summary: 'Verify the confirmed task', acceptance: ['fixture verified'],
  });
  assert.equal(dispatched.isError, false, JSON.stringify(dispatched));
  const third = await waitWork(dispatched.value.itemId);
  const child = calls.at(-1);
  assert.equal(child.member, 'opencode');
  assert.equal(child.settings.model, openCode.model);
  assert.equal(child.input.role, 'child');
  assert.equal(child.input.task.status, 'confirmed');
  assert.equal(child.input.access, 'workspace-write');
  assert.equal(child.settings.permission, 'build');
  assert.equal(child.mcpScope, 'native-execute');
  assert.equal(child.previous, '', 'a child must never inherit the OpenCode main thread');
  assert.equal(third.deliveries.at(-1).status, 'submitted');
  assert.deepEqual(third.deliveries.at(-1).evidence, ['fixture verified']);
  console.log('PASS OpenCode strict read-only rejection and confirmed-task Build child with scoped MCP delivery.');
  const off = await cmd({ op: 'model-policy', mode: 'off', routes: [], permission: 'consult', concurrency: 2, rev: execute.rev });
  assert.equal(off.mode, 'off');
  assert.equal((await run('subagent', { description: 'forbidden', prompt: 'test' })).isError, true);
  assert.equal((await run('subagent_fork', { description: 'forbidden', prompt: 'test' })).isError, true);
  assert.equal(api.board.view(session).length, 3);
  console.log(
    'PASS managed children, actual DSH spawn with CLI and host models, work updates, delivery, review and revocation.'
  );
}
