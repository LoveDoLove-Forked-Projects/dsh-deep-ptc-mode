// Deep Group runtime manager: coordinates local CLI runners, live streaming over SSE, incremental
// Deep PTC state injection, card-based inter-agent communication, and user-authorized task
// delegation across DSH and awakened external CLIs (Codex, Claude Code, Antigravity).

import { randomUUID } from 'node:crypto';
import { readCardInput } from '../cards/cards.mjs';
import { ledgerRuntime } from '../interaction/ledger.mjs';
import { outboxRuntime } from '../interaction/outbox.mjs';
import { noticeMessage } from '../interaction/sources.mjs';
import { detectClis } from './cli-detect.mjs';
import { createCliRunner } from './cli-runners.mjs';
import { macPathDirs, windowsPathDirs } from './platform-probe.mjs';
import { readDeepPtcSnapshot, startGroupBridge } from './group-bridge.mjs';
import { ALL_MEMBER_IDS, CLI_MEMBER_IDS, blankGroup, groupRecords, groupView, memberLabel, pairKey } from './group-state.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function formatIncomingCardPrompt(card) {
  const lines = [
    `[Deep Group Card ${card.id} · ${card.kind}${card.priority === 'high' ? ' · HIGH PRIORITY' : ''}]`,
    `From: ${memberLabel(card.from)} (${card.from}) → To: ${memberLabel(card.to)} (${card.to})`,
    `Title: ${card.title}`,
  ];
  if (card.severity) lines.push(`Severity: ${card.severity}`);
  if (card.summary) lines.push(`Summary: ${card.summary}`);
  if (card.repro) lines.push(`Repro: ${card.repro}`);
  if (Array.isArray(card.items) && card.items.length) {
    lines.push('Items:');
    for (const item of card.items) lines.push(`- [${item.section}] ${item.text}`);
  }
  lines.push(`When done or acknowledged, call deep_group_reply_card with cardId="${card.id}".`);
  return lines.join('\n');
}

function buildDelegationUiCard(card) {
  const rows = [
    { label: '派发方 / From', value: memberLabel(card.from) },
    { label: '接收方 / To', value: memberLabel(card.to) },
    { label: '任务卡片 / Card', value: card.id },
  ];
  const blocks = [{ type: 'rows', items: rows }];
  if (card.summary) blocks.push({ type: 'text', text: card.summary.slice(0, 600) });
  if (card.items?.length) {
    blocks.push({
      type: 'steps',
      items: card.items.slice(0, 12).map(item => ({
        label: `[${item.section}] ${item.text}`,
        status: card.status === 'approved' ? 'active' : card.status === 'completed' ? 'done' : card.status === 'rejected' ? 'failed' : 'todo',
      })),
    });
  }
  const parsed = readCardInput({
    id: `deep-group-${card.id}`,
    title: `Deep Group 任务委派 · ${card.title}`,
    subtitle: card.status === 'pending_auth'
      ? `${memberLabel(card.from)} 请求向 ${memberLabel(card.to)} 下发任务（可在 Deep Group 面板或对应对话页批准）`
      : card.status === 'approved'
        ? `已授权派发（${card.authRule === 'session' ? '本会话自动授权' : '单次授权'}）`
        : card.status === 'rejected' ? '用户已拒绝该委派' : '已完成',
    icon: 'task',
    tone: card.status === 'rejected' ? 'danger' : card.status === 'approved' ? 'success' : 'warn',
    blocks,
    note: card.status === 'pending_auth' ? '在顶栏「Deep Group」或对应 CLI 对话标签页中点击批准/拒绝。' : undefined,
  });
  return parsed.issues ? undefined : parsed.card;
}

