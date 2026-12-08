// What the user does on a conversation card (the deep-ptc-card-act command): press a button, answer,
// close, or stop a running action, and what the model is told about it.
// Split from lib/cards-context.mjs, which still exports DELIVERED.
import { isSubagentSession, REPORT_TO_PARENT } from '../interaction/subagent-interaction.mjs';
import { fillPlaceholders, readValues } from './card-blocks.mjs';
import { runCardCommand } from './card-runner.mjs';
import { MAX_ID, ANSWERED, FAILED, OPEN, STOPPED, STOPPING } from './cards.mjs';
import { QUESTION_KIND, readAnswers } from './card-questions.mjs';
import { archivedReason, latestOf, records } from '../interaction/card-state.mjs';
import { NO_SESSION, answerView, coded, deliver, replyView } from './model-view.mjs';
import { batchCards, briefingView } from './card-batch.mjs';

// Keep the 2.1.0 wire texts: cached clients compare them literally.
// Success texts that tell the client the server already delivered the model's message, so the
// client sends no text reply of its own. Older servers answer with the other texts.
export const DELIVERED = {
  answer: 'Answer sent to the model. / 已把回答发给模型。',
  choice: 'Choice sent to the model. / 已把选择发给模型。',
  action: 'Card action completed and reported to the model. / 卡片操作已完成并告知模型。',
};

function receipt(request, kind) {
  return request.codedReceipt ? coded('delivered:' + kind, DELIVERED[kind]) : DELIVERED[kind];
}

const MAX_REASON = 300;

const ARCHIVED = {
  unknown: 'Unknown card. / 未知的卡片。',
  superseded: 'This card has a newer version. / 这张卡片已有新版本。',
  dismissed: 'This card was closed. / 这张卡片已关闭。',
  'earlier-turn': 'This card belongs to an earlier turn and is archived. / 这张卡片属于之前的对话，已存档。',
  settled: 'This card was already handled. / 这张卡片已处理。',
  unanswered: 'The user wrote in the chat instead of answering this card. / 用户没有操作这张卡片，改在聊天中补充了信息。',
};

