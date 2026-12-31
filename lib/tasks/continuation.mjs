// Continuation: a confirmed task keeps running by itself, in normal mode and in deep sleep alike.
//
// After a turn ends, the next round starts with a [Deep PTC · continue] notice when all of these hold:
//   - the turn ended normally (not stopped by the user, not an error);
//   - the conversation is idle (nothing queued that opens the next turn anyway);
//   - the task card is confirmed (the user has not written since) and not closed;
//   - nothing waits for the user (no card, no project proposal) and no long operation runs;
//   - the round cap is not reached, the user did not stop the run, and no hold lasts (the user asked
//     to wait: lib/tasks/execution-control.mjs; answering a card is not enough to lift it, #93).
// The difference between the modes is in what the model does with a new question: in normal mode it
// asks (and the conversation waits), in deep sleep it decides within the card (lib/sleep).
// Subagents continue their confirmed card too (decision 21); deep sleep never covers them, so their
// rounds always ask when something new is unclear (their parent, or the user they are talking to).

import { runningChild } from './running-child.mjs';
import { CHANNELS, noticeMessage } from '../interaction/sources.mjs';
import { currentVersion, openChecks, taskStatus } from './task-state.mjs';

export const DEFAULT_CAP = 256;
// A queued message or a finished job opens the next turn on its own: wait a moment before deciding.
const IDLE_MS = 700;

const ENDED_BADLY = new Set(['aborted', 'error', 'interrupted', 'blocked']);

function roundText(state, cap, sleeping, lead) {
  const version = currentVersion(state);
  const open = openChecks(state).map(item => item.id);
  return [...lead ? [lead] : [], `Round ${state.rounds + 1}/${cap}. Task card v${version.v} is confirmed and not finished.`,
    open.length ? `Open: ${open.join(' ')}. Continue with the next one.` : 'Every check is marked done: verify the whole result and call task action=complete.',
    sleeping ? 'Deep sleep: decide anything new yourself within the card\'s goals and constraints, and note the decision; do not ask.'
      : 'If something new is unclear, ask the user on a card; the conversation waits for their answer.'].join(' ');
}

/**
 * @param options - `{ read(session), applies(session), blocked(session), capOf(session), sleeping(session), enabled() }`:
 *   the task state, whether the conversation is covered, whether something waits or runs, the round
 *   cap, whether deep sleep runs, and the settings switch.
 */
export function installContinuation(ctx, { read, applies, blocked, capOf = () => DEFAULT_CAP, sleeping = () => false, enabled = () => true }) {
  const pending = new Map();
  let disposed = false;
  function cancel(session) {
    const ticket = pending.get(session.id);
    if (ticket?.session !== session) return;
    clearTimeout(ticket.timer);
    pending.delete(session.id);
  }
  ctx.effect?.(() => () => {
    disposed = true;
    for (const { session } of pending.values()) cancel(session);
  });
  const agentOf = id => { try { return ctx.get?.('agents')?.get?.(id); } catch { return undefined; } };

  // Resume, edit and turn/end share one ticket. A new turn or disposal also invalidates
  // an explicit resume that is still awaiting the host's message factory.
  function replace(session, lead) {
    const prior = pending.get(session.id);
    if (prior) cancel(prior.session);
    const ticket = { session, lead };
    pending.set(session.id, ticket);
    return ticket;
  }
  function schedule(ticket) {
    ticket.waitingFor = undefined;
    ticket.timer = setTimeout(() => {
      ticket.timer = undefined;
      maybeContinue(ticket.session, ticket)
        .catch(error => ctx.logger?.warn?.('Deep PTC: the next round did not start (%s)', error?.message ?? error));
    }, IDLE_MS);
    ticket.timer.unref?.();
  }
  // DSH normally wakes the parent itself. For caller-delivered results there is
  // no such notice. Recheck only an already waiting parent after the grace period.
  function childEnded(id) {
    if (!id) return;
    for (const ticket of pending.values()) if (ticket.waitingFor === id) schedule(ticket);
  }
  async function maybeContinue(session, ticket, lead) {
    if (disposed || (ticket && pending.get(session.id) !== ticket)) return false;
    ticket ??= replace(session, lead);
    try {
      return await attempt(session, ticket);
    } finally {
      if (pending.get(session.id) === ticket && !ticket.waitingFor && !ticket.timer) cancel(session);
    }
  }
  async function attempt(session, ticket) {
    if (!enabled() || !applies(session)) return false;
    const agent = agentOf(session.id);
    if (!agent || (agent.session && agent.session !== session) || agent.status === 'running' || agent.inbox?.hasPending) return false;
    const state = read(session);
    if (ticket.agent && (ticket.agent !== agent || ticket.rev !== state.rev || ticket.rounds !== state.rounds)) return false;
    if (taskStatus(state) !== 'confirmed' || state.editing || state.paused || state.hold || blocked(session)) return false;
    const cap = capOf(session);
    if (state.rounds >= cap) return false;
    const defer = () => {
      ticket.waitingFor = runningChild(ctx, session);
      if (!ticket.waitingFor) return false;
      Object.assign(ticket, { agent, rev: state.rev, rounds: state.rounds });
      return true;
    };
    if (defer()) return false;
    const message = await noticeMessage(CHANNELS.continue, roundText(state, cap, sleeping(session), ticket.lead), `继续 · 第 ${state.rounds + 1} 轮`);
    // Building a host message can load modules. A new turn, a hold or an answer may have come meanwhile.
    if (disposed || pending.get(session.id) !== ticket) return false;
    const current = read(session);
    if (!enabled() || !applies(session) || agentOf(session.id) !== agent || agent.status === 'running'
      || agent.inbox?.hasPending || blocked(session) || current.editing || current.paused || current.hold || taskStatus(current) !== 'confirmed'
      || current.rounds !== state.rounds || current.rev !== state.rev || current.rounds >= capOf(session) || defer()) return false;
    if (typeof agent.followup === 'function') agent.followup(message);
    else if (typeof agent.steer === 'function') agent.steer(message);
    else return false;
    return true;
  }

  ctx.on('subagent/end', info => childEnded(info?.id), { global: true });
  ctx.on('session/disposed', session => { cancel(session); childEnded(session.id); });
  ctx.on('session/event', (session, event) => {
    if (disposed || !session || !['turn/start', 'turn/end'].includes(event?.type)) return;
    if (event.type === 'turn/end') childEnded(session.id);
    if (event.type === 'turn/start' || ENDED_BADLY.has(event.data?.reason?.kind)) return cancel(session);
    const current = agentOf(session.id);
    if (current?.session && current.session !== session) return;
    schedule(replace(session));
  });
  return { maybeContinue };
}