function buildInterAgentUiCard(card) {
  const rows = [
    { label: '类型 / Kind', value: card.kind },
    { label: '发送方 / From', value: memberLabel(card.from) },
    { label: '接收方 / To', value: memberLabel(card.to) },
  ];
  if (card.severity) rows.push({ label: '严重程度 / Severity', value: card.severity });
  const blocks = [{ type: 'rows', items: rows }];
  if (card.summary) blocks.push({ type: 'text', text: card.summary.slice(0, 800) });
  if (card.repro) blocks.push({ type: 'callout', tone: 'warn', text: card.repro.slice(0, 600) });
  if (card.items?.length) {
    blocks.push({
      type: 'steps',
      items: card.items.slice(0, 10).map(item => ({ label: `[${item.section}] ${item.text}`, status: 'todo' })),
    });
  }
  const parsed = readCardInput({
    id: `deep-group-${card.id}`,
    title: card.kind === 'bug_report' ? `Bug 报告 · ${card.title}`
      : card.kind === 'reminder' ? `提醒 · ${card.title}`
      : `Deep Group · ${card.title}`,
    subtitle: `${memberLabel(card.from)} → ${memberLabel(card.to)} (${card.id})`,
    icon: card.kind === 'bug_report' ? 'alert' : card.kind === 'reminder' ? 'clock' : 'flow',
    tone: card.tone,
    blocks,
  });
  return parsed.issues ? undefined : parsed.card;
}

/**
 * Create the profile-level Deep Group manager.
 * @param options - `{ ctx, store, detect, runnerFactory, startBridge, customPaths }`.
 */
