// Group System design baseline. No real host, CLI, network, accounts or session files.
// This script reports observations. Its purpose is not to freeze current bugs as expected behaviour.
import { strict as assert } from 'node:assert';
import { installTeam } from '../../lib/team/team-context.mjs';
import { groupToolDefinition } from '../../lib/group/group-tool.mjs';
import { blankGroup, foldGroup, GROUP_EVENT, groupContextText, inboxCardsFor } from '../../lib/group/group-state.mjs';
import { outboxRuntime } from '../../lib/interaction/outbox.mjs';
import { createGroupManager } from '../../lib/group/group-manager.mjs';
import { capacity, nativeQuota, rosterOf } from '../../lib/team/capacity.mjs';
import { overview, profilesFor } from '../../lib/team/coordination.mjs';

// An exhausted secondary window outlives the display cache. The other candidate stays fresh.
const exhausted = nativeQuota('codex', {
  primary: { usedPercent: 5, resetsAt: 4000 }, secondary: { usedPercent: 100, resetsAt: 2000 },
}, 1000);
const ratings = profilesFor([{ member: 'dsh', score: 5 }, { member: 'codex', score: 5 }], { members: {} });
const quotaProbe = [1000, 901001].map(now => {
  const roster = rosterOf({ members: {} }, { codex: { awake: true } }, {},
    { codex: exhausted, dsh: capacity(85, 'percent', 'user', now) }, now);
  const view = overview({ items: [], requests: [], members: [], roster, leader: 'codex', viewer: 'codex', ratings }, '', 5);
  return { now, codex: roster.find(m => m.id === 'codex').quota?.level ?? 'unknown', suggestion: view.suggestion };
});

const session = { id: 'design-fixture', cwd: process.cwd(), header: {} };
const agent = { session };
const host = { get: k => k === 'agents' ? { get: id => id === session.id ? agent : undefined } : undefined };
let teamState, def, manager, group = blankGroup(), seq = 0;
const frames = [];
const notifications = [];
const oldNotify = outboxRuntime.notify;
const cli = ['codex', 'claude', 'antigravity'];
const team = await installTeam({
  ...host, sessionProjections: { register(d) {
    def = d;
    teamState = d.init();
    return { stateOf: () => teamState };
  } },
  effect() {},
}, {
  enabled: () => true, covers: () => true, git: false, files: { remember() {} },
  readExecution: () => ({ state: 'ready' }),
  readTask: () => ({ enabled: true, status: 'confirmed', version: 1, rev: 1 }),
  cliMembers: () => group.members, manager: () => manager,
  appendPluginRecord(_, type, data) { teamState = def.apply(teamState, { type, data }); },
});
manager = createGroupManager({
  ctx: host, team, readExecution: () => ({ state: 'ready' }),
  store: { read: () => group, append(_, data) { group = foldGroup(group, { type: GROUP_EVENT, seq: ++seq, data }); } },
  detect: () => cli.map(id => ({ id, name: id, available: true, path: id + '.exe', transport: 'binary' })),
  startBridge: async () => ({ url: 'http://127.0.0.1:1', token: 'offline', close: async () => {} }),
  runnerFactory: id => ({ id, async send(_, { deltaText }) {
    frames.push({ id, deltaText });
    return { text: 'stub', tools: [] };
  }, interrupt() {}, stop() {} }),
});
const write = async (id, input) => {
  const res = await team.service.write(session, team.service.actorFor(session, id), input);
  assert.ok(res.ok, JSON.stringify(res.error));
  return res.result;
};
const runtime = { api: { enabled: () => true, covers: () => true, manager }, team: { api: team } };
const tool = groupToolDefinition(runtime);
const probe = op => tool.execute({ action: 'team', op, args: {} }, { agent });
try {
  for (const id of cli) await manager.wake(session, id);
  await write('user', { op: 'leader.set', leader: 'codex', leaderRev: 0 });
  const { itemId } = await write('codex', { op: 'item.create', title: 'Unrelated interface', owner: 'antigravity', reviewers: ['codex'], leaderRev: 1 });
  const before = frames.length;
  const strings = new Set([team.digest(session)]);
  for (let i = 1; i <= 100; i++) {
    await write('antigravity', { op: 'progress', itemId, expectRev: teamState.items[itemId].rev, next: 'interface-step-' + i });
    // Sample the plugin-supplied fragment, not an LLM request.
    strings.add(team.digest(session));
  }
  const triggered = frames.length - before;
  // Two deliberate turns to inspect the adapter boundary. The runner only captures data.
  await manager.sendToCli(session, 'claude', 'independent task', { taskVersion: 1 });
  await manager.sendToCli(session, 'claude', 'independent task', { taskVersion: 1 });
  const { requestId } = await write('codex', { op: 'request', kind: 'handoff', to: ['dsh'], title: 'read semantics' });
  const receipt = () => teamState.requests[requestId].recipients.dsh.state;
  const initial = receipt();
  const direct = await team.service.read(session, team.service.actorFor(session, 'dsh'), { op: 'overview' });
  const directReceipt = receipt();
  const fromTool = await probe('overview');
  const toolReceipt = receipt();
  const shape = response => response.data?.work ? 'overview' : response.data?.items ? 'list' : 'other';
  const repeated = frames.slice(-2).map(f => f.deltaText.includes('interface-step-100'));
  outboxRuntime.notify = async (_agent, _channel, _text, _summary, options) => {
    notifications.push(options?.wake !== false);
    return 'sent';
  };
  const unrelated = await manager.sendGroupCard(session, 'antigravity', {
    kind: 'reminder', to: 'claude', title: 'fixture-review',
  });
  const inRecent = groupContextText(group).includes(unrelated.id);
  const broadcast = await manager.sendGroupCard(session, 'dsh', {
    kind: 'reminder', to: 'all', title: 'shared-notice',
  });
  await manager.replyCard(session, 'claude', { cardId: broadcast.id, status: 'completed', text: 'my part only' });
  const card = group.cards.find(c => c.id === broadcast.id);
  console.log(JSON.stringify({
    quotaProbe,
    progressWrites: 100, cliTurnsCausedByProgress: triggered,
    distinctDshFragmentsIncludingInitial: strings.size, unrelatedProgressInDsh: [...strings].at(-1).includes('interface-step-100'),
    unrelatedProgressInTwoExplicitClaudeTurns: repeated,
    request: { initial, directOverview: [shape(direct), directReceipt], dshToolOverview: [shape(fromTool), toolReceipt] },
    cards: { unrelatedReminderInDshRecent: inRecent, broadcastOverall: card.status,
      perRecipient: Object.fromEntries(Object.entries(card.deliveries).map(([id, d]) => [id, d.state])),
      stillInCodexInbox: inboxCardsFor(group, 'codex').some(c => c.id === card.id),
      wakeEnabledNoticesToDsh: notifications.filter(Boolean).length },
  }, null, 2));
} finally {
  outboxRuntime.notify = oldNotify;
  await manager.dispose();
  team.service.dispose();
}
