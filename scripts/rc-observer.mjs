// Loaded only by check-rc-web in its throwaway copy of the profile. No model provider is contacted.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolStep, ToolExecutionPipeline, executeToolBatch } from '@deepseek-ai/dsh-tools/pipeline';
import { bindingsOf, executeBindings } from './tools/bindings.mjs';
import { hostCapabilities } from './core/rc-host.mjs';
import { ledgerRuntime } from './interaction/ledger.mjs';
import { taskRuntime } from './tasks/task-tool.mjs';
import { groupRuntime } from './group/group-context.mjs';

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
        if (preset === 'deep-ptc') {
          const defs = bindingsOf(tools, agent, toolStep);
          facts.bindings = defs.map(d => d.name);
          facts.timeline = !!ctx.get('timeline');
          facts.autoResume = !!ctx.get('sessionAutoResume');
          facts.kind = hostCapabilities(ctx).sessionKind(agent.session);
          facts.workspace = hostCapabilities(ctx).workspace(agent.session).kind;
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
        }
      } catch (error) { facts.error = error.stack; }
      writeFileSync(path, JSON.stringify(facts));
    }, 400);
  }, { global: true });
}
