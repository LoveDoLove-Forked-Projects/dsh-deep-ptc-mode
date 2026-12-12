// Team service: the single place that turns an authenticated call into a persisted team record.
//
//   caller credential ──► actor (server-derived) ──► Git facts (read-only, before the lock)
//        ──► per-team lock: plan ─► append record ─► fold ─► answer
//
// Nothing here wakes a model or starts a CLI. Pausing the Deep PTC task therefore never needs a
// special path: records are saved and shown; execution belongs to the Deep Assignment Block.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BUILTIN_MEMBERS, DEFAULT_SCOPES, READ_OPS, WRITE_OPS, planOp } from './team-ops.mjs';
import { blankTeam, changesSince, involves, openRequestsFor, phaseOf, teamView } from './team-state.mjs';

export const TOKEN_PREFIX = 'dgt.';
const ONLINE_MS = 90_000;
const MAX_WAIT_MS = 30_000;

const sha = value => createHash('sha256').update(String(value)).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
  && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const newTeamId = () => `tm-${randomBytes(6).toString('hex')}`;
export const newToken = teamId => `${TOKEN_PREFIX}${teamId}.${randomBytes(24).toString('hex')}`;
export const teamOfToken = token => typeof token === 'string' && token.startsWith(TOKEN_PREFIX) ? token.split('.')[1] ?? '' : '';

/**
 * @param options - `{ store: { read(session), append(session, record) }, git?, now?, onChange?(session), readExecution?(session), readTask?(session) }`.
 */
