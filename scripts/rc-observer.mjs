// Loaded only by check-rc-web in its throwaway copy of the profile. No model provider is contacted.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ToolStep, ToolExecutionPipeline, executeToolBatch } from '@deepseek-ai/dsh-tools/pipeline';
import { bindingsOf, executeBindings } from './tools/bindings.mjs';
import { hostCapabilities } from './core/rc-host.mjs';
import { act, ledgerRuntime, waitingCards } from './interaction/ledger.mjs';
import { records } from './tasks/task-state.mjs';
import { sleepRuntime } from './sleep/sleep-context.mjs';
import { SLEEP_EVENT, records as sleepRecords } from './sleep/sleep-state.mjs';
import { sessionRecords } from './core/layer.mjs';
import assert from 'node:assert/strict';
import { taskRuntime } from './tasks/task-tool.mjs';
import { groupRuntime } from './group/group-context.mjs';
import { cardsPath } from './project/project-state.mjs';
import { createProjectStore } from './project/project-store.mjs';

export function observe(ctx) {
  ctx.on('agent/created', ({ agent }) => {
    const preset = ctx.get('agentPresets').presetForSession(agent.session);
    if (!['ptc', 'deep-ptc'].includes(preset)) return;
    const path = join(process.env.DSH_HOME, preset + '-facts.json');
    setTimeout(async () => {
      const facts = { preset };
      try {
        const tools = agent.ctx.tools;
        const signal = AbortSignal.timeout(12000);
        if (preset === 'deep-ptc') tools.register({
          name: 'probe_rc_extension', description: 'Offline diagnostic',
          deepPtc: { provider: 'probe-plugin' }, parameters: { type: 'object', properties: {} },
          output: { schema: {}, render: () => [] }, execute: () => ({ ok: true }),
        });
        const toolStep = ToolStep.capture(tools, agent);
        const input = { agent, session: agent.session, scope: agent, signal, toolStep };
        const prompt = await agent.ctx.systemPrompt.assemble(input);
        const sdk = prompt.sections.find(s => s.name === 'tools:sdk')?.text ?? '';
        facts.direct = toolStep.declarations.map(t => t.name);
        facts.groupVisible = sdk.includes('deep_group');
        facts.updates = prompt.systemUpdates(false).length;
        if (preset === 'ptc' && sdk.includes('session_search')) {
          const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
          const content = [{ type: 'text', text: 'projectmarkeralpha was recorded in this temporary session.' }];
          agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content }), { surfaceOp: 'append' });
        }
        if (preset === 'deep-ptc') {
          const defs = bindingsOf(tools, agent, toolStep);
          facts.bindings = defs.map(d => d.name);
          facts.searchSdk = facts.bindings.filter(name => name.startsWith('session_') && sdk.includes(name));
          facts.timeline = !!ctx.get('timeline');
          facts.autoResume = !!ctx.get('sessionAutoResume');
          facts.kind = hostCapabilities(ctx).sessionKind(agent.session);
          facts.workspace = hostCapabilities(ctx).workspace(agent.session).kind;
          // The conversation runs in a subfolder; its cards belong to the workspace the host registered above it.
          const project = dirname(agent.session.header.cwd);
          const registry = ctx.get('workspaceRegistry');
          // 0.3 accepts only an exact cwd match. 0.4 also supports a session under a resource.
          const workspace = await registry.create(registry.environments ? project : agent.session.header.cwd);
          const store = createProjectStore();
          await workspace.attachSession(agent.session.id);
          facts.workspaceId = workspace.id;
          facts.projectFile = cardsPath(ctx, store, agent.session);
          store.setSetup(facts.projectFile, 'deferred', agent.session.id);
          const command = async payload => (await ctx.get('commands').execute(agent, '/deep-ptc-project ' +
            JSON.stringify({ ...payload, path:facts.projectFile }), [], signal)).result;
          assert.equal((await command({ op:'submit',baseVersion:null,title:'Project rule',items:['Bound to workspace'] })).kind,'success');
          if (registry.environments?.setResources) {
            const id = workspace.defaultEnvironmentId;
            const original = registry.environments.require(id).resources;
            const other = join(dirname(project), 'second-project');
            await registry.environments.setResources(id, [{ kind: 'dir', path: other }, ...original]);
            facts.reorderedFile = cardsPath(ctx, store, agent.session) ?? null;
            facts.afterReorder = store.setup(facts.reorderedFile)?.status;
            await registry.environments.setResources(id,[{kind:'dir',path:other}]);
            assert.equal(cardsPath(ctx,store,agent.session),facts.projectFile);
            assert.match(JSON.parse((await command({op:'export'})).text).source,/Bound to workspace/u);
            await registry.environments.setResources(id, original);
          }
          facts.layers = [!!ledgerRuntime.store, !!taskRuntime.api, !!groupRuntime.api];
          facts.missing = ['task', 'ask_user', 'ui_card', 'deep_ptc_tools', 'skill', 'deep_group']
            .filter(name => !facts.bindings.includes(name) || !sdk.includes(name));
          facts.deferred = !sdk.includes('probe_rc_extension') && facts.bindings.includes('probe_rc_extension');
          const execute = async (name, args) => {
            const batch = await executeBindings(agent.ctx, { agent, signal,
              calls: [{ type: 'tool-call', name, id: 'probe-' + name, arguments: JSON.stringify(args) }] },
            { ToolExecutionPipeline, executeToolBatch });
            const result = batch.results[0].result;
            if (result.isError) throw Error(name + ': ' + result.error?.message);
            return result.value;
          };
          if (facts.bindings.includes('session_search')) {
            facts.searchResult = await execute('session_search', { query: 'projectmarkeralpha', fields: ['prompt'] });
          }
          const activeProject=await execute('project_cards',{action:'read'});
          assert.equal(activeProject.workspaceId,workspace.id);
          assert.equal(activeProject.cards[0].items[0].text,'Bound to workspace');
          facts.workspaceRule=true;
          await execute('deep_ptc_tools', {action:'load', names:['probe_rc_extension']});
          const updated = await agent.ctx.systemPrompt.assemble({ ...input, toolStep: ToolStep.capture(tools, agent) });
          facts.disclosed = updated.sections.find(s => s.name === 'tools:sdk')?.text.includes('probe_rc_extension');
          const control = async (op, rev) => {
            const line = '/deep-ptc-task-control ' + JSON.stringify({ op, rev, sessionId: agent.session.id, via: 'panel' });
            const result = await ctx.get('commands').execute(agent, line, [], signal);
            return result?.result?.kind;
          };
          const task = () => taskRuntime.api.read(agent.session);
          const paused = await control('pause', task().rev);
          const revision = task().rev;
          const stale = await control('resume', revision - 1);
          const stillHeld = !!task().hold;
          facts.writeDenied = false;
          try { await execute('task', { action:'complete', verdicts:[{id:'G1',pass:true}] }); }
          catch (error) { facts.writeDenied = /paused|hold/i.test(error.message); }
          const resumed = await control('resume', revision);
          facts.control = [paused, stale, stillHeld, resumed, !!task().hold];
          facts.skillSize = (await execute('skill', { name: 'deep-ptc-project-cards' })).content.length;
          facts.matches = (await execute('deep_ptc_tools', { action: 'search', query: 'task' })).total;
          const session = agent.session;
          const sleep = () => sleepRuntime.read(session);
          const toggle = async (arg, expected) => {
            const reply = await ctx.get('commands').execute(agent, '/deep-ptc-sleep ' + arg, [], signal);
            assert.equal(reply.result.kind, expected, reply.result.text);
            if (expected === 'error') assert.match(reply.result.text, /取消任务/u);
          };
          // Use the host ledger without steering a real model on a simulated click.
          const answer = async (kind, decision) => {
            const card = waitingCards(session).find(c => c.kind === kind);
            assert.ok(card, kind);
            const rawInput = JSON.stringify({ action:'answer', id:card.id, rev:card.rev, via:'dock', answers:{decision} });
            const result = await act(ctx, { agent:{ session }, rawInput }, ledgerRuntime.store);
            assert.equal(result.kind, 'success', result.text);
          };
          const items = [{id:'G1',section:'goal',text:'Test sleep'}, {id:'A1',section:'acceptance',text:'Check the lock'}];
          for (const end of ['dropped', 'done']) {
            await toggle('on', 'success');
            await taskRuntime.api.append(session, records.confirm(items, 'new'));
            await execute('task', { action:'sleep', summaryRows:[{label:'Goal', value:'Test sleep'}] });
            await toggle('{"action":"off"}', 'error');
            assert.ok(sleep().on && sleep().taskOpen);
            assert.equal(await control('request-drop', task().rev), 'success');
            await toggle('toggle', 'error');
            await answer('task-adjust', end === 'dropped' ? 'apply' : 'reject');
            if (end === 'done') {
              await toggle('off', 'error');
              // Recreate an old session with a sleep card and an off record written by 2.9.9.
              const append = await sessionRecords();
              await append(session, SLEEP_EVENT, sleepRecords.toggle(false, Date.now()));
              assert.ok(!sleep().on && sleep().taskOpen);
              await toggle('on', 'success');
              await toggle('off', 'error');
              await answer('sleep-confirm', 'start');
              assert.equal(sleep().phase, 'running');
              await toggle('off', 'error');
              assert.equal(await control('pause', task().rev), 'success');
              await toggle('{"on":false}', 'error');
              await taskRuntime.api.append(session, records.release({rev:task().rev,via:'panel'}));
              await execute('task', {action:'complete', verdicts:items.map(({id}) => ({id,pass:true,evidence:'Off was rejected'}))});
            }
            assert.equal(task().closed?.status, end);
            assert.equal(waitingCards(session).length, 0);
            await toggle('off', 'success');
            assert.equal(sleep().on, false);
          }
          facts.sleepLock = true;
        }
      } catch (error) { facts.error = error.stack; }
      writeFileSync(path, JSON.stringify(facts));
    }, 400);
  }, { global: true });
}
