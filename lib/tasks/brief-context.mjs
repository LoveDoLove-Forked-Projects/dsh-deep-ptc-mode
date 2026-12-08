// Runtime for the task brief (lib/task-brief.mjs).
//
// - A session projection folds the human user messages and the brief records, so the card, the
//   tool and the prompt read one state, rebuilt from the log after a restart.
// - A protected system prompt section shows the guidance; the current brief and a reminder that
//   nudges the model when a substantive message is left unfiled are runtime parts
//   (lib/context-parts.mjs): their changes are appended, compaction keeps the latest version.
// - The `task_brief` tool (a Deep PTC preset row, lib/brief-tool.mjs) files, reads and completes.
// - The `deep-ptc-brief` command applies the user's decisions and edits from the cards. Answering the
//   last review item condenses the reviewed messages by itself (the button remains for cards from
//   before this behavior); condensing replaces the message's node in the model's history in the
//   request right after the next compaction, when that costs no cached prefix, and the original
//   event stays in the log, so the chat and task_brief source still show it.
// - The card history (`versions`) holds two kinds of rows: a review round, one chat card in which
//   the items of one filing are decided one by one, and a receipt left when a task is completed or
//   given up. Completing records the task in the project cards and empties the brief.

import { gated } from '../core/gate.mjs';
import { bindRuntime, registerProjection, sessionRecords, startLayer } from '../core/layer.mjs';
import { isSubagentSession } from '../interaction/subagent-interaction.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { registerPart } from '../context/context-parts.mjs';
import { blankBrief, BRIEF_GUIDANCE, stateText } from './task-brief.mjs';
import { asksWork } from './brief-work.mjs';
import { BRIEF_KEY, BRIEF_EVENT, BRIEF_COMMAND, BRIEF_TOOL, BRIEF_SOURCE, humanMessage, briefRecord, foldBrief, parseBrief, briefView, parseBriefView, cardAnswerText } from './brief-state.mjs';
import { settleCondensing, completeTask, command } from './brief-command.mjs';
import { toolDefinition } from './brief-tool-definition.mjs';
import { changeText } from './brief-change.mjs';

// The state lives in brief-state, the card command in brief-command and the tool in brief-tool-definition;
// the names this file exported before the split are still exported here.
export { BRIEF_KEY, BRIEF_EVENT, BRIEF_COMMAND, BRIEF_TOOL, BRIEF_SOURCE, cardAnswerText, briefRecord, foldBrief, parseBrief, briefView,
  parseBriefView, settleCondensing, completeTask, command };

const SECTION_NAME = 'deep-ptc:task-brief';
const SECTION_ORDER = 10198;
const REMINDER_ORDER = 124;
const BRIEF_CONTEXT_ORDER = 125;

/** The runtime the preset row's tool uses; set once the profile-level layer is installed. */
export const briefRuntime = { api: undefined };

/**
 * @param options - `{ enabled, watch }`: the setting getter and its change subscription.
 */
export function apply(ctx, options = {}) {
  const enabled = () => { try { return options.enabled?.() !== false; } catch { return true; } };
  const runtime = startLayer(ctx, { name: 'deep-ptc-brief-layer', inject: ['commands', 'sessionProjections'],
    apply: child => install(child, sessionRecords, { ...options, enabled }) }, 'Deep PTC: the task brief is off (%s)');
  const prompt = startLayer(ctx, { name: 'deep-ptc-brief-prompt', inject: ['systemPrompt'], apply: child => {
    gated(child, enabled, options.watch, () => {
      const section = child.systemPrompt.section({ name: SECTION_NAME, order: SECTION_ORDER, interpolate: false,
        text: ({ agent }) => sectionText(ctx, agent) });
      // The brief and its reminder are runtime parts: appended as changes, rearranged at compaction.
      const brief = registerPart(child, { name: 'deep-ptc:task-brief-state', title: 'Task brief', order: BRIEF_CONTEXT_ORDER, required: true, interpolate: false,
        text: ({ agent }) => briefContextText(ctx, agent) });
      const reminder = registerPart(child, { name: 'deep-ptc:task-brief-reminder', title: 'Task brief reminder', order: REMINDER_ORDER,
        text: ({ agent }) => reminderText(ctx, agent) });
      return () => { section?.(); brief?.(); reminder?.(); };
    }, 'Deep PTC: task brief prompt');
  } }, 'Deep PTC: the task brief is not in the prompt (%s)');
  return Promise.all([runtime, prompt]);
}

function stateOf(agent) {
  const api = briefRuntime.api;
  return api === undefined || agent?.session === undefined ? undefined : api.read(agent.session);
}

/** The fixed guidance: the same text on every request, so the system prompt stays cached. */
export function sectionText(ctx, agent) {
  return isDeepPtcSession(ctx, agent?.session) && !isSubagentSession(agent.session) ? BRIEF_GUIDANCE : '';
}

