// Task brief: the conversation's goals, constraints and acceptance criteria, filed by the model
// from the user's messages and checked by the user.
//
// Users write the way people talk: requests, limits and background mixed in one message and spread
// over several. The model files them into one brief with stable ids. Each item that restates the
// user carries a verbatim quote, checked against the message, so a misreading shows next to the
// words it came from. Implicit needs the model infers are marked as such.
//
// Coverage keeps the brief honest: every clause of a filed message is either quoted by an item or
// marked as carrying no task content, and whatever is left is shown as unfiled text. Once the
// user confirms, a message can be condensed: its node in the model's history is replaced by a stub
// naming the items and repeating the unfiled text verbatim. The original stays in the session log
// and in the chat, and the model can read it back at any time.
//
// This module is pure. lib/brief-context.mjs wires it to the host.

import { readReview } from '../cards/review-versions.mjs';
import { acceptanceProgress } from './brief-progress.mjs';
import { messageContent } from './brief-text.mjs';

export const SECTIONS = ['goal', 'constraint', 'acceptance', 'context', 'question'];
export const PREFIX = { goal: 'G', constraint: 'C', acceptance: 'A', context: 'K', question: 'O' };
const SECTION_OF = Object.fromEntries(Object.entries(PREFIX).map(([section, prefix]) => [prefix, section]));
export const SECTION_TITLES = {
  goal: 'Goals', constraint: 'Constraints', acceptance: 'Acceptance — verify each item as soon as its work is done and mark it done then, not only at the end',
  context: 'Context', question: 'Open questions — settle with the user (ask_user)',
};
export const STATUSES = ['open', 'done', 'dropped'];
export const MAX_ITEMS = 200;
export const MAX_TEXT = 600;
export const MAX_QUOTE = 400;
export const MAX_MESSAGES = 16;
export const MAX_MESSAGE = 6000;
const MAX_SKIPS = 24;
const MAX_PROMPT = 24_000;
const MIN_QUOTE = 2;
const ITEM_ID = /^[GCAKO][1-9]\d{0,2}$/u;
export const REF = /^m\d{1,9}$/u;

const flat = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
export const clip = (value, max) => flat(value).slice(0, max);
export const quoted = value => `«${flat(value)}»`;

/** Messages of the current task: those after the last archived task. Condensed ones stay listed elsewhere. */
export const activeMessages = brief => Number.isSafeInteger(brief.since) ? brief.messages.filter(message => !(message.seq <= brief.since)) : brief.messages;
/** An item that still waits for the user's review. */
export const isPending = item => item.status === 'open' && item.basis !== 'confirmed';
/** Every goal and acceptance item is finished (and there is at least one). */
export function allDone(brief) {
  const rows = brief.items.filter(item => (item.section === 'goal' || item.section === 'acceptance') && item.status !== 'dropped');
  return rows.length > 0 && rows.every(item => item.status === 'done');
}

/** A short name for the task: its first goal, else its first item. */
export function taskTitle(brief) {
  const live = brief.items.filter(item => item.status !== 'dropped');
  const first = live.find(item => item.section === 'goal') ?? live[0];
  return first ? clip(first.text, 60) : '';
}

export function blankBrief() {
  return { v: 1, rev: 0, turn: 0, updatedTurn: -1, next: { G: 1, C: 1, A: 1, K: 1, O: 1 }, items: [], messages: [], versions: [] };
}

// ---- Messages and coverage --------------------------------------------------------------------

/** The text the brief keeps: the first MAX_MESSAGE characters of a message. */
export const messageText = message => messageContent(message).slice(0, MAX_MESSAGE);

/** The message as the brief sees it: whitespace collapsed, so quotes match across line breaks. */
const normal = text => flat(text);

// Clauses: split at sentence ends, line breaks and the commas people chain requests with.
// The dot ends a sentence only before whitespace or the end; testing one character at a time
// would see the end of that character and split every file name, decimal and version number.
// Colons are not delimiters: they belong to drive letters, URLs and times.
const CLAUSE_END = /[。！？!?；;\n，,、]|\.(?=\s|$)/gu;
// Characters that carry meaning; punctuation and spaces do not count toward coverage.
const MEANINGFUL = /[\p{L}\p{N}]/u;

