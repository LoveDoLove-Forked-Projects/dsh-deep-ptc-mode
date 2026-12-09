// Continuation: a confirmed task keeps running by itself, in normal mode and in deep sleep alike.
//
// After a turn ends, the next round starts with a [Deep PTC · continue] notice when all of these hold:
//   - the turn ended normally (not stopped by the user, not an error);
//   - the conversation is idle (nothing queued that opens the next turn anyway);
//   - the task card is confirmed (the user has not written since) and not closed;
//   - nothing waits for the user (no card, no project proposal) and no long operation runs;
//   - the round cap is not reached, and the user did not stop the run.
// The difference between the modes is in what the model does with a new question: in normal mode it
// asks (and the conversation waits), in deep sleep it decides within the card (lib/sleep).
// Subagents continue their confirmed card too (decision 21); deep sleep never covers them, so their
// rounds always ask when something new is unclear (their parent, or the user they are talking to).

import { CHANNELS, noticeMessage } from '../interaction/sources.mjs';
import { currentVersion, openChecks, taskStatus } from './task-state.mjs';

export const DEFAULT_CAP = 256;
// A queued message or a finished job opens the next turn on its own: wait a moment before deciding.
const IDLE_MS = 700;

const ENDED_BADLY = new Set(['aborted', 'error']);

function roundText(state, cap, sleeping) {
  const version = currentVersion(state);
  const open = openChecks(state).map(item => item.id);
  return [`Round ${state.rounds + 1}/${cap}. Task card v${version.v} is confirmed and not finished.`,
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
  const timers = new Set();
  ctx.effect?.(() => () => { for (const timer of timers) clearTimeout(timer); timers.clear(); });
  const agentOf = id => { try { return ctx.get?.('agents')?.get?.(id); } catch { return undefined; } };

  async function maybeContinue(session) {
    if (!enabled() || !applies(session)) return;
    const agent = agentOf(session.id);
    if (agent === undefined || agent.status === 'running' || agent.inbox?.hasPending) return;
    const state = read(session);
    if (taskStatus(state) !== 'confirmed' || state.paused || blocked(session)) return;
    const cap = capOf(session);
    if (state.rounds >= cap) return;
    const message = await noticeMessage(CHANNELS.continue, roundText(state, cap, sleeping(session)), `继续 · 第 ${state.rounds + 1} 轮`);
    if (typeof agent.followup === 'function') agent.followup(message);
    else agent.steer?.(message);
  }

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end' || ENDED_BADLY.has(event.data?.reason?.kind)) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      maybeContinue(session).catch(error => ctx.logger?.warn?.('Deep PTC: the next round did not start (%s)', error?.message ?? error));
    }, IDLE_MS);
    timer.unref?.();
    timers.add(timer);
  });
  return { maybeContinue };
}
