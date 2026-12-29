import { MAX_ITEMS, MAX_TEXT, PREFIX } from './task-brief.mjs';
import { ITEM_SECTIONS } from './task-bodies.mjs';
import { countersOf, currentVersion, records, taskStatus } from './task-state.mjs';
import { awaitingUser } from '../interaction/ledger.mjs';
import { atStepBoundary } from '../interaction/step-boundary.mjs';
import { isBusy } from '../interaction/busy.mjs';

// Track dispatch through completion. The projection lock prevents new calls while these drain.
const running = new WeakMap();
export function trackOperations(ctx, applies, editing) {
  ctx.on('tools/execute', async (exec, next) => {
    const session = exec.agent?.session;
    if (!session || !applies(session)) return next();
    if (editing(session)) return { isError: true, content: [{ type: 'text', text: 'Task editing in progress.' }] };
    running.set(session, (running.get(session) ?? 0) + 1);
    try { return await next(); }
    finally { running.set(session, running.get(session) - 1); }
  });
}

const error = text => ({ kind: 'error', text });
const stale = () => error('Task changed. Reopen the editor. / 任务已变化，请重新查看。');

// Only unchanged items can carry their original quotes. New ids are always host-assigned.
export function revision(version, rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ITEMS) return;
  const remaining = new Map(version.items.map(item => [item.id, item]));
  const next = countersOf(version.items);
  const items = [];
  const changed = [];
  for (const row of rows) {
    const text = typeof row?.text === 'string' ? row.text.trim() : '';
    if (!text || text.length > MAX_TEXT || !ITEM_SECTIONS.includes(row.section)) return;
    if (row.id !== undefined && typeof row.id !== 'string') return;
    const prior = remaining.get(row.id);
    if (row.id && (!prior || prior.section !== row.section)) return;
    const prefix = PREFIX[row.section];
    if (!prior && next[prefix] > 999) return;
    const id = prior?.id ?? prefix + next[prefix]++;
    remaining.delete(id);
    if (prior?.text === text) items.push(prior);
    else {
      items.push({ id, section: row.section, text });
      changed.push(id);
    }
  }
  if (!items.some(item => item.section === 'goal') || !items.some(item => item.section === 'acceptance')) return;
  const affected = [...changed, ...remaining.keys()];
  if (!affected.length) return;
  return { items, affected, recheck: affected.some(id => /^[GC]/u.test(id)),
    note: 'Changed: ' + (changed.join(', ') || '—') + '. Removed: ' + ([...remaining.keys()].join(', ') || '—') };
}

export async function editTask({ api, session, state, request, kick }) {
  const version = currentVersion(state);
  if (request.via !== 'panel' || !version || request.rev !== state.rev || state.side || state.delegated) return stale();
  const open = request.op === 'edit';
  const apply = request.op === 'apply-edit';
  if (Boolean(state.editing) === open || (!open && state.editing.seq !== request.editId)) return stale();
  if (request.op !== 'discard-edit' && (taskStatus(state) !== 'confirmed' || awaitingUser(session))) return stale();
  const agent = api.ctx?.get?.('agents')?.get?.(session.id);
  const generating = agent?.status === 'running' && !atStepBoundary(session);
  if (apply && (generating || running.get(session) || api.busy?.(session) || isBusy(session))) return error('Wait for running operations. / 请等待在途操作结束。');
  let record = records.edit(state.rev, open);
  if (apply) {
    const update = revision(version, request.items);
    if (!update) return error('Check goals, acceptance and changes. / 请检查目标、验收和修改内容。');
    record = records.confirm(update.items, 'editor', { expected: state.rev, message: state.messages.at(-1)?.seq,
      note: JSON.stringify({ from: version.v, to: version.v + 1, changes: update.note,
        constraints: update.items.filter(item => item.section === 'constraint').map(item => item.id),
        recheck: Object.keys(state.progress).filter(id => update.recheck || update.affected.includes(id)),
        next: 'Verify external effects before continuing. No rollback.' }), recheck: update.recheck });
  }
  await api.append(session, record);
  const after = api.read(session);
  if (Boolean(after.editing) !== open || (apply && currentVersion(after)?.v !== version.v + 1)) return stale();
  if (open && generating && !running.get(session)) {
    // Stop only this turn, preserving queued messages. Older hosts drain to the next step boundary.
    try { agent.cancel?.({ kind: 'hook', reason: 'deep-ptc-task-edit' }, { keepInbox: true }); }
    catch { /* The apply gate still requires a safe boundary. */ }
  }
  // The task context supplies the delta to a waiting step. Only kick an idle, runnable task.
  if (!open && !after.hold && !after.paused && taskStatus(after) === 'confirmed') {
    try { await kick(session, apply ? 'Use the user-edited task. Check outstanding operations before continuing.' : 'The user kept the current task.'); }
    catch { return { kind: 'success', text: 'Saved. Check task status. / 已保存，请检查任务状态。' }; }
  }
  return { kind: 'success', text: 'OK' };
}