export function createGroupManager({
  ctx,
  store,
  detect = detectClis,
  runnerFactory = createCliRunner,
  startBridge = startGroupBridge,
  customPaths = () => ({}),
} = {}) {
  // sessionId -> Map<member, runner>
  const runners = new Map();
  // sessionId -> Map<member, { id, text, tools, at }> (live in-flight stream buffer)
  const streams = new Map();
  // sessionId -> Set<listener(event)>
  const listeners = new Map();
  let bridgePromise;
  let bridgeInstance;
  let cliCache;
  let cliCacheAt = 0;
  let cliCacheKey = '';
  let pathDirsCache;
  const CLI_TTL_MS = 60_000;

  const agentOf = sessionId => {
    try { return ctx.get?.('agents')?.get?.(sessionId); } catch { return undefined; }
  };
  const sessionOf = sessionId => agentOf(sessionId)?.session;
  const readState = session => session ? (store.read(session) ?? blankGroup()) : blankGroup();

  function emit(sessionId, event) {
    const subs = listeners.get(sessionId);
    if (!subs?.size) return;
    for (const fn of subs) {
      try { fn(event); } catch { /* ignore broken client listener */ }
    }
  }

  // Recovered real PATH dirs, computed once per manager (used to augment spawned CLIs' PATH). Best-effort.
  function getPathDirs() {
    if (pathDirsCache) return pathDirsCache;
    try {
      pathDirsCache = process.platform === 'win32' ? windowsPathDirs({ env: process.env })
        : process.platform === 'darwin' ? macPathDirs({ env: process.env }) : [];
    } catch { pathDirsCache = []; }
    return pathDirsCache;
  }

  // Detection is cached briefly and invalidated on refresh, on config (customPaths) change, or when it
  // aged out. A safety net degrades to "all unavailable" rather than letting a probe error escape into a
  // route or the host — Deep Group failure must never take other features down with it.
  function listClis(refresh = false) {
    let custom = {};
    try { custom = customPaths() ?? {}; } catch { custom = {}; }
    const key = JSON.stringify(custom);
    const stale = Date.now() - cliCacheAt > CLI_TTL_MS;
    if (!cliCache || refresh || stale || key !== cliCacheKey) {
      try {
        cliCache = detect({ customPaths: custom });
      } catch {
        cliCache = detectClis({ probes: { windowsPathDirs: () => [], macPathDirs: () => [], msixCodexPath: () => '', npmGlobalRoot: () => '' } });
      }
      cliCacheAt = Date.now();
      cliCacheKey = key;
    }
    return cliCache;
  }

  function invalidateClis() { cliCache = undefined; cliCacheAt = 0; cliCacheKey = ''; }

  function liveStreamsOf(sessionId) {
    const map = streams.get(sessionId);
    if (!map?.size) return {};
    const out = {};
    for (const [member, entry] of map) out[member] = { ...entry };
    return out;
  }

  function snapshotOf(sessionId) {
    const session = sessionOf(sessionId);
    const view = groupView(readState(session));
    return {
      sessionId,
      clis: listClis(false),
      ...view,
      streams: liveStreamsOf(sessionId),
    };
  }

  async function ensureBridge() {
    if (bridgeInstance) return bridgeInstance;
    bridgePromise ??= startBridge({
      readState: async ({ sessionId, member }) => {
        const session = sessionOf(sessionId);
        if (!session) throw new Error(`Unknown session: ${sessionId}`);
        const state = readState(session);
        const snap = readDeepPtcSnapshot(ctx, session, state, member, state.cursors?.[member]);
        return snap.full;
      },
      listCards: async ({ sessionId, member }) => {
        const session = sessionOf(sessionId);
        if (!session) throw new Error(`Unknown session: ${sessionId}`);
        const state = readState(session);
        return {
          member,
          cards: state.cards,
          authorizations: Object.values(state.authorizations ?? {}),
        };
      },
      postCard: async body => {
        const session = sessionOf(body.sessionId);
        if (!session) throw new Error(`Unknown session: ${body.sessionId}`);
        return postUiCard(session, body.from || body.member || 'dsh', body);
      },
      sendCard: async body => {
        const session = sessionOf(body.sessionId);
        if (!session) throw new Error(`Unknown session: ${body.sessionId}`);
        return sendGroupCard(session, body.from || body.member || 'dsh', body);
      },
      delegateTask: async body => {
        const session = sessionOf(body.sessionId);
        if (!session) throw new Error(`Unknown session: ${body.sessionId}`);
        return delegateTask(session, body.from || body.member || 'dsh', body);
      },
      replyCard: async body => {
        const session = sessionOf(body.sessionId);
        if (!session) throw new Error(`Unknown session: ${body.sessionId}`);
        return replyCard(session, body.from || body.member || 'dsh', body);
      },
    }, { logger: ctx.logger }).then(instance => {
      bridgeInstance = instance;
      return instance;
    }).catch(error => {
      bridgePromise = undefined;
      throw error;
    });
    return bridgePromise;
  }

  function sessionRunners(sessionId) {
    let map = runners.get(sessionId);
    if (!map) runners.set(sessionId, map = new Map());
    return map;
  }

  async function ensureRunner(session, member) {
    const map = sessionRunners(session.id);
    if (map.has(member)) return map.get(member);
    const cli = listClis(false).find(row => row.id === member) ?? listClis(true).find(row => row.id === member);
    if (!cli || !cli.available) {
      throw new Error(cli?.note || `${memberLabel(member)} CLI was not found on this machine.`);
    }
    const bridge = await ensureBridge();
    const state = readState(session);
    const initialSessionId = state.members?.[member]?.nativeSessionId || '';
    const cwd = session.cwd ?? session.header?.cwd ?? process.cwd();
    const runner = runnerFactory(member, { cli, cwd, sessionId: session.id, bridge, initialSessionId, pathDirs: getPathDirs() });
    map.set(member, runner);
    return runner;
  }

  async function postMainLedgerCard(session, cardBody) {
    if (!cardBody || !ledgerRuntime.store) return undefined;
    try {
      const { version } = await ledgerRuntime.store.post(session, cardBody.id, cardBody);
      return version?.id;
    } catch (error) {
      ctx.logger?.warn?.('Deep Group: could not mirror card to main ledger (%s)', error?.message ?? error);
      return undefined;
    }
  }

  async function notifyDsh(session, text, summary) {
    const agent = agentOf(session.id);
    if (!agent) return false;
    try {
      const message = await noticeMessage('notice', text, summary);
      if (outboxRuntime.notify) {
        outboxRuntime.notify(agent, message);
        return true;
      }
      if (typeof agent.steer === 'function') {
        agent.steer(message);
        return true;
      }
    } catch (error) {
      ctx.logger?.warn?.('Deep Group: could not notify DSH (%s)', error?.message ?? error);
    }
    return false;
  }

  async function wake(session, member) {
    if (!CLI_MEMBER_IDS.includes(member)) throw new Error(`Unknown CLI member: ${member}`);
    const cli = listClis(false).find(row => row.id === member) ?? listClis(true).find(row => row.id === member);
    if (!cli || !cli.available) {
      throw new Error(cli?.note || `${memberLabel(member)} CLI is not installed locally.`);
    }
    await store.append(session, groupRecords.wake(member, cli.path));
    await ensureBridge();
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return snapshotOf(session.id);
  }

  async function sleep(session, member) {
    if (!CLI_MEMBER_IDS.includes(member)) throw new Error(`Unknown CLI member: ${member}`);
    const map = runners.get(session.id);
    const runner = map?.get(member);
    if (runner) {
      runner.stop();
      map.delete(member);
    }
    streams.get(session.id)?.delete(member);
    await store.append(session, groupRecords.sleep(member));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return snapshotOf(session.id);
  }

  async function sendToCli(session, member, text, { role = 'user', from = 'user' } = {}) {
    if (!CLI_MEMBER_IDS.includes(member)) throw new Error(`Unknown CLI member: ${member}`);
    const trimmed = String(text ?? '').trim();
    if (!trimmed) throw new Error('Message text is empty.');
    const stateBefore = readState(session);
    if (!stateBefore.members?.[member]?.awake) {
      await wake(session, member);
    }
    if (stateBefore.members?.[member]?.status === 'running') {
      throw new Error(`${memberLabel(member)} is already running a turn. Wait or stop it first.`);
    }

    const userMsgId = `gm-${randomUUID().slice(0, 8)}`;
    if (role === 'user') {
      await store.append(session, groupRecords.message(member, {
        id: userMsgId, role: 'user', from, to: member, text: trimmed, at: Date.now(),
      }));
    }
    await store.append(session, groupRecords.memberState(member, { status: 'running', lastError: '' }));

    const state = readState(session);
    const snap = readDeepPtcSnapshot(ctx, session, state, member, state.cursors?.[member]);
    const streamId = `gm-${randomUUID().slice(0, 8)}`;
    let sessionStreams = streams.get(session.id);
    if (!sessionStreams) streams.set(session.id, sessionStreams = new Map());
    sessionStreams.set(member, { id: streamId, text: '', tools: [], at: Date.now() });
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });

    let runner;
    try {
      runner = await ensureRunner(session, member);
    } catch (error) {
      sessionStreams.delete(member);
      await store.append(session, groupRecords.memberState(member, { status: 'error', lastError: String(error?.message ?? error) }));
      emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
      throw error;
    }

    // Run turn asynchronously if caller only wants dispatch, or await completion here.
    try {
      const result = await runner.send(trimmed, {
        deltaText: snap.deltaText,
        onSessionId: nativeSessionId => {
          void store.append(session, groupRecords.memberState(member, { nativeSessionId })).catch(() => {});
        },
        onTool: toolName => {
          const cur = sessionStreams.get(member);
          if (cur) {
            cur.tools = [...cur.tools, toolName].slice(-16);
            emit(session.id, { type: 'stream', member, id: cur.id, text: cur.text, tools: cur.tools });
          }
        },
        onDelta: (_delta, fullText) => {
          const cur = sessionStreams.get(member);
          if (cur) {
            cur.text = fullText;
            emit(session.id, { type: 'stream', member, id: cur.id, text: cur.text, tools: cur.tools });
          }
        },
      });
      sessionStreams.delete(member);
      await store.append(session, groupRecords.cursor(member, snap.cursor));
      if (result.text) {
        await store.append(session, groupRecords.message(member, {
          id: streamId, role: 'assistant', from: member, to: 'user', text: result.text, tools: result.tools, at: Date.now(),
        }));
      }
      await store.append(session, groupRecords.memberState(member, {
        status: 'idle',
        lastError: '',
        ...(result.nativeSessionId ? { nativeSessionId: result.nativeSessionId } : {}),
      }));
      emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
      return { ok: true, text: result.text, nativeSessionId: result.nativeSessionId, interrupted: result.interrupted === true };
    } catch (error) {
      sessionStreams.delete(member);
      const message = String(error?.message ?? error);
      await store.append(session, groupRecords.memberState(member, { status: 'error', lastError: message }));
      emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
      throw error;
    }
  }

  function interrupt(session, member) {
    runners.get(session.id)?.get(member)?.interrupt?.();
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return { ok: true };
  }

  async function clearThread(session, member) {
    if (!CLI_MEMBER_IDS.includes(member)) throw new Error(`Unknown CLI member: ${member}`);
    const map = runners.get(session.id);
    if (map?.has(member)) {
      map.get(member).stop();
      map.delete(member);
    }
    streams.get(session.id)?.delete(member);
    await store.append(session, groupRecords.clearThread(member));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return snapshotOf(session.id);
  }

  async function postUiCard(session, from, payload) {
    const parsed = readCardInput({
      id: payload.id || `dg-${Date.now().toString(36)}`,
      title: payload.title,
      subtitle: payload.subtitle || `Deep Group · ${memberLabel(from)}`,
      icon: payload.icon,
      tone: payload.tone || 'info',
      blocks: payload.blocks,
      lines: payload.lines,
      note: payload.note,
      actions: payload.actions,
    });
    if (parsed.issues !== undefined) throw new Error(parsed.issues.join('; '));
    const cardId = `gc-${randomUUID().slice(0, 8)}`;
    let ledgerCardId = '';
    if (payload.showInMain !== false) {
      ledgerCardId = (await postMainLedgerCard(session, { ...parsed.card, id: payload.id || `deep-group-${cardId}` })) ?? '';
    }
    const record = {
      id: cardId,
      kind: 'ui_card',
      from,
      to: 'user',
      priority: 'normal',
      tone: parsed.card.tone ?? 'info',
      title: parsed.card.title,
      subtitle: parsed.card.subtitle ?? '',
      blocks: parsed.card.blocks,
      note: parsed.card.note ?? '',
      status: 'open',
      ledgerCardId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await store.append(session, groupRecords.addCard(record));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return { id: cardId, ledgerCardId, status: 'posted' };
  }

  async function deliverCardToTarget(session, card, target, { autoWake }) {
    if (target === 'dsh') {
      if (autoWake) {
        await notifyDsh(session, formatIncomingCardPrompt(card), `${memberLabel(card.from)} → DSH · ${card.title}`);
        await store.append(session, groupRecords.updateCard(card.id, { deliveredTo: ['dsh'] }));
      }
      return;
    }
    if (!CLI_MEMBER_IDS.includes(target)) return;
    const state = readState(session);
    const member = state.members?.[target];
    if (!member?.awake) return;
    if (autoWake && member.status === 'idle') {
      await store.append(session, groupRecords.updateCard(card.id, { deliveredTo: [target] }));
      // Auto-wake asynchronously so the sender's MCP tool call returns immediately.
      void sendToCli(session, target, formatIncomingCardPrompt(card), { role: 'system', from: card.from }).catch(error => {
        ctx.logger?.warn?.('Deep Group: auto-wake delivery to %s failed (%s)', target, error?.message ?? error);
      });
    }
  }

  async function sendGroupCard(session, from, payload) {
    const kind = ['reminder', 'bug_report', 'handoff', 'question'].includes(payload.kind) ? payload.kind : 'reminder';
    const to = ALL_MEMBER_IDS.includes(payload.to) || payload.to === 'all' ? payload.to : 'all';
    if (to === from) throw new Error('Cannot send an inter-agent card to yourself.');
    const priority = payload.priority === 'high' || kind === 'bug_report' ? 'high' : 'normal';
    const items = Array.isArray(payload.items)
      ? payload.items.map(item => isRecord(item) ? item : { section: kind === 'bug_report' ? 'BUG' : 'NOTE', text: String(item) })
      : [];
    const cardId = `gc-${randomUUID().slice(0, 8)}`;
    const card = {
      id: cardId,
      kind,
      from,
      to,
      priority,
      tone: kind === 'bug_report' ? 'danger' : kind === 'question' ? 'warn' : 'info',
      title: String(payload.title ?? '').trim() || kind,
      subtitle: `${memberLabel(from)} → ${memberLabel(to)}`,
      summary: String(payload.summary ?? '').trim(),
      severity: String(payload.severity ?? '').trim(),
      repro: String(payload.repro ?? '').trim(),
      items,
      status: 'open',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    // High-priority cards (like bug reports) also mirror into the main Deep PTC chat so the user sees them immediately.
    if (priority === 'high' || to === 'dsh' || to === 'all') {
      card.ledgerCardId = (await postMainLedgerCard(session, buildInterAgentUiCard(card))) ?? '';
    }
    await store.append(session, groupRecords.addCard(card));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });

    const targets = to === 'all' ? ALL_MEMBER_IDS.filter(id => id !== from) : [to];
    for (const target of targets) {
      await deliverCardToTarget(session, card, target, { autoWake: priority === 'high' });
    }
    return {
      id: cardId,
      kind,
      from,
      to,
      priority,
      autoWoke: priority === 'high',
      status: 'sent',
    };
  }

  async function delegateTask(session, from, payload) {
    const to = payload.to;
    if (!ALL_MEMBER_IDS.includes(to)) throw new Error(`Invalid delegation target: ${to}`);
    if (to === from) throw new Error('Cannot delegate a task to yourself.');
    const title = String(payload.title ?? '').trim();
    if (!title) throw new Error('Delegation requires a title.');
    const items = [
      ...(Array.isArray(payload.goals) ? payload.goals : []).map(text => ({ section: 'G', text: String(text) })),
      ...(Array.isArray(payload.constraints) ? payload.constraints : []).map(text => ({ section: 'C', text: String(text) })),
      ...(Array.isArray(payload.acceptance) ? payload.acceptance : []).map(text => ({ section: 'A', text: String(text) })),
    ].filter(item => item.text.trim() !== '');
    if (!items.length) throw new Error('Delegation requires at least one goal.');

    const state = readState(session);
    const preAuthorized = Boolean(state.authorizations?.[pairKey(from, to)]);
    const cardId = `gc-${randomUUID().slice(0, 8)}`;
    const card = {
      id: cardId,
      kind: 'task_delegation',
      from,
      to,
      priority: 'high',
      tone: preAuthorized ? 'success' : 'warn',
      title,
      subtitle: `${memberLabel(from)} → ${memberLabel(to)}`,
      summary: String(payload.summary ?? '').trim(),
      items,
      status: preAuthorized ? 'approved' : 'pending_auth',
      authRule: preAuthorized ? 'session' : '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    card.ledgerCardId = (await postMainLedgerCard(session, buildDelegationUiCard(card))) ?? '';
    await store.append(session, groupRecords.addCard(card));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });

    if (preAuthorized) {
      if (CLI_MEMBER_IDS.includes(to) && !state.members?.[to]?.awake) {
        try { await wake(session, to); } catch { /* target not installed; stays recorded on card */ }
      }
      await deliverCardToTarget(session, card, to, { autoWake: true });
      return { id: cardId, status: 'dispatched', authorizedBy: 'session', to };
    }
    return {
      id: cardId,
      status: 'pending_user_authorization',
      to,
      message: `Task delegation card ${cardId} is waiting for user approval (${memberLabel(from)} → ${memberLabel(to)}).`,
    };
  }

  async function decideDelegation(session, cardId, decision) {
    const state = readState(session);
    const card = state.cards.find(item => item.id === cardId && item.kind === 'task_delegation');
    if (!card) throw new Error(`Unknown delegation card: ${cardId}`);
    if (card.status !== 'pending_auth') throw new Error(`Delegation card ${cardId} is already ${card.status}.`);

    if (decision === 'reject') {
      await store.append(session, groupRecords.updateCard(cardId, { status: 'rejected' }));
      const updated = { ...card, status: 'rejected' };
      await postMainLedgerCard(session, buildDelegationUiCard(updated));
      if (card.from === 'dsh') {
        await notifyDsh(session, `User rejected your task delegation [${card.id}] "${card.title}" to ${memberLabel(card.to)}.`, `委派已拒绝 · ${card.title}`);
      }
      emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
      return snapshotOf(session.id);
    }

    const authRule = decision === 'session' ? 'session' : 'once';
    if (authRule === 'session') {
      await store.append(session, groupRecords.setAuth(card.from, card.to, true));
    }
    await store.append(session, groupRecords.updateCard(cardId, { status: 'approved', authRule }));
    const updated = { ...card, status: 'approved', authRule };
    await postMainLedgerCard(session, buildDelegationUiCard(updated));

    // Wake target CLI if sleeping and dispatch the task card immediately.
    const latest = readState(session);
    if (CLI_MEMBER_IDS.includes(card.to) && !latest.members?.[card.to]?.awake) {
      await wake(session, card.to);
    }
    await deliverCardToTarget(session, updated, card.to, { autoWake: true });
    if (card.from === 'dsh') {
      await notifyDsh(session, `User approved your task delegation [${card.id}] "${card.title}" to ${memberLabel(card.to)} (${authRule === 'session' ? 'session auto-allow enabled' : 'approved once'}). The task has been dispatched.`, `委派已批准 · ${card.title}`);
    }
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return snapshotOf(session.id);
  }

  async function replyCard(session, from, { cardId, text, status }) {
    const state = readState(session);
    const card = state.cards.find(item => item.id === cardId);
    if (!card) throw new Error(`Unknown card: ${cardId}`);
    const nextStatus = ['acknowledged', 'completed', 'open'].includes(status) ? status : 'acknowledged';
    const replyText = String(text ?? '').trim();
    if (!replyText) throw new Error('Reply text is required.');
    await store.append(session, groupRecords.updateCard(cardId, {
      status: nextStatus,
      reply: { from, text: replyText, status: nextStatus, at: Date.now() },
    }));
    if (card.from === 'dsh' && from !== 'dsh' && (nextStatus === 'completed' || card.kind === 'bug_report' || card.kind === 'task_delegation')) {
      await notifyDsh(session, `[Deep Group Reply to ${card.id}] ${memberLabel(from)} (${nextStatus}): ${replyText}`, `${memberLabel(from)} 回复了卡片 ${card.id}`);
    }
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return { id: cardId, status: nextStatus, replied: true };
  }

  async function setAuthorization(session, from, to, allow) {
    await store.append(session, groupRecords.setAuth(from, to, allow !== false));
    emit(session.id, { type: 'state', snapshot: snapshotOf(session.id) });
    return snapshotOf(session.id);
  }

  function subscribe(sessionId, listener) {
    let set = listeners.get(sessionId);
    if (!set) listeners.set(sessionId, set = new Set());
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size && listeners.get(sessionId) === set) listeners.delete(sessionId);
    };
  }

  async function dispose() {
    for (const map of runners.values()) {
      for (const runner of map.values()) {
        try { runner.stop(); } catch { /* ignore */ }
      }
    }
    runners.clear();
    streams.clear();
    listeners.clear();
    if (bridgeInstance) {
      const current = bridgeInstance;
      bridgeInstance = undefined;
      bridgePromise = undefined;
      await current.close();
    }
  }

  return {
    listClis,
    invalidateClis,
    snapshotOf,
    wake,
    sleep,
    sendToCli,
    interrupt,
    clearThread,
    postUiCard,
    sendGroupCard,
    delegateTask,
    decideDelegation,
    replyCard,
    setAuthorization,
    subscribe,
    ensureBridge,
    dispose,
  };
}
