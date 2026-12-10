// Deep PTC state snapshot builder and authenticated loopback HTTP bridge for Deep Group.
//
// External CLI agents (Codex, Claude Code, Antigravity) talk to their mounted stdio MCP server
// (lib/group/mcp-server.mjs) or fallback CLI helper (lib/group/bridge-cli.mjs), which in turn calls
// this localhost-only HTTP bridge with a per-process random bearer token. That keeps every Deep PTC
// service (task card, project cards, conversation cards, inter-agent cards, user-authorized task
// delegation) accessible to external CLIs without exposing anything outside 127.0.0.1.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readJsonBody, sendJson } from '../core/http-json.mjs';
import { ledgerRuntime } from '../interaction/ledger.mjs';
import { ledgerDigest } from '../interaction/ledger-state.mjs';
import { projectRuntime } from '../project/project-context.mjs';
import { cardsPath } from '../project/project-state.mjs';
import { sleepRuntime } from '../sleep/sleep-context.mjs';
import { taskRuntime } from '../tasks/task-tool.mjs';
import { taskView } from '../tasks/task-state.mjs';
import { stateText as taskStateText } from '../tasks/task-text.mjs';
import { CLI_MEMBER_IDS, inboxCardsFor, memberLabel } from './group-state.mjs';

const hashOf = value => createHash('sha256').update(JSON.stringify(value ?? '')).digest('hex').slice(0, 16);

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

/**
 * Read the current Deep PTC state for a session, plus an incremental delta relative to `cursor`.
 * Never throws: missing layers degrade cleanly to empty sections.
 */
export function readDeepPtcSnapshot(ctx, session, groupState, memberId, cursor = {}) {
  const cwd = session?.cwd ?? session?.header?.cwd ?? '';
  const taskState = safe(() => taskRuntime.api?.read?.(session), undefined);
  const task = taskState ? safe(() => taskView(taskState), undefined) : undefined;
  const taskText = taskState ? safe(() => taskStateText(taskState), '') : '';

  const projectApi = projectRuntime.api;
  const projectState = safe(() => projectApi?.stateOf?.(session), undefined);
  const projectFile = safe(() => projectApi?.store ? cardsPath(ctx, projectApi.store, session) : undefined, undefined);
  const projectDoc = safe(() => projectFile ? projectApi.store.read(projectFile)?.doc : undefined, undefined);
  const projectCards = Array.isArray(projectDoc?.cards)
    ? projectDoc.cards.map(card => ({
      id: card.id,
      kind: card.kind,
      category: card.category,
      title: card.title,
      items: (card.items ?? []).map(item => ({ id: item.id, text: item.text, status: item.status })),
    }))
    : (Array.isArray(projectState?.cards) ? projectState.cards : []);

  const sleep = safe(() => sleepRuntime.read?.(session), { on: false, phase: 'off' });
  const ledger = safe(() => ledgerRuntime.store?.read?.(session), undefined);
  const activeUiCards = ledger ? safe(() => ledgerDigest(ledger), []) : [];

  const members = [
    { id: 'dsh', label: memberLabel('dsh'), awake: true, status: 'peer' },
    ...CLI_MEMBER_IDS.map(id => {
      const m = groupState?.members?.[id];
      return { id, label: memberLabel(id), awake: m?.awake === true, status: m?.status ?? 'sleeping' };
    }),
  ];
  const inbox = inboxCardsFor(groupState, memberId);
  const authorizations = Object.values(groupState?.authorizations ?? {});
  const recentCards = (groupState?.cards ?? []).slice(-12);

  const nextCursor = {
    taskHash: hashOf(taskText),
    projectHash: hashOf(projectCards),
    sleepHash: hashOf({ on: sleep?.on, phase: sleep?.phase }),
    cardSeq: Number(groupState?.seq ?? 0),
    inboxIds: inbox.map(c => `${c.id}:${c.status}:${c.updatedAt}`),
  };

  const prevInbox = new Set(Array.isArray(cursor?.inboxIds) ? cursor.inboxIds : []);
  const newInbox = inbox.filter(c => !prevInbox.has(`${c.id}:${c.status}:${c.updatedAt}`));

  const changed = {
    task: nextCursor.taskHash !== cursor?.taskHash,
    project: nextCursor.projectHash !== cursor?.projectHash,
    sleep: nextCursor.sleepHash !== cursor?.sleepHash,
    inbox: newInbox.length > 0,
  };

  const full = {
    sessionId: session?.id ?? '',
    cwd,
    member: memberId,
    task: task ?? null,
    taskText,
    projectCards,
    deepSleep: { on: sleep?.on === true, phase: sleep?.phase ?? 'off' },
    activeUiCards,
    group: {
      members,
      inbox,
      recentCards,
      authorizations,
    },
  };

  const deltaLines = [];
  if (changed.task && taskText) {
    deltaLines.push('## Deep PTC Task Card (updated)', taskText);
  }
  if (changed.project && projectCards.length) {
    deltaLines.push('## Deep PTC Project Cards (PROJECT-CARDS.md, updated)');
    for (const card of projectCards.slice(0, 12)) {
      deltaLines.push(`- [${card.kind}] ${card.title}:`);
      for (const item of (card.items ?? []).slice(0, 10)) {
        deltaLines.push(`  - ${item.id}: ${item.text}${item.status && item.status !== 'active' ? ` (${item.status})` : ''}`);
      }
    }
  }
  if (changed.sleep && sleep?.on) {
    deltaLines.push(`## Deep Sleep: active (phase=${sleep.phase})`);
  }
  if (newInbox.length) {
    deltaLines.push('## New Deep Group Cards for you');
    for (const card of newInbox) {
      deltaLines.push(`- [${card.id}] ${card.kind}${card.priority === 'high' ? ' (HIGH)' : ''} from ${card.from} → ${card.to}: ${card.title} [${card.status}]`);
      if (card.summary) deltaLines.push(`  summary: ${card.summary}`);
      if (card.repro) deltaLines.push(`  repro: ${card.repro}`);
      for (const item of (card.items ?? [])) deltaLines.push(`  - [${item.section}] ${item.text}`);
    }
  }

  return {
    full,
    changed,
    newInbox,
    cursor: nextCursor,
    deltaText: deltaLines.join('\n'),
  };
}

