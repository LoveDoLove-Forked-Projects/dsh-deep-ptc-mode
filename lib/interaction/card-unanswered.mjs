// A user who writes in the chat instead of answering a card ends that card: it is settled as
// unanswered and can no longer be acted on. The message itself is the supplement ("other" plus a
// note), so the model re-asks from it instead of treating the old card as answered.
//
// One rule, one listener. Each card system keeps its own state and settles through its own command,
// so this file holds no card data: it only decides which cards a real user message wrote past.
// A rule of its own file: after a live update the previous version's modules may still be in memory
// (scripts/check-live-update.mjs), so new names never join an existing file.

import { cardsRuntime } from '../cards/cards-context.mjs';
import { cardsDigest } from './card-state.mjs';
import { briefRuntime } from '../tasks/brief-context.mjs';
import { humanMessage, isRecord, needsApproval } from '../tasks/brief-state.mjs';
import { projectRuntime } from '../project/project-context.mjs';
import { isSubagentSession } from './subagent-interaction.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';

const CARD_COMMAND = 'deep-ptc-card-act';
const BRIEF_COMMAND = 'deep-ptc-brief';
const PROJECT_COMMAND = 'deep-ptc-project';

/** Settle every card a real user message wrote past; the card systems do the settling. */
export function installCardUnanswered(ctx) {
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (!humanMessage(event) || !session || isSubagentSession(session) || !isDeepPtcSession(ctx, session)) return;
    // The session's append guard is still held while session/event callbacks run.
    queueMicrotask(() => { void settle(ctx, session).catch(error => warn(ctx, error)); });
  }));
}

async function settle(ctx, session) {
  const agent = agentOf(ctx, session.id);
  const commands = service(ctx, 'commands');
  if (agent === undefined || typeof commands?.execute !== 'function') return;
  const run = async line => {
    try { await commands.execute(agent, line, [], new AbortController().signal); }
    catch (error) { warn(ctx, error); }
  };
  // Conversation cards: every latest version still open and interactive.
  for (const card of openCards(session)) {
    await run('/' + CARD_COMMAND + ' ' + JSON.stringify({ id: card.id, rev: card.rev, action: 'unanswer', sessionId: session.id, via: 'message' }));
  }
  // The task brief: a waiting change card or a waiting review; the command reads its own state.
  const brief = briefRuntime.api?.read?.(session);
  if (brief !== undefined && (isRecord(brief.proposal) || needsApproval(brief))) {
    await run('/' + BRIEF_COMMAND + ' ' + JSON.stringify({ op: 'unanswer', rev: brief.rev }));
  }
  // Project proposals this conversation is waiting on; proposals of other conversations stay.
  const project = projectRuntime.api?.stateOf?.(session);
  const waiting = (Array.isArray(project?.proposals) ? project.proposals : [])
    .filter(row => row.session === session.id || row.chat === session.id);
  for (const proposal of waiting) {
    await run('/' + PROJECT_COMMAND + ' ' + JSON.stringify({ op: 'unanswer', proposal: proposal.id }));
  }
}

function openCards(session) {
  const store = cardsRuntime.store;
  if (store === undefined) return [];
  return cardsDigest(store.read(session)).filter(card => card.interactive).map(card => ({ id: card.id, rev: card.rev }));
}

function agentOf(ctx, id) {
  try { return service(ctx, 'agents')?.get?.(id); } catch { return undefined; }
}

function service(ctx, name) {
  try { return ctx.get?.(name); } catch { return undefined; }
}

function warn(ctx, error) {
  try { ctx.logger?.warn?.('Deep PTC: a card the user wrote past was not settled (%s)', error?.message ?? error); } catch { /* no logger */ }
}