/** Clause ranges of a normalized text: `{ start, end, size }`, size counting meaningful characters. */
export function clauses(text) {
  const out = [];
  let start = 0;
  const push = end => {
    const slice = text.slice(start, end);
    const size = [...slice].filter(char => MEANINGFUL.test(char)).length;
    if (size > 0) out.push({ start, end, size });
  };
  for (const match of text.matchAll(CLAUSE_END)) {
    const end = match.index + match[0].length;
    push(end);
    start = end;
  }
  if (start < text.length) push(text.length);
  return out;
}

/** Where a quote occurs in a normalized message text, or -1. */
export function locate(text, quote) {
  const needle = normal(quote);
  return needle.length < MIN_QUOTE ? -1 : text.indexOf(needle);
}

/**
 * Which clauses of a message the brief accounts for. A clause counts only when every meaningful
 * character falls inside a quote of an item or a skip. A partially quoted clause stays visible:
 * a file suffix or a word after the quoted part must never be condensed away.
 * @returns `{ total, covered, unfiled }`: clause counts and the unfiled text, merged and verbatim.
 */
export function coverage(message, items) {
  const text = normal(message.text);
  const marked = new Uint8Array(text.length);
  const spans = [...items.filter(item => item.from === message.ref && item.quote && item.status !== 'dropped').map(item => item.quote), ...message.skipped ?? []];
  for (const span of spans) {
    const needle = normal(span);
    if (needle.length < MIN_QUOTE) continue;
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) marked.fill(1, at, at + needle.length);
  }
  const all = clauses(text);
  const covered = all.filter(clause => {
    for (let index = clause.start; index < clause.end; index++) {
      if (!marked[index] && MEANINGFUL.test(text[index])) return false;
    }
    return true;
  }).length;
  // Report the unquoted characters themselves, not the whole clause: the model sees the file
  // suffix or word that the quote left out, without re-reading the part it already filed.
  const unfiled = [];
  let run;
  for (let index = 0; index < text.length; index++) {
    if (marked[index]) {
      if (run !== undefined) { unfiled.push(run); run = undefined; }
      continue;
    }
    if (MEANINGFUL.test(text[index])) {
      if (run === undefined) run = { start: index, end: index + 1 };
      else run.end = index + 1;
    } else if (run !== undefined) {
      run.end = index + 1;
    }
  }
  if (run !== undefined) unfiled.push(run);
  return { total: all.length, covered,
    unfiled: unfiled.map(range => text.slice(range.start, range.end).replace(/^[\s，,、：:；;]+|[\s，,、：:；;]+$/gu, '')).filter(Boolean) };
}

// ---- Updates ----------------------------------------------------------------------------------

/** Find the message a quote comes from: the named one, else the newest message containing it. */
function sourceOf(brief, quote, from) {
  const active = activeMessages(brief);
  const pool = typeof from === 'string' && REF.test(from) ? active.filter(message => message.ref === from) : [...active].reverse();
  return pool.find(message => locate(normal(message.text), quote) >= 0);
}

const changeText = changes => [...changes.added.map(id => `+${id}`), ...changes.changed.map(id => `~${id}`), ...changes.done.map(id => `✓${id}`),
  ...changes.removed.map(id => `−${id}`)].join(' ');

/**
 * Apply the model's update. Items it does not mention stay. Invalid entries are reported and left
 * out; the rest applies, so one bad quote does not cost the whole update.
 * @param args - `{ items?, remove?, done?, skip? }` from the task_brief tool.
 * @returns `{ brief, changes, rejected, text }`.
 */