export function createTeamService({ store, git, now = () => Date.now(), onChange, readExecution, readTask } = {}) {
  const locks = new Map();
  const presence = new Map(); // sessionId -> Map(member -> { lastSeenAt, watching })
  const waiters = new Map(); // sessionId -> Set(fn)
  const stats = new Map(); // sessionId -> { reads, writes, duplicates, conflicts, bytes }

  const stateOf = session => store.read(session) ?? blankTeam();
  const statOf = id => { let s = stats.get(id); if (!s) stats.set(id, s = { reads: 0, writes: 0, duplicates: 0, conflicts: 0, rejected: 0, bytesOut: 0 }); return s; };

  function serial(sessionId, work) {
    const run = (locks.get(sessionId) ?? Promise.resolve()).then(work);
    const settled = run.then(() => {}, () => {});
    locks.set(sessionId, settled);
    settled.then(() => { if (locks.get(sessionId) === settled) locks.delete(sessionId); });
    return run;
  }

  function touch(session, member, watching) {
    let map = presence.get(session.id);
    if (!map) presence.set(session.id, map = new Map());
    const entry = map.get(member) ?? { lastSeenAt: 0, watching: 0 };
    entry.lastSeenAt = now();
    if (watching !== undefined) entry.watching = Math.max(0, entry.watching + watching);
    map.set(member, entry);
  }

  function presenceOf(sessionId) {
    const out = {};
    for (const [member, entry] of presence.get(sessionId) ?? []) {
      out[member] = { lastSeenAt: entry.lastSeenAt, online: entry.watching > 0 || now() - entry.lastSeenAt < ONLINE_MS };
    }
    return out;
  }

  function changed(session) {
    try { onChange?.(session); } catch { /* a broken listener never fails a write */ }
    for (const fn of [...(waiters.get(session.id) ?? [])]) fn();
  }

  /** Actor for a caller. `user` and `dsh` are fixed; launched CLIs and paired members come from credentials. */
  function actorFor(session, member) {
    if (member === 'user') return { id: 'user', kind: 'user', scopes: [] };
    if (member === 'dsh') return { id: 'dsh', kind: 'dsh', scopes: ['read', 'report', 'request', 'review', 'plan'] };
    const state = stateOf(session);
    const known = state.members[member];
    if (BUILTIN_MEMBERS[member]?.kind === 'cli') return { id: member, kind: 'cli', scopes: known?.scopes ?? [...DEFAULT_SCOPES] };
    if (known?.kind === 'external' && !known.pairing?.revokedAt) return { id: member, kind: 'external', scopes: known.scopes };
    return undefined;
  }

  /** Git facts are read before the lock; Git never runs while other ops wait. */
  async function inspect(session, actor, input) {
    if (!git) return {};
    const state = stateOf(session);
    // A member with a bound worktree delivers from it unless it says git:false (docs, research).
    if (input.op === 'deliver' && input.git !== false && (input.git || state.leases?.[actor.id])) {
      return { delivery: await git.inspectDelivery(state, actor, isObject(input.git) ? input.git : {}) };
    }
    if (input.op === 'merge.record') return { merge: await git.mergeStatus(state, state.items[input.itemId], input) };
    if (input.op === 'trial.record') return { trial: await git.trialMerge(state, state.items[input.itemId], input) };
    if (input.op === 'repo.add') return { repo: await git.repository(input.path) };
    if (input.op === 'lease.set') return { lease: await git.worktree(state, input.path) };
    return {};
  }

  async function write(session, actor, input) {
    if (!actor) return { ok: false, error: { code: 'forbidden', message: 'Unknown or revoked member.' } };
    if (!WRITE_OPS.includes(input?.op)) return { ok: false, error: { code: 'invalid', message: `Unknown operation: ${String(input?.op)}.` } };
    if (actor.kind !== 'user') {
      if (input.op === 'repo.add') return { ok: false, error: { code: 'forbidden', message: 'Only the user can authorize a repository.' } };
      if (['lease.set','lease.clear'].includes(input.op) &&
          (actor.kind === 'cli' || (input.member !== undefined && input.member !== actor.id))) {
        return { ok: false, error: { code: 'forbidden', message: 'Only the user can change that member’s worktree.' } };
      }
      if (actor.kind === 'external' && ['lease.set','lease.clear','deliver','trial.record','merge.record'].includes(input.op)
          && !actor.scopes?.some(scope => scope === 'report' || scope === 'review')) {
        return { ok: false, error: { code: 'forbidden', message: 'This pairing is read-only.' } };
      }
    }
    const stat = statOf(session.id);
    const inspected = await inspect(session, actor, input).catch(error => ({ error: String(error?.message ?? error) }));
    if (inspected.error) return { ok: false, error: { code: 'invalid', message: inspected.error } };
    return serial(session.id, async () => {
      const state = stateOf(session);
      const planned = planOp(state, actor, input, { now: now(), teamId: state.teamId || newTeamId(), inspected });
      if (planned.error) {
        stat[planned.error.code === 'conflict' ? 'conflicts' : 'rejected'] += 1;
        return { ok: false, error: planned.error, seq: state.seq };
      }
      if (planned.duplicate) { stat.duplicates += 1; return { ok: true, duplicate: true, result: planned.result, seq: state.seq }; }
      if (planned.noop) return { ok: true, noop: true, result: planned.result, seq: state.seq };
      // Persist first; the caller hears "saved" only after the session log has the record.
      await store.append(session, planned.record);
      const after = stateOf(session);
      if (after.seq !== planned.record.seq) {
        return { ok: false, error: { code: 'unavailable', message: 'The record was not applied; nothing changed.' }, seq: after.seq };
      }
      stat.writes += 1;
      changed(session);
      return { ok: true, result: planned.result, seq: after.seq };
    });
  }

  /** Reads by a member mark its open requests as received (only its own client, never a browser). */
  async function read(session, actor, { op = 'list', since, itemId, filter, waitMs, signal } = {}) {
    if (!actor) return { ok: false, error: { code: 'forbidden', message: 'Unknown or revoked member.' } };
    if (!READ_OPS.includes(op)) return { ok: false, error: { code: 'invalid', message: `Unknown read: ${String(op)}.` } };
    touch(session, actor.id);
    const stat = statOf(session.id);
    stat.reads += 1;
    if (op === 'changes' && Number.isSafeInteger(since) && waitMs > 0 && stateOf(session).seq <= since) {
      await waitForChange(session, since, Math.min(waitMs, MAX_WAIT_MS), signal, actor.id);
    }
    if (actor.kind !== 'user') {
      const fresh = openRequestsFor(stateOf(session), actor.id).filter(r => r.recipients[actor.id].state === 'saved').map(r => r.id);
      if (fresh.length) await write(session, actor, { op: 'receipt', requestIds: fresh, opId: `rcpt-${actor.id}-${fresh.join('-')}` });
    }
    const state = stateOf(session);
    let data;
    if (op === 'changes') data = changesSince(state, since);
    else if (op === 'get') {
      const item = state.items[itemId];
      data = item ? { item: { ...item, phase: phaseOf(item) }, requests: Object.values(state.requests).filter(r => r.itemId === itemId) } : undefined;
      if (!data) return { ok: false, error: { code: 'not_found', message: `No work item ${String(itemId)}.` } };
    } else {
      data = viewFor(session, actor, filter);
    }
    if (op === 'changes' && data.reset) data = { ...data, snapshot: viewFor(session, actor) };
    const out = { ok: true, data };
    stat.bytesOut += Buffer.byteLength(JSON.stringify(out));
    return out;
  }

  function viewFor(session, actor, filter) {
    const state = stateOf(session);
    const view = teamView(state, {
      viewer: actor.id,
      private: actor.kind === 'user',
      presence: presenceOf(session.id),
      execution: safe(() => readExecution?.(session)),
      task: safe(() => readTask?.(session)),
    });
    if (!filter || filter === 'all') return view;
    const keep = item => filter === 'mine' ? involves(state, item, actor.id)
      : filter === 'blocked' ? item.phase === 'blocked' || item.blockedOn.length > 0
        : filter === 'review' ? item.phase === 'delivered' : true;
    return { ...view, filter, items: view.items.filter(keep) };
  }

  function waitForChange(session, since, ms, signal, member) {
    return new Promise(resolve => {
      let set = waiters.get(session.id);
      if (!set) waiters.set(session.id, set = new Set());
      touch(session, member, +1);
      const done = () => {
        clearTimeout(timer);
        set.delete(check);
        signal?.removeEventListener?.('abort', done);
        touch(session, member, -1);
        resolve();
      };
      const check = () => { if (stateOf(session).seq > since) done(); };
      const timer = setTimeout(done, ms);
      set.add(check);
      signal?.addEventListener?.('abort', done, { once: true });
      check();
    });
  }

  /** Pair an independent client. Only the user calls this; the token is returned once and never stored. */
  async function pair(session, { id, label, scopes } = {}) {
    const state = stateOf(session);
    const teamId = state.teamId || newTeamId();
    if (!state.teamId) {
      const init = await write(session, actorFor(session, 'user'), { op: 'init', teamId, opId: `init-${teamId}` });
      if (!init.ok) return init;
    }
    const token = newToken(stateOf(session).teamId);
    const existing = stateOf(session).members[id];
    const input = existing?.pairing
      ? { op: existing.pairing.revokedAt ? 'member.add' : 'member.repair', id, label, scopes, hash: sha(token) }
      : { op: 'member.add', id, label, scopes, hash: sha(token) };
    const res = await write(session, actorFor(session, 'user'), input);
    return res.ok ? { ok: true, token, teamId: stateOf(session).teamId, memberId: id, result: res.result } : res;
  }

  /** The paired member a token belongs to in this session, or undefined (revoked, replaced, unknown). */
  function authenticate(session, token) {
    const state = stateOf(session);
    if (!state.teamId || teamOfToken(token) !== state.teamId) return undefined;
    const hash = sha(token);
    const member = Object.values(state.members).find(m => m.pairing && sameHash(m.pairing.hash, hash));
    if (!member || member.pairing.revokedAt) return undefined;
    touch(session, member.id);
    return { sessionId: session.id, member: member.id, team: true };
  }

  return {
    actorFor,
    write,
    read,
    pair,
    authenticate,
    view: (session, viewer = 'user') => viewFor(session, actorFor(session, viewer) ?? { id: viewer, kind: 'user' }),
    presenceOf,
    stats: sessionId => ({ ...statOf(sessionId) }),
    stateOf,
  };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function safe(fn) {
  try { return fn(); } catch { return undefined; }
}
