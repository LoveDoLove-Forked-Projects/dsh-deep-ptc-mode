// Pure views of the Deep PTC projections for the terminal: no host service, no React.
//
// The TUI adapter reads the same session projections the web client reads (brief, project, cards,
// sleep, skills, virtual DSH) and turns them into one small, stable snapshot per session so the
// panels and dialogs never touch projection internals.

export const KEYS = Object.freeze({
  brief: 'deepPtcBrief',
  project: 'deepPtcProject',
  cards: 'deepPtcCards',
  sleep: 'deepPtcSleep',
  skills: 'deepPtcSkills',
  virtual: 'deepPtcVirtual',
});

export const SECTIONS = ['goal', 'constraint', 'acceptance', 'context', 'question'];
export const SECTION_LABEL = Object.freeze({
  goal: '目标', constraint: '约束', acceptance: '验收', context: '背景', question: '待确认',
});

const text = (value, max = 600) => typeof value === 'string' ? value : '';
const clip = (value, max) => {
  const flat = text(value).replace(/\s+/gu, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};

/** An item the user has not confirmed yet (the web card's pending item). */
export const isPending = item => item?.status === 'open' && item?.basis !== 'confirmed';

/** Goals and acceptance: the same progress the web header shows. */
export function acceptanceOf(items = []) {
  const rows = items.filter(item => item?.section === 'acceptance' && item.status !== 'dropped');
  return { done: rows.filter(item => item.status === 'done').length, total: rows.length,
    open: rows.filter(item => item.status === 'open').map(item => item.id) };
}

/** The brief projection as the terminal sees it. */
export function briefView(state, sessionId = '') {
  if (state === null || typeof state !== 'object') return { available: false, sessionId, title: '', items: [], groups: [], acceptance: { done: 0, total: 0, open: [] }, pending: undefined, proposal: undefined, rev: 0 };
  const items = Array.isArray(state.items) ? state.items : [];
  const live = items.filter(item => item?.status !== 'dropped');
  const groups = SECTIONS.map(section => ({ section, label: SECTION_LABEL[section],
    items: live.filter(item => item.section === section) })).filter(group => group.items.length > 0);
  const firstGoal = live.find(item => item.section === 'goal');
  const pending = state.revising ? undefined : live.find(isPending);
  const acceptance = acceptanceOf(live);
  const checks = live.filter(item => item.section === 'goal' || item.section === 'acceptance');
  return {
    available: true, sessionId, rev: Number.isSafeInteger(state.rev) ? state.rev : 0,
    title: firstGoal ? clip(firstGoal.text, 60) : '',
    revising: state.revising, items: live, groups, acceptance,
    pending: pending ? { id: pending.id, section: pending.section, text: pending.text, quote: clip(pending.quote, 80),
      options: Array.isArray(pending.review?.options) ? pending.review.options : [], question: text(pending.review?.question) } : undefined,
    proposal: state.proposal && typeof state.proposal === 'object' ? {
      id: state.proposal.id, kind: state.proposal.kind, target: state.proposal.target,
      title: clip(state.proposal.title, 80), question: clip(state.proposal.question, 200),
      rows: Array.isArray(state.proposal.rows) ? state.proposal.rows.map(row => ({
        id: row.id, section: row.section, action: row.action, text: clip(row.text, 160),
        next: clip(row.next, 160), because: clip(row.because, 120), target: row.id === state.proposal.target,
      })) : [],
    } : undefined,
    finished: checks.length > 0 && checks.every(item => item.status === 'done'),
  };
}

/** The project-card projection: cards, their item counts and the pending proposals. */
export function projectView(state, sessionId = '') {
  if (state === null || typeof state !== 'object') return { available: false, path: '', exists: false, cards: [], proposals: [], pending: undefined };
  const cards = (Array.isArray(state.cards) ? state.cards : []).map(card => ({
    id: card.id, kind: card.kind, title: clip(card.title, 60),
    count: Array.isArray(card.items) ? card.items.length : 0,
  }));
  const proposals = (Array.isArray(state.proposals) ? state.proposals : []).map(proposal => ({
    id: proposal.id, card: proposal.card, title: clip(proposal.title, 80), stale: proposal.stale === true,
    question: clip(proposal.review?.question, 200),
    options: Array.isArray(proposal.review?.options) ? proposal.review.options.map(option => ({
      value: option.value, label: clip(option.label, 60), hint: clip(option.hint, 80),
    })) : [],
    session: proposal.session, chat: proposal.chat,
  }));
  const mine = sessionId === '' ? proposals : proposals.filter(p => p.session === undefined || p.session === '' || p.session === sessionId || p.chat === sessionId);
  return { available: true, path: text(state.path), exists: state.exists === true, cards,
    proposals: mine, pending: mine.find(p => p.stale !== true) ?? mine[0] };
}

/** The conversation cards: the latest version of each card, and the newest interactive one. */
export function cardsView(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.versions)) return { available: false, latest: undefined, all: [] };
  const latest = new Map();
  for (const version of state.versions) {
    if (version === null || typeof version !== 'object') continue;
    const id = String(version.id ?? '');
    if (id === '') continue;
    const prior = latest.get(id);
    if (prior === undefined || (version.rev ?? 0) >= (prior.rev ?? 0)) latest.set(id, version);
  }
  const all = [...latest.values()].map(version => ({
    id: version.id, rev: version.rev, kind: version.kind, title: clip(version.title, 60), phase: version.phase,
    interactive: version.phase === 'open' && (Array.isArray(version.questions) && version.questions.length > 0 || Array.isArray(version.actions) && version.actions.length > 0),
  }));
  const open = [...latest.values()].filter(version => version.phase === 'open' &&
    (Array.isArray(version.questions) && version.questions.length > 0 || Array.isArray(version.actions) && version.actions.length > 0));
  open.sort((a, b) => (b.posted ?? b.rev ?? 0) - (a.posted ?? a.rev ?? 0));
  const version = open[0];
  const view = version === undefined ? undefined : {
    id: version.id, rev: version.rev, kind: version.kind, title: clip(version.title, 80), phase: version.phase,
    questions: Array.isArray(version.questions) ? version.questions : [],
    blocks: Array.isArray(version.blocks) ? version.blocks : [],
    actions: Array.isArray(version.actions) ? version.actions : [],
    choices: (Array.isArray(version.blocks) ? version.blocks : []).filter(block => block?.type === 'choice').map(block => ({
      name: block.name, label: clip(block.label, 60), multiple: block.multiple === true,
      options: (block.options ?? []).map(option => ({ value: option.value, label: clip(option.label, 40) })),
    })),
    fields: (Array.isArray(version.blocks) ? version.blocks : []).filter(block => block?.type === 'field').map(block => ({
      name: block.name, label: clip(block.label, 60), kind: block.kind, value: block.value,
    })),
  };
  return { available: true, latest: view, all };
}