export function applyUpdate(brief, args, turn) {
  const rejected = [];
  const next = { ...brief.next };
  let items = brief.items.map(item => ({ ...item }));
  const changes = { added: [], changed: [], removed: [], done: [] };
  const byId = id => items.find(item => item.id === id);
  for (const [index, raw] of (Array.isArray(args.items) ? args.items : []).entries()) {
    const at = `items.${index}`;
    const text = clip(raw?.text, MAX_TEXT);
    if (text === '') { rejected.push(`${at}: text required`); continue; }
    const current = typeof raw?.id === 'string' ? byId(raw.id) : undefined;
    if (raw?.id !== undefined && current === undefined) { rejected.push(`${at}: unknown id ${raw.id}; omit id for a new item`); continue; }
    if (current?.basis === 'confirmed' && current.text !== text) { rejected.push(`${at}: ${current.id} was confirmed by the user; change it only when the user asks, or add a new item`); continue; }
    if (current?.basis === 'confirmed') {
      if (raw.question !== undefined || raw.versions !== undefined) rejected.push(at + ': propose alternatives as a new item');
      continue;
    }
    const section = current?.section ?? (SECTIONS.includes(raw?.section) ? raw.section : undefined);
    if (section === undefined) { rejected.push(`${at}: section must be one of ${SECTIONS.join(', ')}`); continue; }
    let basis = 'inferred';
    let quote;
    let from;
    if (raw?.inferred !== true) {
      const wanted = clip(raw?.quote, MAX_QUOTE);
      if (wanted.length < MIN_QUOTE) { rejected.push(`${at}: quote the user's words verbatim, or set inferred:true for an implicit need`); continue; }
      const source = sourceOf(brief, wanted, raw?.from);
      if (source === undefined) { rejected.push(`${at}: quote ${quoted(wanted)} is not in ${raw?.from ?? 'the recent user messages'}; copy the words exactly`); continue; }
      basis = current?.basis === 'confirmed' ? 'confirmed' : 'user';
      quote = wanted;
      from = source.ref;
    }
    let review;
    try {
      review = readReview(raw, option => {
        if (typeof option.text !== 'string' || !option.text.trim() || option.text.trim().length > MAX_TEXT) throw new Error('versions.text: expected a complete task item up to ' + MAX_TEXT + ' characters');
        return { text: option.text.trim() };
      });
    } catch (error) { rejected.push(at + ': ' + error.message); continue; }
    const item = { id: current?.id, section, text, ...(review ? { review } : {}), basis, ...quote ? { quote, from } : {}, status: current?.status ?? 'open', turn };
    if (current === undefined) {
      if (items.length >= MAX_ITEMS) { rejected.push(`${at}: the brief holds at most ${MAX_ITEMS} items; remove or merge some`); continue; }
      const prefix = PREFIX[section];
      item.id = `${prefix}${next[prefix]}`;
      next[prefix] += 1;
      items.push(item);
      changes.added.push(item.id);
    } else if (JSON.stringify({ ...current, turn }) !== JSON.stringify(item)) {
      items = items.map(row => row.id === current.id ? item : row);
      changes.changed.push(item.id);
    }
  }
  for (const id of Array.isArray(args.done) ? args.done : []) {
    const item = byId(id);
    if (item === undefined) { rejected.push(`done: unknown id ${id}`); continue; }
    if (item.status !== 'done') { items = items.map(row => row.id === id ? { ...row, status: 'done', turn } : row); changes.done.push(id); }
  }
  for (const id of Array.isArray(args.remove) ? args.remove : []) {
    const item = byId(id);
    if (item === undefined) { rejected.push(`remove: unknown id ${id}`); continue; }
    if (item.basis === 'confirmed') { rejected.push(`remove: ${id} was confirmed by the user; propose it with task_brief action=change so they confirm on the card`); continue; }
    items = items.filter(row => row.id !== id);
    changes.removed.push(id);
  }
  let messages = brief.messages;
  for (const [index, raw] of (Array.isArray(args.skip) ? args.skip : []).entries()) {
    const wanted = clip(typeof raw === 'string' ? raw : raw?.quote, MAX_QUOTE);
    const source = wanted.length >= MIN_QUOTE ? sourceOf({ messages, since: brief.since }, wanted, raw?.from) : undefined;
    if (source === undefined) { rejected.push(`skip.${index}: ${quoted(wanted)} is not in the recent user messages`); continue; }
    messages = messages.map(message => message.ref === source.ref
      ? { ...message, skipped: [...(message.skipped ?? []).filter(span => span !== wanted), wanted].slice(-MAX_SKIPS) } : message);
  }
  const changed = Object.values(changes).some(list => list.length > 0) || messages !== brief.messages;
  const result = changed ? { ...brief, rev: brief.rev + 1, updatedTurn: turn, next, items, messages } : brief;
  return { brief: result, changes, rejected, text: changeText(changes) };
}

