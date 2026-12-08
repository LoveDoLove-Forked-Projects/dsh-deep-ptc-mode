// Runtime for conversation cards and question cards.
//
// Cards are plugin state: a session projection folds the card records (lib/card-state.mjs), a host
// command applies a button, an answer or a close, and two tools let the model post cards:
//   ui_card   display and interactive cards (profile-wide, gated by the settings switch);
//   ask_user  question cards, the replacement for the host's blocking question box (a Deep PTC
//             preset row, lib/question-tool.mjs, so other modes keep their own question tool).
//
//   card-blocks.mjs  block vocabulary and readers     cards.mjs          card bodies and buttons
//   card-questions   question bodies and answers      card-state.mjs     records, versions, archives
//   card-runner.mjs  button command via the shell     card-skill.mjs     skill text

import { gated } from '../core/gate.mjs';
import { isSubagentSession, REPORT_TO_PARENT } from '../interaction/subagent-interaction.mjs';
import { directRuntime, userIsElsewhere } from '../interaction/subagent-direct.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { bindRuntime, registerProjection, sessionRecords, startLayer } from '../core/layer.mjs';
import { CARD_EXAMPLES_REGISTRATION, CARD_SKILL_REGISTRATION } from './card-skill.mjs';
import { CARD_COMMAND, CARDS_KEY } from './cards.mjs';
import { readQuestionInput } from './card-questions.mjs';
import { CARDS_EVENT, blankCards, foldCardsState, parseCardsState } from '../interaction/card-state.mjs';
import { act, DELIVERED } from './cards-command.mjs';
import { cardId, post, noteCard, waitForChoice, cardToolDefinition, reviewQuestions, cardGroup } from './cards-tools.mjs';

// The card command lives in cards-command and the ui_card tool in cards-tools; the names this file
// exported before the split are still exported here (sessionRecords: the record writer tests inject).
export { DELIVERED, cardGroup, waitForChoice, reviewQuestions, sessionRecords };

export const name = 'deep-ptc-cards';

export const QUESTION_TOOL = 'ask_user';
// Optional layer: a missing service disables the cards rather than the preset.
export const inject = [];
const REQUIRED = ['commands', 'sessionProjections', 'tools'];

const GUIDANCE = 'Proactively use ui_card during the conversation, and write progress messages as well as the final answer in the user’s language. Show measured results with a display card; each block uses the type field, e.g. {type:"bars",items:[{label:"v1",value:48}]}. Use task_brief update or project_cards propose with question and versions for draft approvals. For general questions and missing information call ask_user: it posts a question card and returns at once. The current turn waits at the tool boundary for the decision. Never ask the same question again in plain text. Post each question or interactive card in its own run_code call before doing work that depends on it. A display card does not wait: post it and keep working. Cards stay in the conversation: re-show a card with the same id to post its new state; only the newest version takes clicks; outstanding decisions survive an interrupted turn. Lay cards out like a dashboard, not a list: post related compact cards together (a status and its control, results and coverage, two options) so they share a row; keep one idea per card; reserve full-width cards for tables, long charts and dense content. Leave size unset to let the layout pair cards; set half or third only for an intended row. Ask project setup questions in the main chat. There is no limit on cards or questions: post as many as the work needs, one idea per card. When you show a result the user may act on (which fix to apply, what to keep, what to run next), give the card buttons instead of asking in prose.';

/**
 * @param options - `{ enabled, watch }`: the setting getter and change subscription.
 */
export function apply(ctx, options = {}) {
  // Each layer starts once its own services exist; the caller never holds the boot for them.
  const cards = startLayer(ctx, { name: 'deep-ptc-cards-layer', inject: REQUIRED, apply: child => install(child, sessionRecords, options) },
    'Deep PTC: conversation cards are off (%s)');
  // The skill is guidance only: without a skill service the cards still work.
  const skill = startLayer(ctx, { name: 'deep-ptc-cards-skill', inject: ['skills'], apply: child => {
    for (const registration of [CARD_SKILL_REGISTRATION, CARD_EXAMPLES_REGISTRATION]) {
      gated(child, options.enabled, options.watch, () => child.skills.register(registration), registration.name);
    }
  } }, 'Deep PTC: the card skill is off (%s)');
  const guidance = startLayer(ctx, { name: 'deep-ptc-conversation-card-guidance', inject: ['systemPrompt'], apply: child =>
    gated(child, options.enabled, options.watch, () => child.systemPrompt.section({
      name: 'deep-ptc:conversation-cards', order: 10197,
      text: ({ agent }) => isDeepPtcSession(ctx, agent?.session) && !isSubagentSession(agent.session) ? GUIDANCE : '',
    }), 'Deep PTC: conversation card guidance') }, 'Deep PTC: conversation card guidance unavailable (%s)');
  return Promise.all([cards, skill, guidance]);
}