/** The current brief, for the runtime-context snapshot. */
export function briefContextText(ctx, agent) {
  try {
    if (isSubagentSession(agent?.session) || !isDeepPtcSession(ctx, agent?.session)) return '';
    const state = stateOf(agent);
    if (!state) return '';
    return [stateText(state),
      state.revising && ('Revise ' + state.revising.item.id + ' «' + state.revising.item.text + '» and ask again. User feedback: ' + state.revising.feedback),
      state.proposal && ('The user has not answered the change card yet (' + state.proposal.id + '):\n' + changeText(state.proposal)
        + '\nThe brief changes only after they confirm; do not act on the withdrawn task before then.')]
      .filter(Boolean).join('\n');
  } catch (error) {
    ctx.logger?.warn?.('Deep PTC: task brief unreadable (%s)', error.message);
    return '';
  }
}

// Steps since the latest human message, per live session, for the reminder.
const pace = new WeakMap();
export function reminderText(ctx, agent) {
  try {
    const row = pace.get(agent?.session);
    if (row === undefined || isSubagentSession(agent.session) || row.shown >= 2 || !isDeepPtcSession(ctx, agent.session)) return '';
    const state = stateOf(agent);
    const message = state?.messages.find(item => item.ref === row.ref);
    if (message === undefined || !asksWork(message.text) || message.seq <= state.since) return '';
    if (message.skipped?.length || state.items.some(item => item.from === message.ref)) return '';
    row.shown += 1;
    // Step 0 is the last moment before the model's first tool call: the card must exist by then.
    // A one-line task earns this reminder too; only greetings and acknowledgements are ignored.
    const lead = row.steps === 0
      ? "Before your first tool call: the user's latest message " + message.ref + ' is not in the task brief.'
      : "The user's latest message " + message.ref + ' is still not in the task brief.';
    return lead + ' File its goals, constraints and acceptance criteria as individually reviewable task_brief items now (quote their words; mark implicit needs inferred). A one-line task is still a task. A task added mid-way gets its acceptance criteria too, not only the first task. If it truly holds no task content, skip its text instead.';
  } catch { return ''; }
}

// A profile reload can mount the new layer before the previous projection is disposed, and a host
// may refuse a registration while another service is still starting. Retry the registration briefly:
// a transient failure here used to turn the whole task brief off for the rest of the process,
// including every new conversation, until DSH restarted.
const REGISTER_ATTEMPTS = 4;
const REGISTER_BACKOFF_MS = 120;

const registerBriefProjection = (ctx, options) => registerProjection(ctx, { key: BRIEF_KEY, stateVersion: 9, stateSchema: { parse: parseBrief },
  init: header => ({ ...blankBrief(), ...(isSubagentSession({ header }) ? { delegated: true } : {}) }), apply: foldBrief,
  wire: { viewSchema: { parse: parseBriefView }, view: briefView, summary: false } }, {
  attempts: REGISTER_ATTEMPTS,
  backoffMs: Number.isFinite(options.installRetryMs) ? options.installRetryMs : REGISTER_BACKOFF_MS,
  onRetry: (error, attempt, attempts, wait) => ctx.logger?.warn?.('Deep PTC: the task brief projection did not register (attempt %d/%d: %s); retrying in %d ms', attempt, attempts, error.message, wait),
});

export async function install(ctx, records = sessionRecords, options = {}) {
  const appendPluginRecord = await records();
  const projection = await registerBriefProjection(ctx, options);
  const enabled = () => { try { return options.enabled?.() !== false; } catch { return true; } };
  const read = session => projection.stateOf(session) ?? blankBrief();
  const save = (session, brief, feedback, extra) => appendPluginRecord(session, BRIEF_EVENT, briefRecord(brief, feedback, extra));
  const api = { ctx, read, save, enabled, waits: options.waits };
  bindRuntime(ctx, briefRuntime, { api });

  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (humanMessage(event) && Number.isSafeInteger(event.seq)) pace.set(session, { ref: `m${event.seq}`, steps: 0, shown: 0 });
    else if (event?.type === 'assistant/message') { const row = pace.get(session); if (row) row.steps += 1; }
  }));
  // Condensing rewrites a user message in the model's history, so it waits for the request right
  // after a compaction, when the rewrite costs no cached prefix (lib/context-modules.mjs).
  const settle = async ({ session }) => {
    try { if (enabled() && isDeepPtcSession(ctx, session)) await settleCondensing(ctx, api, session); }
    catch (error) { ctx.logger.warn('Deep PTC: condensing failed (%s)', error.message); }
  };
  if (options.modules?.onRebase) ctx.effect(() => options.modules.onRebase(settle));
  ctx.commands.register({ name: BRIEF_COMMAND, recordInput: false,
    description: '编辑本次任务卡 / Edit the task brief',
    handler: async ({ agent, rawInput }) => {
      const finish = options.waits?.delivering(agent?.session?.id);
      try { return await command(api, agent, rawInput); } finally { finish?.(); }
    } });
}


/** The task_brief tool bound to the installed runtime; the preset row (lib/brief-tool.mjs) registers it. */
export function briefToolDefinition(runtime = briefRuntime) {
  return toolDefinition(runtime);
}
