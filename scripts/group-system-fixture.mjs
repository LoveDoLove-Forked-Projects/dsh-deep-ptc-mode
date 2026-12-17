// Imported ONLY by a disposable copy in check-group-system. No model or native
// account: runner turns exercise the actual authenticated loopback team endpoint.
import { callBridge } from './group/mcp-server.mjs';
import { mcpServerEnv } from './group/runner-context.mjs';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { noticeMessage } from './interaction/sources.mjs';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BRIDGE_CLI_PATH } from './group/runner-context.mjs';

// Exercise the real agent inbox, loop and completion event. The local adapter
// handles this request without credentials, storage access or a network call.
export function localModel(ctx) {
  class Offline extends LlmAdapter {
    async *stream(input) {
      const text = 'Offline Group System check';
      // The workspace path and the tool guide both mention group-system. Only
      // count a structured packet on the latest plugin-owned notice.
      const notice = input.messages?.findLast(m => m.source?.kind === 'deep-ptc-system');
      let work = null;
      if (notice?.source?.channel === 'continue') {
        const raw = notice.content?.find(c => c.type === 'text')?.text ?? '';
        const packet = JSON.parse(raw.slice(raw.indexOf('\n') + 1));
        if (packet.source?.id === 'group-system' && packet.target === 'dsh') work = packet.work?.itemId ?? null;
      }
      appendFileSync(join(process.env.DSH_HOME,'model-checks.txt'), JSON.stringify({
        purpose:input.purpose ?? 'conversation', work,
      }) + '\n');
      yield {type:'block-start',index:0,blockType:'text'};
      yield {type:'text-delta',index:0,text};
      yield {type:'block-end',index:0,block:{type:'text',text}};
      yield {type:'finish',reason:{kind:'stop'}};
    }
  }
  ctx.inject(['llm'], child => { child.llm.registerAdapter(['gs-fixture'], new Offline()); });
  ctx.on('agent/created', ({ agent }) => {
    agent.model.select({provider:'gs-fixture',model:'loopback'});
  },{global:true});
}

export function setupBoard(ctx) {
  ctx.on('agent/created', ({ agent }) => {
    setImmediate(async () => {
      if (agent.session.header.cwd !== process.cwd() || setupBoard.seeded) return;
      setupBoard.seeded = true;
      const workspace = await ctx.get('workspaceRegistry').create(process.cwd(), 'Group System');
      await workspace.attachSession(agent.session.id);
      // Lock the selected preset via the real turn driver, which owns turn numbering.
      agent.session.append('session/title', { title:'System Trial',messageSeqs:[],source:{kind:'user'} });
      agent.followup(await noticeMessage('notice','Open the offline board','Fixture'));
    });
  }, { global:true });
}

export const fixture = {
  detect: () => ['codex','claude','antigravity'].map(id => ({ id, name:id, available:true, path:id + '.exe', transport:'binary', source:'test' })),
  runnerFactory(id, options) {
    const env = mcpServerEnv(options.bridge, options.sessionId, id);
    const config = { url: env.DEEP_GROUP_URL, token: env.DEEP_GROUP_TOKEN, member:id, sessionId:options.sessionId };
    const call = async (op, args) => {
      if (id !== 'antigravity') return callBridge('deep_group_team', { op, args }, config);
      // Use the shipped agy fallback in a separate process, including the actual
      // runner-bound credential, not a shortcut to the in-process team service.
      const result = await promisify(execFile)(process.execPath, [BRIDGE_CLI_PATH, 'team', JSON.stringify({op,args})],
        {env:{...process.env,...env},windowsHide:true,timeout:15000});
      return JSON.parse(result.stdout);
    };
    return {
      id, cwd: options.cwd, stop() {}, interrupt() {},
      async send(prompt, { onTurnReady }) {
        onTurnReady?.();
        const envelope = JSON.parse(prompt);
        const view = await call('overview');
        if (envelope.text === 'propose-fixture') {
          await call('task.propose', { leaderRev: view.leaderRev, taskRev: view.task.rev, items:[
            { section:'goal', text:'Test the controlled handoff' },
            { section:'acceptance', text:'Receive a reviewed delivery' }] });
        } else if (envelope.text === 'plan-fixture') {
          const args = { taskVersion:view.task.version, leaderRev:view.leaderRev, expectRev:view.system.planRev,
            plan: { title:'并发模块交付与集成验证', rules:[
              { id:'build', when:{ open:'W1' }, action:{ start:'W1', target:'codex' } },
              { id:'check', when:{ submitted:'W1' }, action:{ review:'W1', target:'claude' } },
              { id:'integration', when:{accepted:'W1'}, action:{start:'W2',target:'dsh'} },
            ] } };
          const { token } = await call('plan.preview', args);
          await call('plan.commit', { ...args, token, opId:'publish-'+view.system.planRev });
        } else if (envelope.text === 'lead-fixture') {
          if (view.leader !== id) throw Error('Not the appointed leader');
          const target = id === 'claude' ? 'antigravity' : 'codex';
          const { itemId } = await call('item.create',{title:'Handoff ' + id,owner:target,reviewers:[id],leaderRev:view.leaderRev,opId:'leader-item'});
          await call('brief.publish',{leaderRev:view.leaderRev, taskVersion:view.task.version, item:itemId,
            purpose:'start',delivery:'withWork',receipt:'each',recipients:[target],title:'Scope',body:'For '+itemId,opId:'scope'});
          const plan={rules:[
            {id:'work',when:{open:itemId},action:{start:itemId,target}},
            {id:'review',when:{submitted:itemId},action:{review:itemId,target:id}},
          ]};
          const args={taskVersion:view.task.version,leaderRev:view.leaderRev,expectRev:view.system.planRev,plan};
          const {token}=await call('plan.preview',args);
          await call('plan.commit',{...args,token,opId:'lead-' + id});
        } else {
          const packet = JSON.parse(envelope.text);
          const {itemId}=packet.work;
          if (packet.target !== id || !['W1','W4','W5'].includes(itemId)) throw Error('Wrong handoff');
          if (packet.command === 'start') {
            if (itemId !== 'W1') {
              const [b]=packet.briefs;
              if (packet.briefs.length !== 1 || b.body !== 'For '+itemId) throw Error('Incorrect scoped brief');
              await call('card.ack',{cardId:b.id,rev:b.rev,opId:'ack-'+itemId});
            }
            const started = await call('start', { itemId, expectRev:packet.work.rev, opId:'start-'+itemId });
            await call('deliver', { itemId, expectRev:started.rev, summary:'Synthetic evidence', opId:'deliver-'+itemId });
          } else if (packet.command === 'review') {
            if (packet.briefs.length !== 0) throw Error('Other member brief reached reviewer');
            await call('review', { itemId, expectRev:packet.work.rev, deliveryId:packet.work.deliveryId, verdict:'pass', opId:'review-'+itemId });
          } else throw Error('Unexpected duty');
        }
        return { text:'Synthetic turn completed', tools:[] };
      },
    };
  },
};
