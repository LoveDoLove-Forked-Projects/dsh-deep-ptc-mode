// What the user does to the task brief from its cards (the deep-ptc-brief command): review decisions,
// edits, condensing reviewed messages, and completing or giving up the task, which archives it in the
// project cards.
// Split from lib/brief-context.mjs, which still exports command, completeTask and settleCondensing.
import { randomUUID } from 'node:crypto';
import { importHost } from '../core/host.mjs';
import { sessionRecords } from '../core/layer.mjs';
import { isSubagentSession, REPORT_TO_PARENT } from '../interaction/subagent-interaction.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { projectToolDefinition } from '../project/project-context.mjs';
import { deliver, NO_SESSION, WRONG_MODE } from '../cards/model-view.mjs';
import { activeMessages, applyUserEdit, clip, isPending, stubText, taskTitle } from './task-brief.mjs';
import { BRIEF_SOURCE, REVISION_SOURCE, FEEDBACK_START, pendingItem, needsApproval, condenseReviewed, isRecord } from './brief-state.mjs';
import { applyChange } from './brief-change.mjs';

let messageFactory;

async function createMessage(content, summary) {
  messageFactory ??= importHost('@deepseek-ai/dsh-llm').then(module => module.createUserMessage).catch(() => undefined);
  const create = await messageFactory;
  const source = { kind: BRIEF_SOURCE, form: 'notice', summary };
  return typeof create === 'function' ? create({ content, source }) : { id: randomUUID(), role: 'user', content, source };
}

export { sessionRecords };

/**
 * Apply pending condense and restore marks to the model's history: replace the message's node
 * with its stub, or the stub with the original content. Runs before a model request.
 */
export async function settleCondensing(ctx, api, session) {
  let state = api.read(session);
  if (!state.messages.some(message => message.pending)) return;
  const visible = new Set(Array.isArray(session.surface?.nodes) ? session.surface.nodes : []);
  const messages = [];
  for (const message of state.messages) {
    if (!message.pending) { messages.push(message); continue; }
    const { pending, ...rest } = message;
    try {
      if (pending === 'condense' && !message.condensed && visible.has(message.seq)) {
        const stub = await createMessage([{ type: 'text', text: stubText(state, message) }], `任务卡替身 · ${message.ref}`);
        const event = session.append('user/message', stub, { surfaceOp: { op: 'replace', startSeq: message.seq, endSeq: message.seq }, sourceEventSeqs: [message.seq] });
        messages.push({ ...rest, condensed: true, stubSeq: event.seq });
        continue;
      }
      if (pending === 'restore' && message.condensed && Number.isSafeInteger(message.stubSeq) && visible.has(message.stubSeq)) {
        const original = session.eventAt(message.seq);
        const restored = await createMessage(original.data.content, `原话已恢复 · ${message.ref}`);
        session.append('user/message', restored, { surfaceOp: { op: 'replace', startSeq: message.stubSeq, endSeq: message.stubSeq }, sourceEventSeqs: [message.stubSeq, message.seq] });
        const { condensed: _c, stubSeq: _s, ...plain } = rest;
        messages.push(plain);
        continue;
      }
    } catch (error) {
      ctx.logger.warn('Deep PTC: could not %s %s (%s)', pending, message.ref, error.message);
    }
    // Nothing to do (compacted away, already in place) or it failed: drop the mark.
    messages.push(rest);
  }
  state = { ...state, messages };
  await api.save(session, state);
}

