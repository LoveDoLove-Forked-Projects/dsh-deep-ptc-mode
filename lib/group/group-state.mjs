// Pure state, event folding, and model-facing formatting for Deep Group.
//
// Deep Group is a session-scoped peer collaboration layer: the user wakes local CLIs (Codex,
// Claude Code, Antigravity) from the conversation header, chats with each in its own tab beside
// 对话 / 轨迹 / 统计, and lets DSH + external CLIs share Deep PTC state, post Deep PTC cards,
// communicate via structured cards (reminder, bug_report, handoff, question), and delegate tasks
// under explicit user authorization.

export const GROUP_KEY = 'deepPtcGroup';
export const GROUP_EVENT = 'plugin:dsh-deep-ptc-mode/group';
export const GROUP_COMMAND = 'deep-ptc-group';
export const GROUP_TOOL = 'deep_group';

export const CLI_MEMBER_IDS = Object.freeze(['codex', 'claude', 'antigravity']);
export const ALL_MEMBER_IDS = Object.freeze(['dsh', ...CLI_MEMBER_IDS]);
export const CARD_KINDS = Object.freeze(['reminder', 'bug_report', 'handoff', 'question', 'task_delegation', 'ui_card']);
export const CARD_PRIORITIES = Object.freeze(['normal', 'high']);

const MAX_THREAD_MESSAGES = 200;
const MAX_CARDS = 120;
const MAX_TEXT = 24_000;
const MAX_TITLE = 200;
const MAX_ITEMS = 40;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = MAX_TEXT) => typeof value === 'string' ? value.trim().slice(0, max) : '';

/** Canonical pair key for session-scoped auto-delegation rules. */
export const pairKey = (from, to) => `${String(from)}->${String(to)}`;

/** Human-readable display label for any group participant. */
export function memberLabel(id) {
  if (id === 'dsh') return 'Deep PTC (DSH)';
  if (id === 'codex') return 'Codex';
  if (id === 'claude') return 'Claude Code';
  if (id === 'antigravity') return 'Antigravity';
  if (id === 'user') return 'User';
  if (id === 'all') return 'All members';
  return String(id ?? '');
}

/** Blank projection state for one Deep PTC conversation. */
export function blankGroup() {
  return {
    v: 1,
    seq: 0,
    members: {},
    threads: {},
    cards: [],
    authorizations: {},
    cursors: {},
  };
}

function defaultMember(id) {
  return {
    id,
    label: memberLabel(id),
    awake: false,
    status: 'sleeping', // sleeping | idle | running | error
    wokeAt: 0,
    nativeSessionId: '',
    cliPath: '',
    lastError: '',
    unread: 0,
  };
}

function sanitizeCard(raw, seq) {
  if (!isRecord(raw)) return undefined;
  const kind = CARD_KINDS.includes(raw.kind) ? raw.kind : 'reminder';
  const from = ALL_MEMBER_IDS.includes(raw.from) || raw.from === 'user' ? raw.from : 'dsh';
  const to = ALL_MEMBER_IDS.includes(raw.to) || raw.to === 'all' || raw.to === 'user' ? raw.to : 'all';
  const id = clip(raw.id, 64) || `gc-${seq}`;
  const priority = raw.priority === 'high' || kind === 'bug_report' || kind === 'task_delegation' ? 'high' : 'normal';
  const tone = ['info', 'success', 'warn', 'danger'].includes(raw.tone)
    ? raw.tone
    : kind === 'bug_report' ? 'danger' : kind === 'task_delegation' ? 'warn' : 'info';
  const items = Array.isArray(raw.items)
    ? raw.items.slice(0, MAX_ITEMS).map(item => isRecord(item)
      ? { section: clip(item.section, 24) || 'G', text: clip(item.text, 600) }
      : { section: 'G', text: clip(String(item ?? ''), 600) }).filter(item => item.text !== '')
    : [];
  const blocks = Array.isArray(raw.blocks) ? raw.blocks.slice(0, 8) : undefined;
  const actions = Array.isArray(raw.actions) ? raw.actions.slice(0, 4) : undefined;
  return {
    id,
    seq,
    kind,
    from,
    to,
    priority,
    tone,
    title: clip(raw.title, MAX_TITLE) || kind,
    subtitle: clip(raw.subtitle, 240),
    summary: clip(raw.summary, 4000),
    severity: clip(raw.severity, 32),
    repro: clip(raw.repro, 2000),
    items,
    note: clip(raw.note, 600),
    ...(blocks ? { blocks } : {}),
    ...(actions ? { actions } : {}),
    status: clip(raw.status, 32) || (kind === 'task_delegation' ? 'pending_auth' : 'open'),
    authRule: clip(raw.authRule, 24),
    ledgerCardId: clip(raw.ledgerCardId, 80),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    deliveredTo: Array.isArray(raw.deliveredTo) ? raw.deliveredTo.filter(Boolean) : [],
    replies: Array.isArray(raw.replies) ? raw.replies.slice(-20) : [],
  };
}