/** Apply one card action, answer or close; the card shows its result while the work finishes. */
// `sleep` returns deep sleep mode's hooks (cardsRuntime.sleep) at the moment they are needed.
export function act(ctx, { agent, commandId, rawInput, signal }, store, enabled, sleep = () => undefined) {

  const session = agent?.session;
  if (!session) return { kind: 'error', text: NO_SESSION };
  const request = parseCommand(rawInput);
  if (request === undefined) return { kind: 'error', text: 'Invalid card action. / 无效的卡片操作。' };
  if (request.sessionId !== undefined && request.sessionId !== session.id) {
    return { kind: 'error', text: 'This card belongs to another conversation. / 这张卡属于另一个对话。' };
  }
  // Only the user settles a card: a click on a surface that names itself (chat, tui, notice, mobile),
  // or their chat message (via=message, sent by lib/card-unanswered.mjs). A command from anywhere else
  // is refused and logged, so nothing answers a card on the user's behalf (2.8.1).
  if (request.via === undefined || (request.action === 'unanswer') !== (request.via === 'message')) {
    ctx.logger?.warn?.('Deep PTC: refused a card %s without a user surface (card %s, via %s)', request.action, request.id, request.via ?? 'none');
    return { kind: 'error', text: 'Only the user can settle this card, from the card itself or by writing in the chat. / 只有用户本人能处理这张卡：在卡片上操作，或直接发消息。' };
  }
  const state = store.read(session);
  const version = state.versions.find(row => row.id === request.id && row.rev === request.rev);
  // A fork's copy of its parent's card is answered in the parent's conversation.
  if (isSubagentSession(session) && !(version?.posted >= (state.own ?? 0))) return { kind: 'error', text: REPORT_TO_PARENT };
  if (!store.enabled(version?.review)) return { kind: 'error', text: 'Conversation cards are turned off. / 对话卡片已关闭。' };
  const archived = archivedReason(state, version);
  if (archived !== undefined) {
    if (archived === 'settled' && version.phase === STOPPING) return { kind: 'error', text: 'The action is still running. / 卡片操作仍在进行。' };
    return { kind: 'error', text: ARCHIVED[archived] };
  }
  if (request.action === 'unanswer') {
    store.append(session, records.phase(version, 'unanswered'));
    if (version.sleep === true && typeof sleep()?.dismiss === 'function') {
      sleep().dismiss({ ctx, agent, session, card: version, store });
    }
    return { kind: 'success', text: 'Card marked unanswered. / 卡片已标记为未回答。' };
  }
  if (request.action === 'dismiss') {
    store.append(session, records.dismiss(version));
    // Closing one card of a batch settles the batch once nothing else waits on the user.
    if (version.briefing === true && typeof version.series === 'string') {
      return settleBatch(ctx, agent, session, store, request, version);
    }
    if (version.sleep === true && typeof sleep()?.dismiss === 'function') {
      sleep().dismiss({ ctx, agent, session, card: version, store });
    }
    if (store.waits && (version.kind === QUESTION_KIND || version.actions?.length)) {
      return deliverOr(ctx, agent, { text: 'The user closed card ' + version.id + ' without choosing an action.',
        summary: version.title }, 'Card closed. / 卡片已关闭。', 'Card closed. / 卡片已关闭。');
    }
    return { kind: 'success', text: 'Card closed. / 卡片已关闭。' };
  }
  if (request.action === 'answer') {
    if (version.kind !== QUESTION_KIND) return { kind: 'error', text: 'Not a question card. / 这不是提问卡片。' };
    const question = version.review ? { ...version, questions: version.questions.slice(0, 1) } : version;
    const checked = readAnswers(question, request.answers);
    if (checked.error !== undefined) return { kind: 'error', text: checked.error };
    // A briefing card is one card of a batch: record it, and settle the whole batch only when the
    // last card lands, so the model reads every answer in one message.
    if (version.briefing === true && typeof version.series === 'string') {
      store.append(session, records.phase(version, ANSWERED, { answers: checked.answers, at: Date.now(), ...viaOf(request) }));
      if (typeof sleep()?.briefingAnswered === 'function') {
        sleep().briefingAnswered({ session, card: version, store });
      }
      return settleBatch(ctx, agent, session, store, request, version);
    }
    // The confirmation card: the answer itself starts the unattended run, so the model cannot skip
    // the user's confirmation by calling its tool again.
    if (version.sleep === true && typeof sleep()?.answer === 'function') {
      store.append(session, records.phase(version, ANSWERED, { answers: checked.answers, at: Date.now(), ...viaOf(request) }));
      const settled = sleep().answer({ ctx, agent, session, card: version, answers: checked.answers, via: request.via, store });
      if (settled !== undefined) return deliverOr(ctx, agent, settled, receipt(request, 'answer'), 'Answer recorded. / 已记录回答。');
    }
    const record = records.phase(version, ANSWERED, { answers: checked.answers, at: Date.now(), ...viaOf(request) });
    if (version.review) record.singleAnswer = true;
    const remaining = version.review ? version.questions.slice(1) : [];
    const custom = question.review && question.questions.some(q => checked.answers[q.id]?.custom || (q.type === 'text' && checked.answers[q.id]));
    if (remaining.length && !custom) {
      const series = version.series ?? version.id;
      record.next = { ...records.show(state, series + '-' + (state.seq + 1), { kind: QUESTION_KIND, review: version.review,
        title: remaining[0].prompt, questions: remaining, ...(version.author ? { author: version.author } : {}) }), series };
    }
    const appended = store.append(session, record);
    // The next question takes its number from the state read above. If another card took that number
    // in the meantime, the fold drops it silently: post it again under a fresh number.
    if (record.next) {
      void Promise.resolve(appended).then(() => {
        if (latestOf(store.read(session), record.next.id) !== undefined) return undefined;
        return store.append(session, { ...records.show(store.read(session), record.next.id, record.next.body), series: record.next.series });
      }).catch(error => ctx.logger?.warn?.('Deep PTC: the next review question was not posted (%s)', error?.message));
    }
    const answer = answerView(question, checked.answers);
    if (remaining.length && custom) answer.text += '\nAfter reconfirming the revised proposal, revisit these remaining questions individually: ' + remaining.map(q => q.prompt).join(' / ');

    return deliverOr(ctx, agent, answer, receipt(request, 'answer'), 'Answer recorded. / 已记录回答。');
  }
  const action = (version.actions ?? []).find(row => row.id === request.key);
  if (action === undefined) return { kind: 'error', text: 'Unknown card button. / 未知的卡片按钮。' };
  const checked = readValues(version, request.values);
  if (checked.error !== undefined) return { kind: 'error', text: checked.error };
  const command = action.run?.command === undefined ? undefined : fillPlaceholders(action.run.command, checked.values);
  if (command?.missing !== undefined) return { kind: 'error', text: 'Missing: ' + command.missing.join(', ') + ' / 请先填写：' + command.missing.join('、') };
  const values = Object.keys(checked.values).length > 0 ? { values: checked.values } : {};
  const settled = { action: action.id, ...action.label ? { label: action.label } : {}, ...values, at: Date.now(), ...viaOf(request) };
  // A reply-only button records the choice; the client sends it to the model.
  if (action.run === undefined) {
    store.append(session, records.phase(version, STOPPED, settled));
    if (!action.reply) return { kind: 'success', text: 'Choice recorded. / 已记录选择。' };
    return deliverOr(ctx, agent, replyView(version, action, checked.values), receipt(request, 'choice'), 'Choice recorded. / 已记录选择。');
  }
  store.append(session, records.phase(version, STOPPING, settled));
  return runAction(ctx, { agent, commandId, signal, codedReceipt: request.codedReceipt }, version, action, command?.text, settled, store);
}