export function sleepView(state) {
  if (state === null || typeof state !== 'object') return { available: false, on: false, phase: '', objective: '', answered: 0 };
  return { available: true, on: state.on === true, phase: text(state.phase), objective: clip(state.objective, 200),
    answered: Number.isSafeInteger(state.answered) ? state.answered : 0,
    rounds: Number.isSafeInteger(state.rounds) ? state.rounds : 0 };
}

export function skillsView(state) {
  if (state === null || typeof state !== 'object') return { available: false, active: false, phase: '', skills: [] };
  const skills = (Array.isArray(state.skills) ? state.skills : []).map(skill => ({
    name: text(skill.name), decision: text(skill.decision),
  })).filter(skill => skill.name !== '');
  return { available: true, active: state.active !== false, phase: text(state.phase), skills };
}

export function virtualView(state) {
  if (state === null || typeof state !== 'object') return { available: false, state: '', detail: '' };
  return { available: true, state: text(state.state ?? state.status), detail: clip(state.detail ?? state.message, 120),
    usesLeft: Number.isSafeInteger(state.uses_left) ? state.uses_left : undefined };
}

/** One snapshot for every panel and dialog. */
export function composeView(values = {}, sessionId = '') {
  const brief = briefView(values[KEYS.brief], sessionId);
  const project = projectView(values[KEYS.project], sessionId);
  const cards = cardsView(values[KEYS.cards]);
  const sleep = sleepView(values[KEYS.sleep]);
  const skills = skillsView(values[KEYS.skills]);
  const virtual = virtualView(values[KEYS.virtual]);
  return { sessionId, brief, project, cards, sleep, skills, virtual,
    balance: { available: false, note: '余额查询在 2.7.4 起已下线' },
    waiting: (brief.pending ? 1 : 0) + (brief.proposal ? 1 : 0) + (project.pending ? 1 : 0) + (cards.latest ? 1 : 0) };
}
