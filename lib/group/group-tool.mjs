// The `deep_group` tool exposed to DSH's Deep PTC model so DSH participates in Deep Group as an
// equal peer alongside awakened Codex, Claude Code, and Antigravity CLIs.

import { ALL_MEMBER_IDS, GROUP_TOOL } from './group-state.mjs';

export const GROUP_GUIDANCE = [
  'Deep Group is active in this conversation: the user can wake and chat directly with local CLI peers (codex, claude, antigravity) in dedicated tabs beside this chat.',
  'You ("dsh") are a PEER member of Deep Group, NOT automatically the team leader. Do not take over or override the user’s direct conversations with other CLIs unless asked.',
  'Read team overview {domain,minimum} for the live roster. Prefer solo or one affordable qualified awake member. Leader consultations use help.ask {to,title,body,taskVersion,leaderRev} and wait for one-time user approval.',
  'Communicate with other Deep Group members using structured cards via the `deep_group` tool:',
  '- `action="status"` to see which CLIs are awake, recent cards, and active authorizations.',
  '- `action="send_card"` with `kind="reminder" | "bug_report" | "handoff" | "question"` to notify peers (bug_report / priority="high" auto-wakes an idle recipient).',
  '- `action="delegate_task"` to propose a task card for another member (requires explicit user authorization via a Deep PTC authorization card unless session-authorized).',
  '- `action="reply_card"` to acknowledge or report completion on an incoming card addressed to `dsh`.',
  '- `action="team"` with `op` and `args` for team progress shared with every member: op=list|changes|get to read; claim, start, progress {done,next,needs,evidence}, block, unblock, request, respond, deliver, review, item.create to write. Writes need expectRev for the work item; a conflict returns the latest item to re-check. Nothing here wakes a member.',
].join('\n');

export function groupToolDefinition(runtime) {
  return {
    name: GROUP_TOOL,
    resident: true,
    description: 'Collaborate as a peer in Deep Group with locally awakened CLIs (codex, claude, antigravity). Inspect group members/cards, send structured inter-agent cards (reminder, bug_report, handoff, question), request user-authorized task delegation, or reply to incoming cards.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['status', 'send_card', 'delegate_task', 'reply_card', 'team'] },
        op: { type: 'string', description: 'Team: overview (no receipt) | project.read | list | changes | get | item.create | item.update | item.close | claim | start | progress | block | unblock | request | request.update | respond | deliver | review | merge.record | trial.record | brief.publish | brief.withdraw. A selected leader uses leaderRev from overview for planning and taskVersion, title, body, minutes for temporary cards.' },
        args: { type: 'object', description: 'For action=team: overview {domain?} includes current assignment, blockers, recommendations and sender identity. child.open {itemId,expectRev,title} and child.finish {itemId,expectRev,childId,summary} record your own native child work. No cross-member spawn.' },
        to: { type: 'string', enum: [...ALL_MEMBER_IDS, 'all'], description: 'Recipient member id.' },
        kind: { type: 'string', enum: ['reminder', 'bug_report', 'handoff', 'question'], description: 'For send_card.' },
        title: { type: 'string', description: 'Card or delegated task title.' },
        summary: { type: 'string', description: 'Details or background context.' },
        priority: { type: 'string', enum: ['normal', 'high'], description: 'high auto-wakes an idle CLI recipient.' },
        severity: { type: 'string', description: 'For bug_report: critical | high | medium | low.' },
        repro: { type: 'string', description: 'For bug_report: reproduction steps or code location.' },
        items: { type: 'array', items: { type: 'string' }, description: 'Bullet items for send_card.' },
        goals: { type: 'array', items: { type: 'string' }, description: 'For delegate_task: concrete goals.' },
        constraints: { type: 'array', items: { type: 'string' }, description: 'For delegate_task: constraints.' },
        acceptance: { type: 'array', items: { type: 'string' }, description: 'For delegate_task: acceptance criteria.' },
        cardId: { type: 'string', description: 'For reply_card: target card id, e.g. gc-1.' },
        replyId: { type: 'string', description: 'For reply_card: optional idempotency key to prevent duplicate replies.' },
        text: { type: 'string', description: 'For reply_card: reply message.' },
        status: { type: 'string', enum: ['acknowledged', 'completed', 'open'], description: 'For reply_card.' },
      },
    },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const api = runtime.api;
      if (!api) throw new Error('Deep Group is not ready yet.');
      if (!api.enabled()) throw new Error('Deep Group is turned off in settings.');
      const session = exec.agent?.session;
      if (!session) throw new Error('No active conversation.');
      if (api.covers && !api.covers(session)) throw new Error('Deep Group requires a main Deep PTC session.');

      if (args.action === 'status') {
        const snap = api.manager.snapshotOf(session.id);
        return {
          awake: snap.awake,
          workspaceInfo: snap.workspaceInfo,
          execution: snap.execution,
          contextEpoch: snap.contextEpoch,
          clis: snap.clis.map(c => ({ id: c.id, available: c.available })),
          members: snap.members,
          pendingAuth: snap.pendingAuth,
          authorizations: Object.values(snap.authorizations ?? {}),
          recentCards: (snap.cards ?? []).slice(-10),
        };
      }
      if (args.action === 'send_card') {
        return api.manager.sendGroupCard(session, 'dsh', args);
      }
      if (args.action === 'delegate_task') {
        return api.manager.delegateTask(session, 'dsh', args);
      }
      if (args.action === 'reply_card') {
        return api.manager.replyCard(session, 'dsh', args);
      }
      if (args.action === 'team') {
        const team = runtime.team?.api ?? (await import('../team/team-context.mjs')).teamRuntime.api;
        if (!team) throw new Error('Team progress is not available.');
        return team.tool(session, { op: args.op, args: args.args });
      }
      throw new Error(`Unknown deep_group action: ${args.action}`);
    },
  };
}