const shortDate = date => `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;

// Two conversations in one workspace can finish at the same moment. The card file is written with a
// version check, so the loser of that race gets a conflict instead of the newest list. Re-read and
// append once more; a second conflict is logged and the task still closes.
async function recordCompleted(api, agent, entry) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await projectToolDefinition().execute({ action: 'write', card: 'tasks', mode: 'append', items: [entry] }, { agent });
      return /\+(T\d+)/u.exec(result?.changes ?? '')?.[1];
    } catch (error) {
      const conflict = /PROJECT-CARDS\.md changed|PROJECT_CARDS_CONFLICT/u.test(error.message ?? '');
      if (attempt === 0 && conflict) continue;
      api.ctx.logger?.warn?.('Deep PTC: the finished task is not in the project cards (%s)', error.message);
      return undefined;
    }
  }
  return undefined;
}

/**
 * Finish or give up the current task: record it in the project cards (Completed tasks, T…), leave a
 * receipt in the chat and empty the brief for the next task. The items stay in the receipt and the log.
 * Recording is best effort: with project cards off or unwritable, the task still closes.
 * @returns the `completed` summary stored in the record.
 */
export async function completeTask(api, agent, state, { status = 'done', summary, title, byUser = false } = {}) {
  const dropped = status === 'dropped';
  const checkable = item => item.status === 'open' && (item.section === 'goal' || item.section === 'acceptance');
  const open = state.items.filter(checkable);
  // The model completes only what it has checked; the user's word marks the open checks done.
  if (!dropped && !byUser && open.length > 0) {
    throw new Error(`Verify and mark the finished goal and acceptance items first (task_brief update done: [${open.map(item => item.id).join(', ')}]), then complete. If the user gave the task up, use status dropped.`);
  }
  const items = state.items.filter(item => item.status !== 'dropped')
    .map(item => !dropped && byUser && checkable(item) ? { ...item, status: 'done' } : item);
  if (items.length === 0) throw new Error('The task brief is empty; there is no task to complete');
  const name = clip(title, 60) || taskTitle(state);
  const note = clip(summary, 200);
  const at = new Date();
  const record = await recordCompleted(api, agent, {
    text: name + (note ? ' — ' + note : '') + ' (' + shortDate(at) + ')',
    status: dropped ? 'dropped' : 'done',
  });
  const count = section => items.filter(item => item.section === section).length;
  const doneCount = section => items.filter(item => item.section === section && item.status === 'done').length;
  const completed = { status: dropped ? 'dropped' : 'done', title: name, ...(note ? { summary: note } : {}), ...(record ? { record } : {}), at: at.toISOString(),
    counts: { goal: count('goal'), goalDone: doneCount('goal'), acceptance: count('acceptance'), acceptanceDone: doneCount('acceptance'), constraint: count('constraint') },
    items: items.map(({ id, section, text, status: itemStatus }) => ({ id, section, text, status: itemStatus })) };
  const since = Math.max(-1, ...state.messages.map(message => message.seq ?? -1));
  // A change card that was still waiting loses its subject with the task; settle it, not leave it live.
  const { revising: _r, proposal: _p, ...rest } = state;
  const changeSettled = isRecord(state.proposal) ? { id: state.proposal.id, outcome: 'cancelled' } : undefined;
  await api.save(agent.session, { ...rest, rev: state.rev + 1, updatedTurn: state.turn, items: [], since }, undefined,
    { completed, ...(changeSettled ? { changeSettled } : {}) });
  return completed;
}

const ok = text => ({ kind: 'success', text });

const fail = text => ({ kind: 'error', text });

// What the model reads after the click: the brief's exact new state, so it can continue from it.
function changeNotice(proposal, applied) {
  const lines = ['[Task brief change confirmed]', 'The user confirmed the change to the task brief.'];
  for (const row of applied.removed) lines.push('Revoked ' + row.id + ' «' + row.text + '»');
  for (const row of applied.replaced) lines.push('Reworded ' + row.id + ' to «' + row.to + '»');
  for (const row of applied.added) lines.push('Added ' + row.id + ' (' + row.section + ') «' + row.text + '»');
  for (const id of applied.kept) lines.push('Kept ' + id + ' (the user cleared its tick)');
  lines.push('Continue from the updated brief. Revoked items are no longer part of the task: do not do their work or check their old acceptance.');
  return lines.join('\n');
}

/** One edit from the brief card. */
export async function command(api, agent, rawInput) {
  const session = agent?.session;
  if (!session) return fail(NO_SESSION);
  if (isSubagentSession(session)) return fail(REPORT_TO_PARENT);
  if (!api.enabled()) return fail('The task brief is turned off in settings. / 任务卡已在设置中关闭。');
  if (!isDeepPtcSession(api.ctx, session)) return fail(WRONG_MODE);
  let request;
  try { request = JSON.parse(String(rawInput ?? '')); } catch { return fail('Invalid request. / 无效的请求。'); }
  if (!isRecord(request)) return fail('Invalid request. / 无效的请求。');
  const state = api.read(session);
  if (Number.isSafeInteger(request.rev) && request.rev !== state.rev) return fail('The brief changed; check the latest version. / 任务卡已更新，请查看最新内容。');
  if (request.op === 'complete') {
    let done;
    try { done = await completeTask(api, agent, state, { status: request.status === 'dropped' ? 'dropped' : 'done', summary: request.summary, byUser: true }); }
    catch (error) { return fail(String(error?.message ?? error)); }
    const where = done.record ? ` and recorded as ${done.record} in the project cards (Completed tasks)` : '';
    await deliver(agent, { summary: (done.status === 'dropped' ? '任务卡 · 已放弃 ' : '任务卡 · 已完成 ') + done.title,
      text: `The user marked the task «${done.title}» ${done.status === 'dropped' ? 'abandoned' : 'complete'}. It is archived${where}. The task brief is now empty: file the next task when the user gives one.` }, BRIEF_SOURCE);
    return ok(done.status);
  }
  // The change card's two buttons. The proposal is what the model asked; only this click changes the
  // brief, and the record settles the card in place (lib/brief-state.mjs).
  if (request.op === 'proposal-apply' || request.op === 'proposal-cancel') {
    const proposal = state.proposal;
    if (!isRecord(proposal)) return fail('No change is waiting for a decision. / 没有等待确定的更改。');
    if (request.proposal !== proposal.id) return fail('This card is out of date. / 这张卡已过期。');
    const anchor = state.versions?.find(row => row.change?.id === proposal.id)?.anchor ?? Number(String(proposal.id).slice(1));
    const settle = (brief, changeSettled) => api.save(session, brief, undefined, { anchor, changeSettled });
    if (request.op === 'proposal-apply') {
      const { brief, applied } = applyChange(state, proposal, request.keep, state.turn);
      await settle(brief, { id: proposal.id, outcome: 'applied', applied });
      await deliver(agent, { summary: '任务卡 · ' + (proposal.kind === 'replace' ? '已更换 ' : '已撤销 ') + proposal.target,
        text: changeNotice(proposal, applied) }, BRIEF_SOURCE);
      return ok('applied');
    }
    const { proposal: _proposal, ...unchanged } = state;
    await settle({ ...unchanged, rev: state.rev + 1, updatedTurn: state.turn }, { id: proposal.id, outcome: 'cancelled' });
    await deliver(agent, { summary: '任务卡 · 保留 ' + proposal.target,
      text: 'The user declined the proposed ' + (proposal.kind === 'replace' ? 'replacement of ' : 'revocation of ') + proposal.target
        + '. The task brief is unchanged: keep working from it, and do not post the same change card again unless the user asks.' }, BRIEF_SOURCE);
    return ok('cancelled');
  }
  // The user wrote in the chat instead of answering the card: settle it as unanswered. The message itself
  // is the supplement; the model re-asks from it. The review stays open for that re-ask (rethink), but its
  // card is closed, so the model cannot treat the old card as answered.
  if (request.op === 'unanswer') {
    if (isRecord(state.proposal)) {
      const anchor = state.versions?.find(row => row.change?.id === state.proposal.id)?.anchor ?? Number(String(state.proposal.id).slice(1));
      const { proposal: _proposal, ...rest } = state;
      await api.save(session, { ...rest, rev: state.rev + 1, updatedTurn: state.turn }, undefined,
        { anchor, changeSettled: { id: state.proposal.id, outcome: 'unanswered' } });
      return ok('unanswered');
    }
    if (!needsApproval(state)) return fail('This review is already closed.');
    await api.save(session, { ...state, rev: state.rev + 1, updatedTurn: state.turn }, undefined,
      { reviewSettled: { rev: state.rev + 1, at: Date.now() } });
    return ok('unanswered');
  }
  // One change card at a time: while it waits, the brief is frozen except for finishing the task, so a
  // manage-card click cannot silently drop the proposal the card asks about.
  if (isRecord(state.proposal)) return fail('A change card is waiting for your decision. / 更改卡正在等待你的确认。');
  // Save an edit; when it ends the review, tell the model it can continue.
  const saveReview = async (brief, { autoCondense = true } = {}) => {
    // The last answer closes the review; that is the user's confirmation, so the reviewed messages
    // move out of the model's context now instead of waiting for a second click on the card.
    const reviewed = needsApproval(state) && !needsApproval(brief);
    const saved = reviewed && autoCondense ? condenseReviewed(brief) : brief;
    await api.save(session, saved);
    if (reviewed) {
      try {
        await deliver(agent, { summary: '任务卡已审阅 · v' + saved.rev,
          text: 'The user finished reviewing task brief v' + saved.rev + '. Continue using the reviewed items in the current task brief.' }, BRIEF_SOURCE);
      } catch (error) { api.ctx.logger.warn('Deep PTC: brief review notice not delivered (%s)', error.message); }
    }
  };
  const head = pendingItem(state);
  // Confirm every remaining item at once; items offering versions still need their own choice.
  if (request.op === 'confirm-rest') {
    if (!needsApproval(state)) return fail('This review is already closed.');
    const ids = new Set(state.items.filter(item => isPending(item) && !item.review?.options).map(item => item.id));
    if (ids.size === 0) return fail('Choose a version for each remaining item.');
    await saveReview({ ...state, rev: state.rev + 1, updatedTurn: state.turn, items: state.items.map(item => ids.has(item.id) ? { ...item, basis: 'confirmed' } : item) });
    return ok('confirmed');
  }
  if (state.revising && ['confirm', 'edit', 'status', 'remove', 'rethink', 'condense'].includes(request.op)) return fail('Waiting for a revised proposal.');
  if (head && needsApproval(state)) {
    if (request.op === 'confirm') {
      if (request.ids && (!Array.isArray(request.ids) || request.ids.length !== 1 || request.ids[0] !== head.id)) return fail('Review the current item first.');
      request.ids = [head.id];
    }
    if (request.id && request.id !== head.id && ['rethink', 'edit', 'status', 'remove'].includes(request.op)) return fail('Review the current item first.');
    if (request.op === 'condense' && state.items.filter(item => item.status === 'open' && item.basis !== 'confirmed').length > 1) return fail('Review each item before condensing.');
  }
  if (head?.review?.options && ['confirm', 'edit', 'condense', 'status'].includes(request.op)) {
    if (request.op !== 'confirm' || request.rev !== state.rev) return fail('Select a version of the current task draft.');
    const chosen = head.review.options.find(option => option.value === request.choice);
    if (!chosen) return fail('Choose one of the offered versions.');
    const items = state.items.map(row => row === head ? { ...row, text: chosen.text, basis: 'confirmed', selected: chosen.value } : row);
    let brief = { ...state, rev: state.rev + 1, updatedTurn: state.turn, items };
    if (!needsApproval(brief)) brief = condenseReviewed(brief);
    await api.save(session, brief);
    await deliver(agent, { summary: '任务卡 · ' + chosen.label, text: 'The user selected ' + chosen.label + ' for task item ' + head.id + ': ' + chosen.text }, BRIEF_SOURCE);
    return ok('confirmed');
  }
  if (request.op === 'rethink') {
    if (!needsApproval(state)) return fail('This review is already closed.');
    const feedback = String(request.feedback ?? '').trim().slice(0, 1000);
    const note = feedback || '请重新整理这个条目再询问。';
    await api.save(session, { ...state, rev: state.rev + 1, items: state.items.filter(item => item.id !== head.id),
      revising: { item: head, feedback: note } }, note);
    await deliver(agent, { summary: '任务卡 · 请重新拟定 ' + head.id,
      text: 'The user requested a revision to ' + head.id + ' «' + head.text + '». Their input is feedback, not approval. ' +
        'Use task_brief update with the revised item, id ' + head.id + ', and ask again before proceeding to another item.' + FEEDBACK_START + note }, REVISION_SOURCE);
    return ok('returned');
  }
  if (request.op === 'condense' || request.op === 'restore') {
    const wanted = request.ref === 'all' ? activeMessages(state).filter(message => request.op === 'condense'
      ? !message.condensed && state.items.some(item => item.from === message.ref) : message.condensed)
      : state.messages.filter(message => message.ref === request.ref);
    if (wanted.length === 0) return fail(request.op === 'condense' ? 'No filed message to condense. / 没有可精简的消息。' : 'Nothing to restore. / 没有可恢复的消息。');
    const refs = new Set(wanted.map(message => message.ref));
    // Condensing is the user's check that the brief is right: their items become confirmed.
    const items = request.op === 'condense' ? state.items.map(item => refs.has(item.from) && item.basis === 'user' ? { ...item, basis: 'confirmed' } : item) : state.items;
    const messages = state.messages.map(message => refs.has(message.ref) ? { ...message, pending: request.op } : message);
    // An explicit condense or restore keeps its own scope; it never sweeps in other messages.
    await saveReview({ ...state, rev: state.rev + 1, updatedTurn: state.turn, items, messages }, { autoCondense: false });
    return ok(request.op === 'condense' ? 'condense' : 'restore');
  }
  const result = applyUserEdit(state, request, state.turn);
  if (result.error) return fail(result.error);
  if (request.op === 'remove' && head?.id === request.id) {
    if (head.quote && head.from) {
      result.brief.messages = result.brief.messages.map(row => row.ref === head.from
        ? { ...row, skipped: [...new Set([...(row.skipped ?? []), head.quote])] } : row);
    }
    await api.save(session, result.brief);
    await deliver(agent, { summary: '任务卡 · 不设置 ' + head.id,
      text: 'The user declined task item ' + head.id + ' «' + head.text + '». Leave it out of the brief.' }, BRIEF_SOURCE);
    return ok('declined');
  }
  await saveReview(result.brief);
  return ok(`v${result.brief.rev}`);
}

// ---- The tool ---------------------------------------------------------------------------------
