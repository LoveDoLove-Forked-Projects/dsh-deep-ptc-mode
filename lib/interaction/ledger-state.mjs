// The interaction ledger: every card of one conversation, as an append-only record log folded into
// card versions. Pure: no host service and no I/O.
//
// One ledger holds every kind (lib/interaction/bodies.mjs): display and interactive cards, question
// cards, the task cards and the deep sleep confirmation. What waits for the user is therefore read in
// one place (`waiting`), and everything that cares (the gate, the notices, DSH Go, the chat) reads it.
//
// Rules the fold and the views agree on:
//   - showing a card again (same id) adds a new version; earlier versions stay where they were;
//   - a version that waits stays answerable until it is settled, in any later turn;
//   - only the newest version of a card takes actions; everything else is an archive.
//
// The event name and record format are the ones conversation cards used since 2.0.1, so a log written
// by an earlier release folds into the same versions (its cards read back as they were).

import { objects } from '../cards/card-blocks.mjs';
import { readCardInput } from '../cards/cards.mjs';
import { hasDirectInput } from './subagent-direct.mjs';
import { CARD_KIND, kindOf, readBody, storedResult, waitsFor } from './bodies.mjs';

export const LEDGER_EVENT = 'plugin:dsh-deep-ptc-mode/cards';
export const LEDGER_KEY = 'deepPtcCards';
export const RECORD_VERSION = 2;
export const MAX_ID = 64;
// Cards are unlimited: only superseded versions are trimmed, the newest version of every card stays.
export const MAX_VERSIONS = 2000;

export const OPEN = 'open';
export const STOPPING = 'stopping';
export const STOPPED = 'stopped';
export const FAILED = 'failed';
export const DISMISSED = 'dismissed';
export const ANSWERED = 'answered';
export const UNANSWERED = 'unanswered';
export const PHASES = [OPEN, STOPPING, STOPPED, FAILED, DISMISSED, ANSWERED, UNANSWERED];

export function blankLedger() {
  return { v: RECORD_VERSION, seq: 0, turn: 0, versions: [] };
}

// ---- Records ----------------------------------------------------------------------------------
// The runtime builds records; only the fold interprets them.
export const records = {
  show: (state, id, body, extra = {}) => ({ v: RECORD_VERSION, op: 'show', id, rev: state.seq + 1, turn: state.turn, body, ...extra }),
  phase: (version, phase, result) => ({ v: RECORD_VERSION, op: 'phase', id: version.id, rev: version.rev, phase, ...result ? { result } : {} }),
  dismiss: version => ({ v: RECORD_VERSION, op: 'dismiss', id: version.id, rev: version.rev }),
};

const validId = id => typeof id === 'string' && id !== '' && id.length <= MAX_ID;

function trim(versions) {
  if (versions.length <= MAX_VERSIONS) return versions;
  const newest = new Map(versions.map(version => [version.id, version.rev]));
  const drop = new Set();
  for (const version of versions) {
    if (versions.length - drop.size <= MAX_VERSIONS) break;
    if (newest.get(version.id) !== version.rev) drop.add(version);
  }
  return versions.filter(version => !drop.has(version));
}

function withResult(version, value) {
  const { result: _old, ...rest } = version;
  const result = storedResult(version, value);
  if (result === undefined) return rest;
  // The surface that settled it (chat, tui, notice, mobile, message): kept so every decision can be
  // traced to where the user made it.
  const via = typeof value?.via === 'string' && value.via !== '' ? value.via.slice(0, 16) : undefined;
  return { ...rest, result: via === undefined ? result : { ...result, via } };
}

function show(state, record, seq) {
  if (!validId(record.id) || !Number.isSafeInteger(record.rev) || record.rev <= state.seq) return state;
  const { card, issues } = readBody(record.body);
  if (issues !== undefined) return state;
  const turn = Number.isSafeInteger(record.turn) && record.turn >= 0 ? record.turn : state.turn;
  const version = { id: record.id, rev: record.rev, turn, anchor: record.group ?? record.rev, posted: seq,
    ...(record.series ? { series: record.series } : {}), ...(record.to === 'parent' ? { to: 'parent' } : {}), ...card, kind: kindOf(card), phase: OPEN };
  return { ...state, seq: record.rev, versions: trim([...state.versions, version]) };
}

function patch(state, record, change) {
  const index = state.versions.findIndex(version => version.id === record.id && version.rev === record.rev);
  if (index < 0) return state;
  const versions = state.versions.slice();
  versions[index] = change(versions[index]);
  return { ...state, versions };
}

// A 1.9.7–2.0.0 snapshot: every listed card is current; a card missing from it was closed.
function legacy(state, snapshot, anchor) {
  if (!Array.isArray(snapshot.cards)) return state;
  let { seq, versions } = state;
  const listed = new Set();
  for (const row of snapshot.cards) {
    if (!objects(row) || !validId(row.id)) continue;
    const { card, issues } = readCardInput(row);
    if (issues !== undefined) continue;
    listed.add(row.id);
    const phase = PHASES.includes(row.phase) ? row.phase : OPEN;
    const known = versions.findLast(version => version.id === row.id && version.legacyRevision === (row.revision ?? 0));
    if (known) {
      versions = versions.map(version => version === known ? withResult({ ...known, phase }, row.result) : version);
      continue;
    }
    seq += 1;
    versions = [...versions, withResult({ id: row.id, rev: seq, turn: state.turn, anchor, ...card, kind: CARD_KIND, phase, legacyRevision: row.revision ?? 0 }, row.result)];
  }
  versions = versions.map(version => version.legacyRevision !== undefined && !listed.has(version.id) && version.phase !== DISMISSED
    && versions.findLast(other => other.id === version.id) === version ? { ...version, phase: DISMISSED } : version);
  return { ...state, seq, versions: trim(versions) };
}