/** The coverage report the tool returns: only messages with something left to file. */
export function openCoverage(brief) {
  return activeMessages(brief).filter(message => message.filed || brief.items.some(item => item.from === message.ref) || message.skipped?.length)
    .map(message => ({ ref: message.ref, ...coverage(message, brief.items) }))
    .filter(row => row.unfiled.length > 0)
    .map(row => ({ ref: row.ref, covered: `${row.covered}/${row.total}`, unfiled: row.unfiled }));
}

// ---- The user's edits -------------------------------------------------------------------------

/**
 * Apply one edit from the brief card: confirm, edit, remove, add, reopen. The user's edits are
 * confirmed items; the model may mark them done but not reword or drop them.
 * @returns `{ brief }` or `{ error }`.
 */
export function applyUserEdit(brief, request, turn) {
  const item = typeof request.id === 'string' ? brief.items.find(row => row.id === request.id) : undefined;
  const bump = items => ({ brief: { ...brief, rev: brief.rev + 1, updatedTurn: turn, items } });
  switch (request.op) {
    case 'confirm': {
      const ids = Array.isArray(request.ids) ? new Set(request.ids) : undefined;
      return bump(brief.items.map(row => (ids === undefined || ids.has(row.id)) && row.status !== 'dropped' ? { ...row, basis: 'confirmed' } : row));
    }
    case 'edit': {
      if (item === undefined) return { error: 'Unknown item. / 未知的条目。' };
      const text = clip(request.text, MAX_TEXT);
      if (text === '') return { error: 'Text is empty. / 内容为空。' };
      return bump(brief.items.map(row => row === item ? { ...row, text, basis: 'confirmed', turn } : row));
    }
    case 'remove':
      if (item === undefined) return { error: 'Unknown item. / 未知的条目。' };
      return bump(brief.items.filter(row => row !== item));
    case 'status':
      if (item === undefined || !STATUSES.includes(request.status)) return { error: 'Unknown item. / 未知的条目。' };
      return bump(brief.items.map(row => row === item ? { ...row, status: request.status, turn } : row));
    case 'add': {
      const section = SECTIONS.includes(request.section) ? request.section : undefined;
      const text = clip(request.text, MAX_TEXT);
      if (section === undefined || text === '') return { error: 'Choose a section and write the item. / 请选择分区并填写内容。' };
      if (brief.items.length >= MAX_ITEMS) return { error: `At most ${MAX_ITEMS} items. / 最多 ${MAX_ITEMS} 条。` };
      const prefix = PREFIX[section];
      const added = { id: `${prefix}${brief.next[prefix]}`, section, text, basis: 'confirmed', status: 'open', turn };
      return { brief: { ...brief, rev: brief.rev + 1, updatedTurn: turn, next: { ...brief.next, [prefix]: brief.next[prefix] + 1 }, items: [...brief.items, added] } };
    }
    default:
      return { error: 'Invalid request. / 无效的请求。' };
  }
}

// ---- The model's view -------------------------------------------------------------------------