function sanitizeMessage(raw, seq) {
  if (!isRecord(raw)) return undefined;
  const role = ['user', 'assistant', 'system', 'card'].includes(raw.role) ? raw.role : 'assistant';
  return {
    id: clip(raw.id, 64) || `gm-${seq}`,
    seq,
    role,
    from: clip(raw.from, 32),
    to: clip(raw.to, 32),
    text: clip(raw.text, MAX_TEXT),
    cardId: clip(raw.cardId, 64),
    at: Number.isFinite(raw.at) ? raw.at : Date.now(),
    ...(Array.isArray(raw.tools) && raw.tools.length ? { tools: raw.tools.slice(-16) } : {}),
  };
}

/** Fold one plugin record into the session's Deep Group projection state. */
export function foldGroup(previous, event) {
  const state = isRecord(previous) && previous.v === 1 ? previous : blankGroup();
  if (event?.type !== GROUP_EVENT || !isRecord(event.data) || event.data.v !== 1) return state;
  const op = event.data.op;
  const seq = Number.isSafeInteger(event.seq) ? event.seq : state.seq + 1;

  if (op === 'wake') {
    const id = event.data.member;
    if (!CLI_MEMBER_IDS.includes(id)) return state;
    const prev = state.members[id] ?? defaultMember(id);
    const next = {
      ...prev,
      awake: true,
      status: prev.status === 'running' ? 'running' : 'idle',
      wokeAt: prev.wokeAt || (Number.isFinite(event.data.at) ? event.data.at : Date.now()),
      cliPath: clip(event.data.cliPath, 400) || prev.cliPath,
      lastError: '',
    };
    return { ...state, seq, members: { ...state.members, [id]: next } };
  }

  if (op === 'sleep') {
    const id = event.data.member;
    if (!CLI_MEMBER_IDS.includes(id) || !state.members[id]) return state;
    const next = { ...state.members[id], awake: false, status: 'sleeping', lastError: '' };
    return { ...state, seq, members: { ...state.members, [id]: next } };
  }

  if (op === 'member_state') {
    const id = event.data.member;
    if (!CLI_MEMBER_IDS.includes(id)) return state;
    const prev = state.members[id] ?? defaultMember(id);
    const status = ['sleeping', 'idle', 'running', 'error'].includes(event.data.status) ? event.data.status : prev.status;
    const next = {
      ...prev,
      status,
      ...(typeof event.data.nativeSessionId === 'string' && event.data.nativeSessionId !== '' ? { nativeSessionId: event.data.nativeSessionId.slice(0, 160) } : {}),
      ...(typeof event.data.lastError === 'string' ? { lastError: event.data.lastError.slice(0, 600) } : {}),
      ...(Number.isSafeInteger(event.data.unread) ? { unread: Math.max(0, event.data.unread) } : {}),
    };
    return { ...state, seq, members: { ...state.members, [id]: next } };
  }

  if (op === 'message') {
    const member = event.data.member;
    if (!CLI_MEMBER_IDS.includes(member)) return state;
    const message = sanitizeMessage(event.data.message, seq);
    if (!message || (!message.text && !message.cardId)) return state;
    const current = Array.isArray(state.threads[member]) ? state.threads[member] : [];
    const existing = current.findIndex(item => item.id === message.id);
    const nextThread = existing >= 0
      ? current.map((item, index) => index === existing ? { ...item, ...message } : item)
      : [...current, message].slice(-MAX_THREAD_MESSAGES);
    return { ...state, seq, threads: { ...state.threads, [member]: nextThread } };
  }

  if (op === 'clear_thread') {
    const member = event.data.member;
    if (!CLI_MEMBER_IDS.includes(member)) return state;
    const prev = state.members[member] ?? defaultMember(member);
    return {
      ...state,
      seq,
      threads: { ...state.threads, [member]: [] },
      members: { ...state.members, [member]: { ...prev, nativeSessionId: '', lastError: '' } },
    };
  }

  if (op === 'card_add') {
    const card = sanitizeCard(event.data.card, seq);
    if (!card) return state;
    const cards = [...state.cards.filter(item => item.id !== card.id), card].slice(-MAX_CARDS);
    // Also attach a card reference into involved CLI threads so both sides see it inline.
    const threads = { ...state.threads };
    for (const member of CLI_MEMBER_IDS) {
      const involved = card.from === member || card.to === member || (card.to === 'all' && state.members[member]?.awake);
      if (!involved) continue;
      const list = Array.isArray(threads[member]) ? threads[member] : [];
      if (list.some(row => row.role === 'card' && row.cardId === card.id)) continue;
      threads[member] = [...list, {
        id: `gm-card-${card.id}`,
        seq,
        role: 'card',
        from: card.from,
        to: card.to,
        text: card.title,
        cardId: card.id,
        at: card.createdAt,
      }].slice(-MAX_THREAD_MESSAGES);
    }
    return { ...state, seq, cards, threads };
  }

  if (op === 'card_update') {
    const id = clip(event.data.id, 64);
    if (!id) return state;
    const idx = state.cards.findIndex(item => item.id === id);
    if (idx < 0) return state;
    const prev = state.cards[idx];
    const patch = isRecord(event.data.patch) ? event.data.patch : {};
    const deliveredTo = Array.isArray(patch.deliveredTo)
      ? [...new Set([...prev.deliveredTo, ...patch.deliveredTo.filter(Boolean)])]
      : prev.deliveredTo;
    const replies = patch.reply && isRecord(patch.reply)
      ? [...prev.replies, {
        from: clip(patch.reply.from, 32) || 'dsh',
        text: clip(patch.reply.text, 2000),
        status: clip(patch.reply.status, 32),
        at: Number.isFinite(patch.reply.at) ? patch.reply.at : Date.now(),
      }].slice(-20)
      : prev.replies;
    const nextCard = {
      ...prev,
      ...(typeof patch.status === 'string' && patch.status ? { status: clip(patch.status, 32) } : {}),
      ...(typeof patch.authRule === 'string' ? { authRule: clip(patch.authRule, 24) } : {}),
      ...(typeof patch.ledgerCardId === 'string' && patch.ledgerCardId ? { ledgerCardId: clip(patch.ledgerCardId, 80) } : {}),
      deliveredTo,
      replies,
      updatedAt: Number.isFinite(event.data.at) ? event.data.at : Date.now(),
    };
    const cards = state.cards.map((item, i) => i === idx ? nextCard : item);
    return { ...state, seq, cards };
  }

  if (op === 'auth_set') {
    const from = event.data.from;
    const to = event.data.to;
    if (!ALL_MEMBER_IDS.includes(from) || !ALL_MEMBER_IDS.includes(to) || from === to) return state;
    const key = pairKey(from, to);
    const authorizations = { ...state.authorizations };
    if (event.data.allow === false) {
      delete authorizations[key];
    } else {
      authorizations[key] = { from, to, scope: 'session', grantedAt: Number.isFinite(event.data.at) ? event.data.at : Date.now() };
    }
    return { ...state, seq, authorizations };
  }

  if (op === 'cursor') {
    const member = event.data.member;
    if (!ALL_MEMBER_IDS.includes(member) || !isRecord(event.data.cursor)) return state;
    return {
      ...state,
      seq,
      cursors: { ...state.cursors, [member]: { ...(state.cursors[member] ?? {}), ...event.data.cursor } },
    };
  }

  return state;
}

