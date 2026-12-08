// A card that asks the user waits for one of two things only: the user answers or operates the card,
// or the user writes in the chat. Nothing else continues the work (2.8.1).
//
// Inside the turn that posted the card, the root call already waits (lib/card-wait.mjs). This file
// covers the turns that open later while the card still waits: a finished background job, a subagent
// report, a goal round, a schedule or a reminder may wake the agent. Those messages still arrive and
// stay in the conversation, but the step that would read them is held before the model is called,
// until the user acts. Then the step goes ahead with everything that arrived, in order.
//
// Rejecting the step instead would lose the claimed messages on DSH 0.2.2 (the inbox returns claims
// only from 0.2.3), so the step is held, never rejected. Only the first step of a turn is held: a
// step later in a turn follows a tool result the model is still working with, and the prompt tells
// the model what a pending card means there.
//
// A rule of its own file: after a live update the previous version's modules may still be in memory
// (scripts/check-live-update.mjs), so new names never join an existing file.

import { cardsRuntime } from '../cards/cards-context.mjs';
import { latestVersions } from './card-state.mjs';
import { QUESTION_KIND } from '../cards/card-questions.mjs';
import { OPEN } from '../cards/cards.mjs';
import { briefRuntime } from '../tasks/brief-context.mjs';
import { BRIEF_SOURCE, REVISION_SOURCE, isRecord, needsApproval } from '../tasks/brief-state.mjs';
import { projectRuntime } from '../project/project-context.mjs';
import { CARD_SOURCE, PROJECT_SOURCE } from '../cards/model-view.mjs';
import { isSubagentSession } from './subagent-interaction.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';

/** Messages that are a valid operation: the user's own words, or the report of their card decision. */
const DECISION_SOURCES = new Set(['user', CARD_SOURCE, BRIEF_SOURCE, REVISION_SOURCE, PROJECT_SOURCE]);
export const isUserOperation = message => DECISION_SOURCES.has(message?.source?.kind);

/** How often a held step looks again; inbox insertions wake it at once. */
export const HOLD_POLL_MS = 400;

const safe = (fn, fallback) => { try { return fn() ?? fallback; } catch { return fallback; } };

/** Whether something in this conversation still waits for the user's answer. */
export function awaitingUser(session) {
  const store = cardsRuntime.store;
  const cards = safe(() => {
    if (store === undefined) return false;
    const enabled = review => (typeof store.enabled === 'function' ? store.enabled(review) : true);
    for (const version of latestVersions(store.read(session)).values()) {
      if (version.phase !== OPEN || version.result) continue;
      if ((version.kind === QUESTION_KIND || version.actions?.length) && enabled(version.review)) return true;
    }
    return false;
  }, false);
  if (cards) return true;
  const brief = safe(() => briefRuntime.api?.enabled?.() === false ? false
    : (state => state !== undefined && (isRecord(state.proposal) || needsApproval(state)))(briefRuntime.api?.read?.(session)), false);
  if (brief) return true;
  return safe(() => {
    if (projectRuntime.api?.enabled?.() === false) return false;
    const project = projectRuntime.api?.stateOf?.(session);
    return (Array.isArray(project?.proposals) ? project.proposals : []).some(row => row.session === session.id || row.chat === session.id);
  }, false);
}

/** A user operation waiting in the agent's inbox (written or reported while the step is held). */
function queuedOperation(agent) {
  const inbox = agent?.inbox;
  return safe(() => [...(inbox?.nextStep ?? []), ...(inbox?.nextTurn ?? [])].some(isUserOperation), false);
}

/**
 * Hold the first step of a turn that opened without a user operation while a card waits.
 * @param options - `{ pollMs }` for tests.
 */
export function installCardHold(ctx, { pollMs = HOLD_POLL_MS } = {}) {
  const turns = new WeakMap();
  const wakers = new Map();
  let disposed = false;
  const wakeAll = () => { for (const set of wakers.values()) for (const wake of set) wake(); };
  ctx.effect?.(() => () => { disposed = true; wakeAll(); });
  ctx.on('agent/inbox/inserted', ({ agent }) => { for (const wake of wakers.get(agent?.id) ?? []) wake(); });

  const hold = (agent, session, signal) => new Promise(resolve => {
    let timer;
    const set = wakers.get(agent.id) ?? new Set();
    wakers.set(agent.id, set);
    const done = reason => {
      clearInterval(timer);
      set.delete(check);
      if (set.size === 0 && wakers.get(agent.id) === set) wakers.delete(agent.id);
      signal?.removeEventListener?.('abort', check);
      resolve(reason);
    };
    function check() {
      if (disposed) return done('disposed');
      if (signal?.aborted) return done('aborted');
      if (queuedOperation(agent)) return done('user');
      if (!awaitingUser(session)) return done('settled');
    }
    set.add(check);
    signal?.addEventListener?.('abort', check, { once: true });
    timer = setInterval(check, pollMs);
    timer.unref?.();
    check();
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const agent = payload?.agent, session = agent?.session;
    if (!session || disposed) return next();
    const first = turns.get(agent) !== payload.turn;
    turns.set(agent, payload.turn);
    if (!first || isSubagentSession(session) || !safe(() => isDeepPtcSession(ctx, session), false)) return next();
    if ((payload.messages ?? []).some(isUserOperation) || !awaitingUser(session)) return next();
    const reason = await hold(agent, session, payload.signal);
    if (reason !== 'aborted') ctx.logger?.debug?.('Deep PTC: a wakeup waited for the user (%s)', reason);
    return next();
  }, { prepend: true });
}
