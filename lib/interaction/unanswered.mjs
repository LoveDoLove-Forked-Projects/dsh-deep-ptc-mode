// A user who writes in the chat instead of answering a card ends that card: it is settled as
// unanswered and can no longer be acted on. The message itself carries what the user wants, so the
// model re-asks from it instead of treating the old card as answered (2.7.8).
//
// Every card kind settles through the one card command (via=message), so each kind's own handler runs;
// outside waiting sources (project proposals) settle through their own hook.

import { isUserChat } from './sources.mjs';
import { CARD_COMMAND, ledgerRuntime, waitingCards } from './ledger.mjs';

const appended = event => event?.type === 'user/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append');

/**
 * @param options - `{ applies(session) }`: whether this conversation is one the cards cover.
 */
export function installUnanswered(ctx, { applies }) {
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (!appended(event) || !isUserChat(event.data) || !session) return;
    let covered = false;
    try { covered = applies(session); } catch { covered = false; }
    if (!covered) return;
    // The session's append guard is still held while session/event callbacks run.
    queueMicrotask(() => { void settle(ctx, session).catch(error => warn(ctx, error)); });
  }));
}

export async function settle(ctx, session, runtime = ledgerRuntime) {
  const agent = service(ctx, 'agents')?.get?.(session.id);
  const commands = service(ctx, 'commands');
  if (agent === undefined || typeof commands?.execute !== 'function') return;
  for (const card of waitingCards(session, runtime)) {
    const line = '/' + CARD_COMMAND + ' ' + JSON.stringify({ id: card.id, rev: card.rev, action: 'unanswer', sessionId: session.id, via: 'message' });
    try { await commands.execute(agent, line, [], new AbortController().signal); } catch (error) { warn(ctx, error); }
  }
  for (const source of runtime.sources) {
    try { await source.unanswer?.(ctx, agent, session); } catch (error) { warn(ctx, error); }
  }
}

function service(ctx, name) {
  try { return ctx.get?.(name); } catch { return undefined; }
}

function warn(ctx, error) {
  try { ctx.logger?.warn?.('Deep PTC: a card the user wrote past was not settled (%s)', error?.message ?? error); } catch { /* no logger */ }
}