export const BRIEF_GUIDANCE = [
  '# Task brief',
  'Delegate with task_brief assign after obtaining a direct continuable subagent name or id from list_agents. Send only that worker’s goal, constraints, context and acceptance checks. Resolve questions and permissions in the main conversation, then send the decision to the worker yourself.',
  'Keep this conversation\'s task brief with task_brief. It is your working memory of what the user wants: it is re-read on every request and survives compaction, it is the checklist you verify before your final answer, and the user sees it as a card and corrects a misunderstanding before it costs work.',
  '- **File before acting.** At the start of every turn that asks for work — including a one-line task — call task_brief update before the first other tool call. The card must exist before the work starts, not after it. Start with a small call (the goal and its acceptance check), then add constraints and context in later calls: a very long call can be cut off before it reaches the tool. When the message carries no task content, mark it with skip instead.',
  'File a user message when it carries a goal, a constraint, an acceptance criterion, a preference, background you will rely on, or several requests at once, or when it is long or scattered. File each independently decidable item separately. The chat asks about each item in order. A custom response asks you to rewrite just that item and seek fresh approval. Skip greetings, thanks and pure conversation; a clear one-line task is still a task and is filed like any other.',
  'Write a tailored question for each proposed task item. When you can draft multiple plausible versions, put them together in that item’s versions array: e.g. for export scope offer selected rows, the current page, or all filtered results, with the actual task wording for each. Use clarify when you still lack the information to draft versions. Ask a concrete question, list each interpretation as a distinct option and describe what each would change. Accept a custom answer. Then file the clarified scope for review.',
  '- One fact per item, self-contained, in the user\'s language, and each fact once. Sections: goal, constraint, acceptance, context, question.',
  '- Separate a clear implicit need from competing interpretations. For example, if a budget could be per person or shared, ask which it is before writing the constraint.',
  '- An item that restates the user carries quote: a span of their message copied exactly. An implicit need the user did not say carries inferred:true and no quote; add the ones the task really implies, such as keeping existing behavior working.',
  '- Answers the user gave on a question card or a card button are their words too: quote the chosen option or typed text.',
  '- Mark spans with no task content (greetings, filler, thanks) with skip. The result lists any unfiled text: file it or skip it, so every clause is accounted for.',
  '- When the user changes their mind, edit or remove the item. Items the user confirmed change only at the user\'s request.',
  '- When the user revokes or replaces a task mid-way (they no longer want it, or want a different one), call task_brief action=change instead of update: give that item as target, the replacement wording, and every constraint or acceptance item that only served it, each with because: why it goes with it. The user confirms on a card and may keep any of them. update cannot reword or remove a confirmed item.',
  '- Put an unresolved point in a question item and ask about it with ask_user.',
  '- Verify as you go. When a step of work is done, prove the acceptance items it satisfies and mark exactly those done with task_brief update done: [...]. Do not hold acceptance for the end of the round: the open items are the work still owed, and keeping that list short keeps the card manageable.',
  '- New work mid-task. When the user adds or changes a task while you are working, file the new goal together with its acceptance criteria into the same brief with task_brief update. Acceptance is added whenever a task arrives, never only in the first round; a goal whose outcome can be checked and has no acceptance item is incomplete.',
  '- When the task is finished and every acceptance item is verified, call task_brief action=complete with a one-line summary. When the user gives the task up, call complete with status dropped. Completing archives the task to the project cards (Completed tasks) and empties the brief for the next task; it is not a deletion, so confirmed items may be archived.',
  '- When the user starts an unrelated new task while the brief still holds an unfinished one, ask whether to archive the current task (complete) before filing the new one.',
].join('\n');

function itemLine(item) {
  if (item.review?.options && item.basis !== 'confirmed') {
    return '- ' + item.id + ' [awaiting selection] ' + item.review.question + ' — ' + item.review.options.map(option => option.label).join(' / ');
  }
  const basis = item.basis === 'inferred' ? 'inferred' : item.basis === 'confirmed' ? 'confirmed' : `user ${item.from ?? ''}`.trim();
  return `- ${item.id} [${basis}] ${item.text}${item.basis !== 'inferred' && item.quote && item.quote !== item.text ? ` ${quoted(item.quote)}` : ''}`;
}