/**
 * The runtime the question tool's preset row uses; set once the profile-level layer is installed.
 * `sleep` is deep sleep mode's hook into the two card kinds it owns: a confirmation card's answer
 * starts the unattended run, and closing it settles nothing.
 */
export const cardsRuntime = { store: undefined, enabled: () => true, sleep: undefined };

export async function clarifyReview(review, args, exec) {
  const session = exec.agent.session;
  if (isSubagentSession(session)) throw new Error(REPORT_TO_PARENT);
  const store = cardsRuntime.store;
  if (!store) throw new Error('Question cards are not ready');
  const parsed = readQuestionInput({ title: args.title || args.questions?.[0]?.prompt, subtitle: args.reason, questions: args.questions, review });
  if (parsed.issues) throw new Error(parsed.issues.join('; '));
  const id = review + '-' + (store.read(session).seq + 1);
  const { version } = await post(store, session, id, parsed.card, undefined, id);
  noteCard(store, exec, session, version);
  waitForChoice(store, exec, version, session);
  return { id: version.id, status: 'Awaiting clarification. Use the user’s answer to prepare the draft for review.' };
}

/** The ask_user tool, bound to the shared runtime at call time (lib/question-tool.mjs registers it). */
export function questionToolDefinition(runtime = cardsRuntime) {
  return {
    name: QUESTION_TOOL,
    resident: true,
    description: 'Ask the user: post a question card in the chat and show it immediately. Any number of questions; each is a single choice, a multiple choice or a short text answer, with an optional recommended option. The turn resumes with their answers. The card stays in the chat history with the answers.',
    parameters: { type: 'object', additionalProperties: false, required: ['title', 'questions'], properties: {
      id: { type: 'string', description: 'Optional stable id.' },
      title: { type: 'string', description: 'The decision being asked, e.g. 选择部署方案.' },
      subtitle: { type: 'string', description: 'One line of context: why you ask, what depends on it.' },
      questions: reviewQuestions,
    } },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const store = runtime.store;
      if (store === undefined) throw new Error('Question cards are not ready yet; try again in a moment');
      if (!runtime.enabled()) throw new Error('Conversation cards are turned off in settings');
      const session = exec.agent?.session;
      if (!session) throw new Error('No active conversation');
      if (userIsElsewhere(session)) throw new Error(REPORT_TO_PARENT);
      const parsed = readQuestionInput(args);
      if (parsed.issues !== undefined) throw new Error(parsed.issues.join('; '));
      const { version } = await post(store, session, cardId(args, `question-${store.read(session).seq + 1}`), parsed.card, exec.rootCallId);
      noteCard(store, exec, session, version);
      waitForChoice(store, exec, version);
      return { id: version.id, rev: version.rev, status: 'posted, waiting for the user',
        next: 'The user sees the card now. The turn waits for the answers before continuing; do not ask again in plain text.' };
    },
  };
}

export async function install(ctx, records_ = sessionRecords, options = {}) {
  const appendPluginRecord = await records_();
  const schema = { parse: parseCardsState };
  const projection = await registerProjection(ctx, { key: CARDS_KEY, stateVersion: 6,
    stateSchema: schema, init: (header, inherited) => ({ ...blankCards(), ...(isSubagentSession({ header }) ? { delegated: true, own: Number(inherited ?? 0) } : {}) }), apply: foldCardsState,
    wire: { viewSchema: schema, view: state => state, summary: false } });
  const store = {
    waits: options.waits, enabled: review => review ? options.reviewEnabled?.(review) !== false : options.enabled?.() !== false,
    read: session => projection.stateOf(session) ?? blankCards(),
    append: (session, record) => appendPluginRecord(session, CARDS_EVENT, record),
  };
  const enabled = () => options.enabled?.() !== false;
  cardsRuntime.enabled = enabled;
  bindRuntime(ctx, directRuntime, { read: store.read });
  bindRuntime(ctx, cardsRuntime, { store });

  ctx.commands.register({ name: CARD_COMMAND, recordInput: false,
    description: '处理对话卡片上的一个操作 / Apply one action to a conversation card',
    handler: request => {
      if (!options.waits) return act(ctx, request, store, enabled, () => cardsRuntime.sleep);
      const finish = options.waits.delivering(request.agent?.session?.id);
      return Promise.resolve().then(() => act(ctx, request, store, enabled, () => cardsRuntime.sleep)).finally(finish);
    } });

  // The settings switch removes the tool, so the model never sees a card tool it may not use.
  gated(ctx, enabled, options.watch, () => ctx.tools.register(cardToolDefinition(store)), 'Deep PTC: card tool');
}

