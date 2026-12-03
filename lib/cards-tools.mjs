// The ui_card tool and the pieces question cards share with it: posting a card version, grouping
// display cards, the DSH Go view and waiting for a choice.
// Split from lib/cards-context.mjs, which still exports cardGroup, waitForChoice and reviewQuestions.
import { REPORT_TO_PARENT } from './subagent-interaction.mjs';
import { userIsElsewhere } from './subagent-direct.mjs';
import { blockSchema, ICONS, TONES } from './card-blocks.mjs';
import { CARD_SIZES, CARD_TOOL, MAX_ID, readCardInput, DISMISSED, OPEN, STOPPING } from './cards.mjs';
import { QUESTION_KIND, QUESTION_TYPES } from './card-questions.mjs';
import { cardsDigest, latestOf, records } from './card-state.mjs';
import { cardView } from './card-text.mjs';
import { hostLanguage } from './decisions.mjs';
import { noteMobileView } from './mobile-view.mjs';

export const cardId = (args, fallback) => typeof args.id === 'string' && args.id.trim() !== '' ? args.id.trim().slice(0, MAX_ID) : fallback;

// Post one version and return what the model needs to follow up. The fold runs as the record is
// appended, so the new state is read back rather than predicted.
export async function post(store, session, id, body, group, series) {
  const before = store.read(session);
  await store.append(session, { ...records.show(before, id, body), ...(group ? { group } : {}), ...(series ? { series } : {}) });
  const state = store.read(session);
  const version = latestOf(state, id);
  if (version === undefined || version.rev <= before.seq) throw new Error('The card could not be stored');
  return { state, version };
}

/**
 * The chat node a new card joins. Display cards posted back to back in one turn, with no reply text
 * between them, share the previous card's node, so the grid can pair them even when the model posted
 * them from separate calls. Interactive and question cards keep their own node at their own place.
 */
export function cardGroup(state, card, fallback) {
  const display = card.kind !== QUESTION_KIND && !card.actions?.length;
  const prev = state.versions.at(-1);
  if (!display || prev === undefined || prev.turn !== state.turn) return fallback;
  if (prev.kind === QUESTION_KIND || prev.review || prev.actions?.length || prev.phase === DISMISSED) return fallback;
  if (!Number.isSafeInteger(prev.posted) || (state.textSeq ?? -1) > prev.posted) return fallback;
  return prev.anchor ?? fallback;
}

// DSH Go shows the card, as it stands when the call's result is written, as a native tool card.
export function noteCard(store, exec, session, version) {
  noteMobileView(exec, 'card:' + version.id, () => {
    const now = store.read(session).versions.find(row => row.id === version.id && row.rev === version.rev);
    return now && cardView(now, hostLanguage());
  });
}

// The ui_card tool definition. Its description is short on purpose: the layouts live in the skill.
export function waitForChoice(store, exec, version, session = exec.agent.session) {
  // The key names the card the conversation view must report drawing before the wait may be unbounded
  // (lib/card-wait.mjs); without it a card that never renders would hang the turn (#69).
  const key = version.series ? 'batch:' + version.series : 'card:' + version.id + ':' + version.rev;
  store.waits?.add(exec, () => {
    const state = store.read(session);
    const current = version.series ? state.versions.findLast(row => row.series === version.series) : latestOf(state, version.id);
    return store.enabled(version.review) && current && (version.series || current.rev === version.rev)
      && (current.phase === STOPPING || (current.phase === OPEN && !current.result));
  }, key);
}