/**
 * The current brief as the model reads it: items by section; finished and dropped items shrink to
 * their ids; unfiled text and condensed messages are named. Empty when there is nothing to show.
 *
 * The prompt layer publishes this record independently of the fixed guidance.
 * Hosts without atomic session updates keep it in the runtime snapshot.
 */
export function stateText(brief) {
  if (brief.items.length === 0 && !brief.messages.some(message => message.condensed)) return '';
  const lines = [`# Task brief (rev ${brief.rev}) — this conversation's current brief; it replaces earlier task brief snapshots`,
    'user and confirmed items are binding; check inferred items with the user before relying on them. The user\'s own words outrank this brief: if they disagree, fix the brief.'];
  for (const section of SECTIONS) {
    const open = brief.items.filter(item => item.section === section && item.status === 'open');
    if (open.length === 0) continue;
    lines.push(SECTION_TITLES[section], ...open.map(itemLine));
  }
  const progress = acceptanceProgress(brief);
  if (progress.total > 0) lines.push(`Acceptance: ${progress.done}/${progress.total} verified${progress.open.length ? `; open ${progress.open.join(' ')}` : ''}.`);
  const done = brief.items.filter(item => item.status === 'done').map(item => item.id);
  if (done.length) lines.push(`Done: ${done.join(' ')}`);
  const dropped = brief.items.filter(item => item.status === 'dropped').map(item => item.id);
  if (dropped.length) lines.push(`Dropped by the user: ${dropped.join(' ')}`);
  const unfiled = openCoverage(brief);
  if (unfiled.length) lines.push(`Unfiled text — file it or skip it: ${unfiled.map(row => `${row.ref} ${row.unfiled.map(quoted).join(' ')}`).join('; ')}`);
  const condensed = brief.messages.filter(message => message.condensed).map(message => message.ref);
  if (condensed.length) lines.push(`Condensed into this brief: ${condensed.join(' ')}. Read an original with task_brief action=source when exact wording matters.`);
  let text = lines.join('\n');
  if (text.length > MAX_PROMPT) text = `${text.slice(0, MAX_PROMPT - 80)}\n… brief truncated here; read the rest with task_brief action=read.`;
  return text;
}

/** Guidance and the current brief together, as one reader sees both. */
export function promptText(brief) {
  const state = stateText(brief);
  return state ? `${BRIEF_GUIDANCE}\n\n${state}` : BRIEF_GUIDANCE;
}

/** The stub that replaces a condensed message in the model's history. */
export function stubText(brief, message) {
  const ids = brief.items.filter(item => item.from === message.ref).map(item => item.id);
  const lines = [`[User message ${message.ref} (turn ${message.turn}) is filed in the task brief${ids.length ? `: ${ids.join(' ')}` : ''}. The full text stays in the log and the chat; read it with task_brief action=source ref=${message.ref} when exact wording matters.]`];
  if (Number.isSafeInteger(message.fullLength) && message.fullLength > message.text.length) {
    lines.push('The brief keeps the first ' + message.text.length + ' of ' + message.fullLength + ' characters. Read the rest with task_brief action=source ref=' + message.ref + ' offset=' + message.text.length + '.');
  }
  const { unfiled } = coverage(message, brief.items);
  if (unfiled.length) lines.push('Unfiled text from this message, verbatim:', ...unfiled.map(quoted));
  return lines.join('\n');
}

/** Whether a message has task content worth filing: long, several clauses, or a rule word. */
export function substantive(text) {
  const plain = normal(text);
  if (plain.length >= 60) return true;
  if (clauses(plain).length >= 3) return true;
  return /必须|不要|不能|别|只能|只要|务必|一定|禁止|保留|不用|要求|\bmust\b|\bdon'?t\b|\bnever\b|\bonly\b|\bkeep\b/iu.test(plain);
}

/** Item id → section, for readers that only have the id. */
export const sectionOfId = id => ITEM_ID.test(id) ? SECTION_OF[id[0]] : undefined;