/** Build the concise system instruction given to awakened external CLIs. */
export function buildCliSystemPrompt(memberId, bridgeCliPath) {
  return [
    `You are "${memberId}", a peer AI member of Deep Group inside DeepSeek Harness (Deep PTC mode).`,
    'You are NOT subordinate to DSH unless the user explicitly delegates a task; the user talks directly to you in your own tab.',
    'Shared Deep PTC capabilities are exposed via the `deep_group` MCP server tools:',
    '- `deep_group_read_state`: read Deep PTC task card, PROJECT-CARDS.md rules, group members, and incoming cards.',
    '- `deep_group_post_card`: post rich Deep PTC UI cards (stats, rows, progress, bars, steps, table, tags, text, callout, buttons) to the user.',
    '- `deep_group_send_card`: communicate with other agents (dsh, codex, claude, antigravity, all) using structured cards (`reminder`, `bug_report`, `handoff`, `question`). Prefer cards over plain prose for cross-agent notices and bug reports.',
    '- `deep_group_delegate_task`: assign a structured task card to another agent. Unless already session-authorized, Deep PTC asks the user via an authorization card before dispatching.',
    '- `deep_group_reply_card`: acknowledge or reply to an incoming inter-agent card.',
    '- `deep_group_list_cards`: inspect recent group cards and pending delegations.',
    bridgeCliPath
      ? `Fallback if MCP tools are unavailable: run \`node ${JSON.stringify(bridgeCliPath)} <read_state|post_card|send_card|delegate_task|reply_card|list_cards> '<json>'\` (DEEP_GROUP_URL, DEEP_GROUP_TOKEN, DEEP_GROUP_SESSION, DEEP_GROUP_MEMBER are already set in your environment).`
      : '',
  ].filter(Boolean).join('\n');
}

function tokenMatches(expected, actual) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false;
  try { return timingSafeEqual(Buffer.from(expected), Buffer.from(actual)); } catch { return false; }
}

/**
 * Start a localhost-only authenticated HTTP bridge serving external MCP servers and CLI helpers.
 * @param handlers - `{ readState, postCard, sendCard, delegateTask, replyCard, listCards }`.
 */
export async function startGroupBridge(handlers, { logger } = {}) {
  const token = randomBytes(24).toString('hex');
  const server = createServer((req, res) => {
    const auth = String(req.headers['x-deep-group-token'] ?? '');
    if (!tokenMatches(token, auth)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    const handle = async () => {
      if (req.method === 'GET' && path === '/v1/context') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        const member = url.searchParams.get('member') ?? 'dsh';
        const data = await handlers.readState({ sessionId, member });
        return sendJson(res, 200, { ok: true, data });
      }
      if (req.method === 'GET' && path === '/v1/cards') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        const member = url.searchParams.get('member') ?? 'dsh';
        const data = await handlers.listCards({ sessionId, member });
        return sendJson(res, 200, { ok: true, data });
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'GET, POST' });
        res.end();
        return;
      }
      const body = await readJsonBody(req, 512 * 1024);
      if (path === '/v1/card') return sendJson(res, 200, { ok: true, data: await handlers.postCard(body) });
      if (path === '/v1/send-card') return sendJson(res, 200, { ok: true, data: await handlers.sendCard(body) });
      if (path === '/v1/delegate') return sendJson(res, 200, { ok: true, data: await handlers.delegateTask(body) });
      if (path === '/v1/reply-card') return sendJson(res, 200, { ok: true, data: await handlers.replyCard(body) });
      return sendJson(res, 404, { ok: false, error: 'not found' });
    };

    handle().catch(error => {
      logger?.warn?.('Deep Group bridge error on %s: %s', path, error?.message ?? error);
      try { sendJson(res, 400, { ok: false, error: String(error?.message ?? error) }); } catch { /* closed */ }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token,
    close: () => new Promise(resolve => { try { server.close(() => resolve()); } catch { resolve(); } }),
  };
}