export function cardToolDefinition(store) {
  return {
    name: CARD_TOOL,
    // Deep PTC's own tool: its full schema stays in the run_code SDK instead of the compact catalog.
    resident: true,
    description: 'Post or update a card in the conversation: a header, up to 6 blocks (display: stats, rows, progress, bars, line, donut, steps, table, tags, text, callout; interactive: choice, field), a note and up to 4 buttons that run on the host and/or send the user\'s choice back to you. Cards stay in the chat history; showing the same id again posts its new state. Load the deep-ptc-cards skill for rules and sample layouts. To ask the user a question use ask_user instead.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['show', 'remove'], description: 'show posts a card (a new version for an existing id); remove closes one by id.' },
      id: { type: 'string', description: 'Stable id; reuse it to post the same card\'s new state.' },
      title: { type: 'string', description: 'Card title.' },
      subtitle: { type: 'string', description: 'One line under the title.' },
      icon: { type: 'string', enum: ICONS },
      size: { type: 'string', enum: CARD_SIZES, description: 'Width in the card grid: full (default), half or third. Pair related compact cards side by side.' },
      tone: { type: 'string', enum: TONES, description: 'Overall state of the card.' },
      blocks: { type: 'array', items: blockSchema(), description: 'Card body, top to bottom.' },
      lines: { type: 'array', description: 'Shorthand for a leading rows block.', items: { type: 'object', additionalProperties: false,
        properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'] } },
      note: { type: 'string', description: 'Footnote, up to 400 characters.' },
      actions: { type: 'array', description: 'Up to 4 buttons. Each needs run, reply or both.', items: {
        type: 'object', additionalProperties: false, required: ['label'], properties: {
          id: { type: 'string', description: 'Stable button id.' },
          label: { type: 'string', description: 'Verb label, e.g. 推迟 10 分钟.' },
          style: { type: 'string', enum: ['primary', 'default', 'danger'] },
          run: { type: 'object', additionalProperties: false, description: 'Runs on the host when pressed.', properties: {
            command: { type: 'string', description: 'Run through the conversation’s active Harness shell tool and permissions. The foreground wait is at most 30 s. {name} is replaced by that choice/field value.' },
            schedules: { type: 'array', items: { type: 'string' }, description: 'Scheduled task ids to delete.' },
          } },
          reply: { oneOf: [{ type: 'boolean' }, { type: 'string' }], description: 'Send the choice back to you as the user\'s message: true for a default summary, or a template with {name} placeholders.' },
          keep: { type: 'boolean', description: 'Deprecated and ignored: every button settles the card after one press. Post a new card when the action may be needed again.' },
        } } },
      stop: { type: 'object', additionalProperties: false, description: 'Legacy single button; prefer actions.',
        properties: { label: { type: 'string' }, command: { type: 'string' }, schedules: { type: 'array', items: { type: 'string' } } } },
    } },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const session = exec.agent?.session;
      if (!session) throw new Error('No active conversation');
      if (userIsElsewhere(session)) throw new Error(REPORT_TO_PARENT);
      if (args.action === 'remove') {
        const state = store.read(session);
        const version = latestOf(state, typeof args.id === 'string' ? args.id : '');
        if (version === undefined) throw new Error('Unknown card id');
        await store.append(session, records.dismiss(version));
        return { removed: version.id, cards: cardsDigest(store.read(session)) };
      }
      const parsed = readCardInput(args);
      if (parsed.issues !== undefined) throw new Error(parsed.issues.join('; '));
      const before = store.read(session);
      const { state, version } = await post(store, session, cardId(args, `card-${before.seq + 1}`), parsed.card, cardGroup(before, parsed.card, exec.rootCallId));
      // An interactive card asks for the user's decision: wait for it. A display card does not.
      const asks = !!version.actions?.length;
      noteCard(store, exec, session, version);
      if (asks) waitForChoice(store, exec, version);
      return { id: version.id, rev: version.rev, turn: version.turn, phase: version.phase, shown: 'the user sees this card now',
        next: asks ? 'The turn waits here for the user choice. Read their decision before continuing.'
          : 'A display card: continue your work.',
        cards: cardsDigest(state) };
    },
  };
}

export const reviewQuestions = { type: 'array', description: 'One or more questions, with no upper limit.', items: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
        id: { type: 'string', description: 'Short id, e.g. plan.' },
        prompt: { type: 'string', description: 'The question.' },
        type: { type: 'string', enum: QUESTION_TYPES, description: 'single (default with options), multi, or text (default without options).' },
        options: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label'], properties: {
          value: { type: 'string' }, label: { type: 'string' }, hint: { type: 'string', description: 'Why or when to pick it.' } } } },
        recommended: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Option value to preselect; a list for multi.' },
        placeholder: { type: 'string', description: 'text questions: example answer.' },
        optional: { type: 'boolean', description: 'The user may leave it blank.' },
      } } };