export function parseGroup(value) {
  if (!isRecord(value) || value.v !== 1 || !isRecord(value.members) || !Array.isArray(value.cards)) {
    throw new Error('Invalid Deep Group state');
  }
  return value;
}

/** Compact view pushed through the session projection to the web client. */
export function groupView(state) {
  const current = isRecord(state) && state.v === 1 ? state : blankGroup();
  const awake = CLI_MEMBER_IDS.filter(id => current.members[id]?.awake === true);
  const pendingAuth = current.cards.filter(card => card.kind === 'task_delegation' && card.status === 'pending_auth').length;
  return {
    v: 1,
    seq: current.seq,
    awake,
    pendingAuth,
    members: current.members,
    threads: current.threads,
    cards: current.cards,
    authorizations: current.authorizations,
  };
}

/** Whether any CLI is awake or any group card exists in this conversation. */
export function hasGroupActivity(state) {
  if (!isRecord(state)) return false;
  if (CLI_MEMBER_IDS.some(id => state.members?.[id]?.awake === true)) return true;
  return Array.isArray(state.cards) && state.cards.length > 0;
}

/** Cards addressed to `memberId` (or `'all'`) that are still active / unread by `memberId`. */
export function inboxCardsFor(state, memberId) {
  if (!isRecord(state) || !Array.isArray(state.cards)) return [];
  return state.cards.filter(card => {
    if (card.from === memberId) return false;
    if (card.to !== memberId && card.to !== 'all') return false;
    if (card.status === 'rejected' || card.status === 'completed' || card.status === 'acknowledged') return false;
    if (card.kind === 'task_delegation' && card.status === 'pending_auth') return false;
    return true;
  });
}

