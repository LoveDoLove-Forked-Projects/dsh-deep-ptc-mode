// A change to a task the user already confirmed: they revoke or replace it mid-way, and the
// constraints and acceptance checks that only served it go with it. The model reads the user's
// request into a proposal (readChange); the host stores it as one brief record and the chat card asks
// the user, each dependent row ticked on by default; only the user's confirmation applies it
// (applyChange, called from lib/brief-command.mjs). A change never happens silently: lib/brief-tool-definition.mjs
// refuses update's remove/reword path for confirmed items and this card is the way through.
//
// Revoking an item carries the user's original wording into that message's skipped spans, so the
// brief stops reporting the withdrawn task as unfiled text. Pure: no host service and no I/O.

import { MAX_TEXT, PREFIX, SECTIONS, clip } from './task-brief.mjs';

export const MAX_CHANGE_ROWS = 40;
export const MAX_BECAUSE = 200;
// The cap lib/task-brief.mjs keeps on a message's skipped spans; a change appends to that list.
const MAX_SKIP_SPANS = 24;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Why one row only served the revoked task. Required for a dependent: the card shows it. */
function becauseOf(raw, at, required) {
  const because = clip(raw?.because, MAX_BECAUSE);
  if (required && because === '') {
    throw new Error(at + ': say why this item only served the target (because: …); the user sees it on the card before deciding');
  }
  return because ? { because } : {};
}

/** The proposal's rows as the model reads them: one line per change. */
export function changeText(proposal) {
  return proposal.rows.map(row => {
    const id = row.id ?? 'new ' + row.section;
    const because = row.because ? ' (' + row.because + ')' : '';
    if (row.action === 'add') return '+ ' + id + ' «' + row.text + '»' + because;
    if (row.action === 'replace') return '~ ' + id + ' «' + row.text + '» → «' + row.next + '»' + because;
    return '− ' + id + ' «' + row.text + '»' + because;
  }).join('\n');
}

/**
 * Read the `change` tool arguments against the brief.
 * A row with an existing id is revoked (no text) or reworded (text); a row without an id adds an
 * item. The target is what the user named and is always changed, even when the model left it out.
 * @returns the proposal to store: `{ v, kind, target, title, question, rows }`.
 */
export function readChange(state, input) {
  const target = typeof input?.target === 'string' ? input.target.trim() : '';
  const items = Array.isArray(state?.items) ? state.items : [];
  const targetItem = items.find(item => item.id === target);
  if (targetItem === undefined) throw new Error('change: target must be an existing item id, e.g. G2');
  if (targetItem.basis !== 'confirmed') {
    throw new Error('change: ' + target + ' is still being reviewed. Decide it on its review card, or change your filing with update while it is not confirmed');
  }
  const rawRows = Array.isArray(input?.changes) ? input.changes : [];
  if (rawRows.length === 0 || rawRows.length > MAX_CHANGE_ROWS) throw new Error('change: list 1–' + MAX_CHANGE_ROWS + ' rows');
  const seen = new Set();
  const rows = [];
  for (const [index, raw] of rawRows.entries()) {
    const at = 'changes.' + index;
    if (!isRecord(raw)) throw new Error(at + ': expected an object');
    const text = clip(raw.text, MAX_TEXT);
    if (raw.id === undefined) {
      // A new item the replacement needs: the new acceptance check, usually.
      const section = SECTIONS.includes(raw.section) ? raw.section : undefined;
      if (section === undefined || section === 'question') throw new Error(at + ': a new item needs section goal, constraint, acceptance or context');
      if (text === '') throw new Error(at + ': text is required for a new item');
      rows.push({ section, text, action: 'add', ...becauseOf(raw, at, false) });
      continue;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const item = items.find(row => row.id === id);
    if (item === undefined) throw new Error(at + ': unknown id ' + raw.id);
    if (seen.has(id)) throw new Error(at + ': ' + id + ' is listed twice');
    seen.add(id);
    const because = becauseOf(raw, at, id !== target);
    rows.push(text === '' ? { id, section: item.section, text: item.text, action: 'remove', ...because }
      : { id, section: item.section, text: item.text, action: 'replace', next: text, ...because });
  }
  if (!seen.has(target)) {
    // The user named the task; leaving it out of changes still means it goes.
    rows.unshift({ id: target, section: targetItem.section, text: targetItem.text, action: 'remove' });
  }
  const targetRow = rows.find(row => row.id === target);
  return { v: 1, kind: targetRow.action === 'replace' ? 'replace' : 'revoke', target,
    title: clip(input?.title, 120), question: clip(input?.question, 300), rows };
}

/**
 * Apply the confirmed proposal. Rows the user kept stay exactly as they are; removed items leave the
 * brief and their original wording is marked skipped on its message, so coverage stays quiet.
 * @param keep - ids of dependent rows the user cleared on the card.
 * @returns `{ brief, applied }`; the brief no longer holds the proposal.
 */
export function applyChange(brief, proposal, keep, turn) {
  const kept = new Set(Array.isArray(keep) ? keep.filter(id => typeof id === 'string') : []);
  const next = { ...brief.next };
  let items = brief.items.map(item => ({ ...item }));
  const applied = { removed: [], replaced: [], added: [], kept: [] };
  for (const row of proposal.rows) {
    if (row.action === 'add') {
      const prefix = PREFIX[row.section];
      const id = prefix + next[prefix];
      next[prefix] += 1;
      items.push({ id, section: row.section, text: row.text, basis: 'confirmed', status: 'open', turn });
      applied.added.push({ id, section: row.section, text: row.text });
      continue;
    }
    if (row.id !== proposal.target && kept.has(row.id)) { applied.kept.push(row.id); continue; }
    if (row.action === 'replace') {
      items = items.map(item => item.id === row.id ? { ...item, text: row.next, basis: 'confirmed', turn } : item);
      applied.replaced.push({ id: row.id, from: row.text, to: row.next });
    } else {
      const source = brief.items.find(item => item.id === row.id);
      items = items.filter(item => item.id !== row.id);
      // The record is serialized into the session log: never carry undefined (#51/#53).
      applied.removed.push({ id: row.id, section: row.section, text: row.text,
        ...(source?.quote === undefined ? {} : { quote: source.quote }), ...(source?.from === undefined ? {} : { from: source.from }) });
    }
  }
  const messages = brief.messages.map(message => {
    const spans = applied.removed.filter(row => row.quote && row.from === message.ref)
      // Another item may still quote the same words; then the message is not unfiled.
      .filter(row => !items.some(item => item.from === message.ref && item.quote === row.quote))
      .map(row => row.quote);
    if (spans.length === 0) return message;
    return { ...message, skipped: [...new Set([...(message.skipped ?? []), ...spans])].slice(-MAX_SKIP_SPANS) };
  });
  const { proposal: _proposal, ...rest } = brief;
  return { brief: { ...rest, rev: brief.rev + 1, updatedTurn: turn, next, items, messages }, applied };
}