/**
 * Settle a question batch. While a card still waits the answer is only recorded, and the receipt says
 * so without letting the client send a text reply; once nothing waits, the whole batch goes to the
 * model as one message.
 */
async function settleBatch(ctx, agent, session, store, request, version) {
  const cards = batchCards(store.read(session), version.series);
  const open = cards.filter(card => card.phase === OPEN && !card.result);
  if (open.length > 0) {
    return { kind: 'success', text: coded('delivered:briefing-part',
      `Answer recorded for card ${version.seriesIndex ?? '?'}/${version.seriesTotal ?? '?'}; ${open.length} of ${cards.length} cards still wait for the user. The answers reach the model together when the last one lands.`) };
  }
  return deliverOr(ctx, agent, briefingView(cards), receipt(request, 'answer'), 'Answers recorded. / 已记录回答。');
}

/** Hand the model's view to the agent; when that is impossible, the client sends its text reply. */
async function deliverOr(ctx, agent, view, delivered, fallback) {
  try {
    if (await deliver(agent, view)) return { kind: 'success', text: delivered };
  } catch (error) {
    ctx.logger.warn('Deep PTC: card message not delivered (%s)', error.message);
  }
  return { kind: 'success', text: fallback };
}

const MAX_SESSION_ID = 200;

/** The surface an answer came from, for the card's settled record; nothing when it was not given. */
const viaOf = request => request.via === undefined ? {} : { via: request.via };