/** Format the Deep Group state part for DSH's own Deep PTC model (append-only context part). */
export function groupContextText(state) {
  if (!hasGroupActivity(state)) return '';
  const awake = CLI_MEMBER_IDS.filter(id => state.members?.[id]?.awake === true);
  const lines = ['# Deep Group (peer multi-CLI collaboration)'];
  lines.push(`Active peer CLIs: ${awake.length ? awake.map(id => `${id} (${state.members[id].status})`).join(', ') : 'none awake'}`);
  const rules = Object.values(state.authorizations ?? {});
  if (rules.length) {
    lines.push(`Session auto-delegation authorized: ${rules.map(r => `${r.from} → ${r.to}`).join(', ')}`);
  }
  const inbox = inboxCardsFor(state, 'dsh');
  if (inbox.length) {
    lines.push('Incoming cards for dsh (acknowledge or reply with deep_group action=reply_card):');
    for (const card of inbox.slice(-8)) {
      const head = `- [${card.id}] ${card.kind}${card.priority === 'high' ? ' (HIGH)' : ''} from ${card.from} → ${card.to}: ${card.title} [${card.status}]`;
      lines.push(head);
      if (card.summary) lines.push(`  summary: ${card.summary.slice(0, 400)}`);
      for (const item of (card.items ?? []).slice(0, 8)) lines.push(`  - [${item.section}] ${item.text}`);
      if (card.repro) lines.push(`  repro: ${card.repro.slice(0, 300)}`);
    }
  }
  const pending = (state.cards ?? []).filter(card => card.kind === 'task_delegation' && card.status === 'pending_auth');
  if (pending.length) {
    lines.push('Task delegations waiting for user authorization:');
    for (const card of pending.slice(-4)) {
      lines.push(`- [${card.id}] ${card.from} → ${card.to}: ${card.title}`);
    }
  }
  const recent = (state.cards ?? []).slice(-6).filter(card => !inbox.includes(card));
  if (recent.length) {
    lines.push('Recent group cards:');
    for (const card of recent) {
      const replyNote = card.replies?.length ? ` · last reply by ${card.replies.at(-1).from}: ${card.replies.at(-1).text.slice(0, 160)}` : '';
      lines.push(`- [${card.id}] ${card.kind} ${card.from} → ${card.to}: ${card.title} [${card.status}]${replyNote}`);
    }
  }
  return lines.join('\n');
}

/** Record builders for appendPluginRecord(session, GROUP_EVENT, ...). */
export const groupRecords = {
  wake: (member, cliPath = '') => ({ v: 1, op: 'wake', member, cliPath, at: Date.now() }),
  sleep: member => ({ v: 1, op: 'sleep', member, at: Date.now() }),
  memberState: (member, patch) => ({ v: 1, op: 'member_state', member, ...patch, at: Date.now() }),
  message: (member, message) => ({ v: 1, op: 'message', member, message, at: Date.now() }),
  clearThread: member => ({ v: 1, op: 'clear_thread', member, at: Date.now() }),
  addCard: card => ({ v: 1, op: 'card_add', card, at: Date.now() }),
  updateCard: (id, patch) => ({ v: 1, op: 'card_update', id, patch, at: Date.now() }),
  setAuth: (from, to, allow) => ({ v: 1, op: 'auth_set', from, to, allow, at: Date.now() }),
  cursor: (member, cursor) => ({ v: 1, op: 'cursor', member, cursor, at: Date.now() }),
};
