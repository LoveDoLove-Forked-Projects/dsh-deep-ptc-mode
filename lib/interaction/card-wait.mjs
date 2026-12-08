// Keep human waits outside run_code: a human decision may take longer than its JavaScript budget.
// Nested SDK calls publish the card; only their root dispatch waits, before the next model step.
// A user who writes instead of answering ends that wait: the message carries the decision, and the
// card stays answerable for a later click. Only card tools are refused while one waits, so an
// unrelated call no longer fails the whole program (#40).
//
// A wait now has two phases. Delivery is bounded: the card is only answerable once the conversation
// view drew it, and a card that never arrives must not hold the turn forever (#69) - otherwise one
// missed render turns into a permanent hang, and the same session keeps failing. Once the view
// confirms it drew the card, the wait for the decision is unbounded again, so a person who walks away
// still finds the card when they come back.
import { createDeliveryLedger, deliveryWindow } from './card-delivery.mjs';
import { steeringPending, steeringWatch } from '../environment/reachable.mjs';

export const PENDING_CARD = 'Awaiting a card decision. Resume in the next model step.';
const CARD_TOOLS = new Set(['ui_card', 'ask_user', 'ask_user_question', 'task_brief', 'project_cards', 'deep_sleep']);

/** Whether a root error is the card wait's own sentinel rather than a real pipeline failure. */
function pendingCardResult(result) {
  if (result?.isError !== true) return false;
  const text = value => typeof value === 'string' ? value : value instanceof Error ? value.message : '';
  const parts = [text(result.error), text(result.message)];
  if (Array.isArray(result.content)) for (const row of result.content) parts.push(text(row?.text ?? row));
  else parts.push(text(result.content));
  return parts.some(part => part.includes(PENDING_CARD));
}

/** How long a card may take to appear before the turn stops waiting for an answer (#69). */
export const DELIVERY_DEADLINE_MS = 15000;

/**
 * A live view that draws cards without the web client (the TUI adapter) reports here, so the same
 * delivery receipts that keep a web card answerable keep a terminal card answerable too. Set by
 * installCardWait; undefined until the layer is installed.
 */
export const cardWaitBridge = {};
/** A delivery entry that never cleared would block every later wait of its session; ignore it after this. */
const DELIVERY_LEAK_MS = 60000;
export const CARD_NOT_SHOWN = 'The card was saved, but the conversation view did not confirm that it can be answered. '
  + 'The decision is still pending. Ask in plain text without reposting the card or assuming approval.';

/** The card never reached the screen: end the turn instead of waiting for an answer that cannot come. */
export class CardDeliveryError extends Error {
  constructor() {
    super(CARD_NOT_SHOWN);
    this.name = 'CardDeliveryError';
    this.code = 'CARD_NOT_DELIVERED';
  }
}

export function installCardWait(ctx, watch, { deadlineMs = DELIVERY_DEADLINE_MS, leakMs = DELIVERY_LEAK_MS } = {}) {
  const roots = new WeakMap();
  const listeners = new Set();
  const clicks = new Map();
  const changed = () => { for (const check of listeners) check(); };
  const ledger = createDeliveryLedger(changed);
  const steering = steeringWatch(ctx);
  let disposed = false;
  const unwatch = watch(changed);
  ctx.effect(() => () => {
    disposed = true;
    changed();
    unwatch();
    for (const timers of clicks.values()) for (const timer of timers) clearTimeout(timer);
    clicks.clear();
  });

  ctx.on('tools/pre-execute', (exec, next) => {
    if (!exec.parent || !CARD_TOOLS.has(exec.name)) return next();
    const pending = roots.get(exec.agent)?.get(exec.rootCallId);
    return pending?.some(row => row.test()) ? { kind: 'deny', reason: PENDING_CARD } : next();
  });

  // Pipeline failures may bypass post-execute. Both paths release the root,
  // never its nested calls. Releasing a wait does not approve or erase a card.
  function take(exec) {
    if (exec.parent) return;
    const calls = roots.get(exec.agent);
    const entry = calls?.get(exec.callId);
    calls?.delete(exec.callId);
    return entry;
  }
  ctx.on('tools/result', exec => { take(exec); });
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const entry = take(exec);
    // run_code reports a nested card tool's pending decision as an error. That sentinel means
    // the card is waiting, not that the root failed; hold the wait instead of releasing it.
    if (!entry || (result.isError && !pendingCardResult(result))) return next();
    const session = exec.agent.session?.id;
    const deadline = deliveryWindow(session, ledger, deadlineMs);
    const steered = steering.next(exec.agent);
    let timer, check;
    try {
      await new Promise((resolve, reject) => {
        check = () => {
          if (!listeners.has(check)) return;
          clearTimeout(timer);
          try {
            if (disposed || exec.signal?.aborted || steeringPending(exec.agent)) return resolve();
            if (clicks.has(session)) return;
            const pending = entry.filter(row => row.test());
            if (!pending.length) return resolve();
            // Background operations have no chat card and use an explicit null.
            const keys = pending.filter(row => row.key !== null)
              .map(row => typeof row.key === 'function' ? row.key() : row.key);
            const remaining = deadline(keys) - Date.now();
            if (remaining <= 0) return reject(new CardDeliveryError());
            if (Number.isFinite(remaining)) timer = setTimeout(check, remaining);
          } catch (error) { reject(error); }
        };
        listeners.add(check);
        exec.signal?.addEventListener('abort', check, { once: true });
        steered.promise.then(check, check);
        check();
      });
    } finally {
      clearTimeout(timer);
      listeners.delete(check);
      exec.signal?.removeEventListener('abort', check);
      steered.dispose();
    }
    return next();
  });

  const api = {
    add(exec, test, key) {
      const id = exec.rootCallId ?? exec.callId;
      if (!id || !exec.agent || disposed) return;
      let calls = roots.get(exec.agent);
      if (!calls) roots.set(exec.agent, calls = new Map());
      const entry = calls.get(id) ?? [];
      entry.push({ test, key });
      calls.set(id, entry);
    },
    viewing: ledger.viewing,
    received: ledger.received,
    /** Whether a conversation view is open on this session, and whether it drew one card. */
    connected: ledger.connected,
    delivered: ledger.has,
    // A committed decision may still be queuing its steering message. Even
    // when its caller disappears, expiry must actively wake the waiting root.
    delivering(session) {
      const timers = clicks.get(session) ?? new Set();
      const release = () => {
        if (!timers.delete(timer)) return;
        clearTimeout(timer);
        if (!timers.size) clicks.delete(session);
        changed();
      };
      const timer = setTimeout(release, leakMs);
      timer.unref?.();
      timers.add(timer);
      clicks.set(session, timers);
      return release;
    },
    changed,
  };
  Object.assign(cardWaitBridge, { received: api.received, viewing: api.viewing, connected: api.connected });
  return api;
}
