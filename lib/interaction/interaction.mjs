// The interaction core, wired together: the ledger every card kind lives in, the gate before every
// model step, the queue for Deep PTC's own notices, and "the user wrote instead of answering".
//
// Only two things are a valid user interaction while something waits: an answer on a card, or the
// user's own chat message. Everything else (mode switches, jobs, reports, reminders, continuation
// rounds) arrives but waits behind them (lib/interaction/gate.mjs, outbox.mjs).

import { gated } from '../core/gate.mjs';
import { bindRuntime, sessionRecords, startLayer } from '../core/layer.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { isSubagentSession } from './subagent-interaction.mjs';
import { awaitingUser, install as installLedger } from './ledger.mjs';
import { installGate } from './gate.mjs';
import { isBusy } from './busy.mjs';
import { isHeld, readExecution } from '../tasks/execution-control.mjs';
import { createOutbox, outboxRuntime } from './outbox.mjs';
import { parentRuntime } from './parent-questions.mjs';
import { installUnanswered } from './unanswered.mjs';
import { CARD_KIND } from './bodies.mjs';
import { QUESTION_KIND } from '../cards/card-questions.mjs';
import { TASK_ADJUST, TASK_ASK, TASK_CONFIRM } from '../tasks/task-bodies.mjs';
import { SLEEP_CONFIRM } from '../sleep/sleep-body.mjs';
import { registerCardHandlers } from '../cards/card-handlers.mjs';
import { cardToolDefinition } from '../cards/card-tools.mjs';
import { CARD_EXAMPLES_REGISTRATION, CARD_SKILL_REGISTRATION } from '../cards/card-skill.mjs';

export const name = 'deep-ptc-interaction';

/** The feature (lib/core/features.mjs) each card kind belongs to. */
export const FEATURE_OF_KIND = Object.freeze({
  [CARD_KIND]: 'conversationCards',
  [QUESTION_KIND]: 'questionCards',
  [TASK_ASK]: 'taskSystem',
  [TASK_CONFIRM]: 'taskSystem',
  [TASK_ADJUST]: 'taskSystem',
  [SLEEP_CONFIRM]: 'deepSleep',
});

const GUIDANCE = 'Proactively use ui_card during the conversation, and write progress messages as well as the final answer in the user’s language. Show measured results with a display card; each block uses the type field, e.g. {type:"bars",items:[{label:"v1",value:48}]}. A display card does not wait: post it and keep working. A card with buttons, and every question card, waits for the user: the call returns at once, and the conversation continues only with their answer or their next message. Post such a card as the last thing in its run_code program; nothing that changes files or runs commands may run while it waits. Never ask the same question again in plain text. Cards stay in the conversation: re-show a card with the same id to post its new state; only the newest version takes clicks. Lay cards out like a dashboard, not a list: post related compact cards together (a status and its control, results and coverage, two options) so they share a row; keep one idea per card; reserve full-width cards for tables, long charts and dense content. Leave size unset to let the layout pair cards; set half or third only for an intended row. There is no limit on cards or questions: post as many as the work needs, one idea per card. When you show a result the user may act on (which fix to apply, what to keep, what to run next), give the card buttons instead of asking in prose.';

/** Conversations the interaction rules cover: the user's own Deep PTC conversations. */
export const covers = (ctx, session) => !isSubagentSession(session) && isDeepPtcSession(ctx, session);

/**
 * @param options - `{ features, watch }`: the feature tree (lib/core/features.mjs) and the settings
 *   change subscription.
 * @returns the outbox, for layers that notify the model.
 */
export function applyInteraction(ctx, { features, watch }) {
  const enabled = kind => features.effective(FEATURE_OF_KIND[kind] ?? 'conversationCards');
  // The gate and "wrote instead of answering" cover subagents too: a card waits there the same way,
  // whether it asks the user or the parent (lib/interaction/parent-questions.mjs).
  const applies = session => isDeepPtcSession(ctx, session);
  const awaiting = session => awaitingUser(session);
  const outbox = createOutbox({ awaiting: session => awaiting(session) || isHeld(session) });
  ctx.on('session/disposed', session => outbox.forget(session.id));
  bindRuntime(ctx, outboxRuntime, { notify: outbox.notify });
  // Profile-level host context for subagent-to-parent question cards: never bound on a per-preset row,
  // whose disposal would clear the handle for every other open conversation.
  bindRuntime(ctx, parentRuntime, { ctx });
  installGate(ctx, { awaiting, busy: session => isBusy(session), held: session => readExecution(session).state === 'paused', applies, outbox });
  installUnanswered(ctx, { applies });
  ctx.effect(() => registerCardHandlers(), 'Deep PTC: card handlers');

  // The ledger and its command start once the host has them; a failure turns off the cards only.
  const ledger = startLayer(ctx, { name: 'deep-ptc-ledger', inject: ['commands', 'sessionProjections', 'tools'], apply: async child => {
    await installLedger(child, sessionRecords, { enabled });
    // The settings switch removes the tool, so the model never sees a card tool it may not use.
    gated(child, () => enabled(CARD_KIND), watch, () => child.tools.register(cardToolDefinition()), 'Deep PTC: card tool');
  } }, 'Deep PTC: conversation cards are off (%s)');
  // The skill is guidance only: without a skill service the cards still work.
  const skill = startLayer(ctx, { name: 'deep-ptc-cards-skill', inject: ['skills'], apply: child => {
    for (const registration of [CARD_SKILL_REGISTRATION, CARD_EXAMPLES_REGISTRATION]) {
      gated(child, () => enabled(CARD_KIND), watch, () => child.skills.register(registration), registration.name);
    }
  } }, 'Deep PTC: the card skill is off (%s)');
  const guidance = startLayer(ctx, { name: 'deep-ptc-conversation-card-guidance', inject: ['systemPrompt'], apply: child =>
    gated(child, () => enabled(CARD_KIND), watch, () => child.systemPrompt.section({
      name: 'deep-ptc:conversation-cards', order: 10197,
      text: ({ agent }) => agent?.session && covers(ctx, agent.session) ? GUIDANCE : '',
    }), 'Deep PTC: conversation card guidance') }, 'Deep PTC: conversation card guidance unavailable (%s)');
  return { outbox, ready: Promise.all([ledger, skill, guidance]) };
}