function parseCommand(rawInput) {
  let request;
  try { request = JSON.parse(String(rawInput ?? '')); } catch { return undefined; }
  if (request === null || typeof request !== 'object' || Array.isArray(request)) return undefined;
  const id = typeof request.id === 'string' ? request.id : '';
  if (id === '' || id.length > MAX_ID) return undefined;
  // 2.0.0 clients sent `revision`; the card's version number is the same counter.
  const rev = Number.isSafeInteger(request.rev) ? request.rev : Number.isSafeInteger(request.revision) ? request.revision : undefined;
  if (rev === undefined) return undefined;
  // The conversation the card was answered in is compared whole: cutting it short would turn a long
  // id into a mismatch. `via` (chat, notice, go, tui) is only recorded, so it is trimmed.
  const sessionId = typeof request.sessionId === 'string' && request.sessionId !== '' && request.sessionId.length <= MAX_SESSION_ID ? request.sessionId : undefined;
  const via = typeof request.via === 'string' && request.via !== '' ? request.via.slice(0, 16) : undefined;
  const meta = { ...(sessionId === undefined ? {} : { sessionId }), ...(via === undefined ? {} : { via }) };
  if (request.action === 'dismiss') return { id, rev, ...meta, action: 'dismiss' };
  if (request.action === 'unanswer') return { id, rev, ...meta, action: 'unanswer' };
  if (request.action === 'answer') return { id, rev, ...meta, codedReceipt: request.codedReceipt === true, action: 'answer', answers: request.answers };
  if (request.action !== 'act' || typeof request.key !== 'string' || request.key === '') return undefined;
  return { id, rev, ...meta, codedReceipt: request.codedReceipt === true, action: 'act', key: request.key.slice(0, 24), values: request.values };
}

/** Run the command under host policy before applying any accompanying schedule changes. */
async function runAction(ctx, invocation, version, action, command, settled, store) {
  const session = invocation.agent.session;
  const result = { ...settled, schedules: [] };
  const errors = [];
  if (command !== undefined) {
    try {
      Object.assign(result, await runCardCommand(ctx, { ...invocation, command, description: action.label ?? version.title }));
    } catch (error) {
      result.command = 'failed';
      errors.push('command: ' + reason(error));
      ctx.logger.warn('Deep PTC: card command failed (%s)', error.message);
    }
  }
  const schedule = action.run.schedules === undefined ? undefined : ctx.get('schedule');
  for (const id of errors.length === 0 ? action.run.schedules ?? [] : []) {
    if (invocation.signal?.aborted) { errors.push('Action cancelled / 操作已取消'); break; }
    if (schedule === undefined) {
      errors.push('schedule service unavailable');
      break;
    }
    try {
      await schedule.edit({ id, action: 'delete' }, session.id);
      result.schedules.push(id);
    } catch (error) {
      errors.push('schedule ' + id + ': ' + reason(error));
      ctx.logger.warn('Deep PTC: could not delete schedule %s (%s)', id, error.message);
    }
  }
  if (errors.length > 0) result.errors = errors;
  const phase = errors.length > 0 ? FAILED : STOPPED;
  // Only settle the version this action started on; a newer version owns the card now.
  const current = store.read(session).versions.find(row => row.id === version.id && row.rev === version.rev);
  if (current?.phase === STOPPING) await store.append(session, records.phase(version, phase, result));
  if (action.reply || store.waits) {
    const view = replyView(version, action, settled.values ?? {});
    const outcome = errors.length > 0 ? `failed: ${errors.join(' · ')}` : result.jobId ? `running as background job ${result.jobId}` : 'done';
    view.text += `\noutcome = ${outcome}`;
    let sent = false;
    try { sent = await deliver(invocation.agent, view); } catch (error) { ctx.logger.warn('Deep PTC: card reply not delivered (%s)', error.message); }
    if (sent && errors.length === 0) return { kind: 'success', text: receipt(invocation, 'action') };
  }
  return errors.length > 0 ? { kind: 'error', text: errors.join(' · ') }
    : { kind: 'success', text: result.jobId ? `Background job / 后台任务: ${result.jobId}` : 'Card action completed. / 卡片操作已完成。' };
}

function reason(error) {
  return String(error?.message ?? error).trim().slice(0, MAX_REASON);
}