/** Fold one session event: turn boundaries, reply text, a subagent's direct talk, and ledger records. */
export function foldLedger(state, event) {
  if (event.type === 'turn/start') {
    const turn = event.data?.turn;
    return Number.isSafeInteger(turn) && turn > state.turn ? { ...state, turn } : state;
  }
  // The chat draws a turn's tail only once the turn ends; until then the client docks its cards.
  if (event.type === 'turn/end') {
    const turn = event.data?.turn;
    return Number.isSafeInteger(turn) && turn >= state.turn ? { ...state, ended: turn } : state;
  }
  // A subagent may put cards to the user while the user talks to it directly: from their message until
  // the parent's next one. Events a fork inherited belong to the parent's conversation.
  if (event.type === 'user/message' && state.delegated) {
    if (!(event.seq >= (state.own ?? 0))) return state;
    if (hasDirectInput(event)) return { ...state, direct: event.seq };
    if (event.data?.source?.kind === 'agent-message' && state.direct !== undefined) {
      const { direct: _direct, ...rest } = state;
      return rest;
    }
    return state;
  }
  // Visible reply text separates card groups: display cards posted back to back share one grid row.
  if (event.type === 'assistant/message') {
    const blocks = event.data?.message?.content;
    const text = Array.isArray(blocks) && blocks.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '');
    return text && Number.isSafeInteger(event.seq) ? { ...state, textSeq: event.seq } : state;
  }
  if (event.type !== LEDGER_EVENT || !objects(event.data)) return state;
  const record = event.data;
  try {
    if (record.v === 1) return legacy(state, record, event.seq);
    if (record.v !== RECORD_VERSION) return state;
    if (record.op === 'show') return show(state, record, event.seq);
    if (record.op === 'phase' && PHASES.includes(record.phase)) {
      // Records before 2.8.2 answered a review question one at a time and chained the next one.
      const next = patch(state, record, version => withResult({ ...version, phase: record.phase,
        ...(record.singleAnswer && version.review && record.phase === ANSWERED ? { questions: version.questions.slice(0, 1) } : {}) }, record.result));
      return next !== state && record.next ? show(next, record.next, event.seq) : next;
    }
    if (record.op === 'dismiss') return patch(state, record, version => ({ ...version, phase: DISMISSED }));
  } catch { /* a malformed record changes nothing */ }
  return state;
}

/** Validate a projected state (the host persists and replays it). */
export function parseLedger(value) {
  if (!objects(value) || value.v !== RECORD_VERSION || !Number.isSafeInteger(value.seq) || !Number.isSafeInteger(value.turn)
    || !Array.isArray(value.versions)) throw new Error('Invalid Deep PTC card state');
  return value;
}

// ---- Views ------------------------------------------------------------------------------------

/** The newest version of every card, by id. */
export function latestVersions(state) {
  const latest = new Map();
  for (const version of state.versions) {
    const known = latest.get(version.id);
    if (!known || version.rev > known.rev) latest.set(version.id, version);
  }
  return latest;
}

export const latestOf = (state, id) => latestVersions(state).get(id);

/**
 * A version that waits for the user now: open, unsettled, and of a kind that waits. A button whose
 * command still runs keeps waiting until its outcome reached the model.
 */
export const isWaiting = version => (version.phase === OPEN && !version.result && waitsFor(version)) || version.phase === STOPPING;

/** Cards this conversation owns (a fork's inherited cards belong to its parent). */
const owned = (state, version) => (!state.delegated && !state.side) || version.posted >= (state.own ?? 0);

/** Every card that waits for the user in this conversation, newest versions only, oldest first. */
export function waiting(state) {
  return [...latestVersions(state).values()].filter(version => isWaiting(version) && owned(state, version)).sort((a, b) => a.rev - b.rev);
}

/**
 * Why a version cannot take an action now, or undefined when it can. The newest version of a card
 * takes actions while it is open; a waiting card stays answerable in later turns, a display card's
 * buttonless version is history once its turn is over.
 */
export function archivedReason(state, version) {
  if (version === undefined) return 'unknown';
  if (latestOf(state, version.id)?.rev !== version.rev) return 'superseded';
  if (version.phase === DISMISSED) return 'dismissed';
  if (version.phase === UNANSWERED) return 'unanswered';
  if (version.turn !== state.turn && !isWaiting(version)) return 'earlier-turn';
  if (version.phase === STOPPING) return 'running';
  if (version.phase !== OPEN) return 'settled';
  return undefined;
}

/**
 * The model's digest of the live cards. Presentation stays out; every field is always present, so
 * run_code results stay lossless JSON.
 */
export function ledgerDigest(state) {
  return [...latestVersions(state).values()].filter(version => version.phase !== DISMISSED).map(version => ({
    id: version.id, rev: version.rev, turn: version.turn, kind: version.kind, title: version.title, phase: version.phase,
    waits: isWaiting(version),
  }));
}
