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
import { steeringPending, steeringWatch } from './reachable.mjs';

export const PENDING_CARD = 'Awaiting a card decision. Resume in the next model step.';
const CARD_TOOLS = new Set(['ui_card', 'ask_user', 'ask_user_question', 'task_brief', 'project_cards', 'deep_sleep']);

/** How long a card may take to appear before the turn stops waiting for an answer (#69). */
export const DELIVERY_DEADLINE_MS = 15000;
/** A delivery entry that never cleared would block every later wait of its session; ignore it after this. */
const DELIVERY_LEAK_MS = 60000;
export const CARD_NOT_SHOWN = 'The card was saved but did not reach the conversation view, so waiting for an answer would hang the turn. '
  + 'It stays in the chat and can still be answered there. Tell the user in text what the card asks; do not post the same card again.';

/** The card never reached the screen: end the turn instead of waiting for an answer that cannot come. */
export class CardDeliveryError extends Error {
  constructor() {
    super(CARD_NOT_SHOWN);
    this.name = 'CardDeliveryError';
    this.code = 'CARD_NOT_DELIVERED';
  }
}

/**
 * @param options - `{ clientCount, deadlineMs }`: how many conversation views are connected (no view can
 *   confirm delivery when there is none, so the old unbounded wait stays), and the delivery window.
 */
export function installCardWait(ctx, watch, options = {}) {
  const roots = new WeakMap();
  const listeners = new Set();
  // A click or a command is already on its way to the model: do not end the wait on top of it.
  const deliveries = new Map();
  // Cards the conversation view reported drawing, per session: their session can be waited on for real.
  const drawn = new Map();
  const steering = steeringWatch(ctx);
  let disposed = false;
  const changed = () => { for (const check of listeners) check(); };
  const warn = message => { try { ctx.logger?.warn?.(message); } catch { /* no logger */ } };
  const unwatch = watch(changed);
  ctx.effect(() => () => { disposed = true; changed(); unwatch(); });
  // No view is connected on DSH Go or in a headless run: nobody could ever confirm a card, so keep the
  // unbounded wait those callers rely on.
  const confirmable = () => options.clientCount === undefined ? true : (options.clientCount?.() ?? 0) > 0;
  const deadlineMs = () => Number.isFinite(options.deadlineMs) ? options.deadlineMs : DELIVERY_DEADLINE_MS;
  const leakMs = () => Number.isFinite(options.leakMs) ? options.leakMs : DELIVERY_LEAK_MS;

  /** A committed click may already be visible while its steering message is being queued. */
  function deliveryOpen(sessionId) {
    const rows = deliveries.get(sessionId);
    if (rows === undefined) return false;
    const now = Date.now();
    let live = false;
    for (const [token, at] of rows) {
      if (now - at > leakMs()) { rows.delete(token); continue; }
      live = true;
    }
    if (rows.size === 0) deliveries.delete(sessionId);
    if (!live) warn('Deep PTC: a card delivery never cleared; ignoring it so the wait can end');
    return live;
  }

  ctx.on('tools/pre-execute', (exec, next) => {
    // A card tool would answer or replace the card being decided; every other call can still run.
    if (!CARD_TOOLS.has(exec.name)) return next();
    const entry = exec.parent ? roots.get(exec.agent)?.get(exec.rootCallId) : undefined;
    return entry?.tests.some(test => test()) ? { kind: 'deny', reason: PENDING_CARD } : next();
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const calls = roots.get(exec.agent);
    const entry = calls?.get(exec.callId);
    if (!entry || exec.parent) return next();
    calls.delete(exec.callId);
    await new Promise((resolve, reject) => {
      const sessionId = exec.agent?.session?.id;
      const key = entry.key;
      const steered = exec.agent ? steering.next(exec.agent) : undefined;
      let settled = false;
      let expired = false;
      let timer;
      const finish = error => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        listeners.delete(check);
        exec.signal?.removeEventListener('abort', check);
        steered?.dispose();
        if (error) reject(error);
        else resolve();
      };
      const drew = () => key === undefined ? (drawn.get(sessionId)?.size ?? 0) > 0 : drawn.get(sessionId)?.has(key) === true;
      const check = () => {
        try {
          if (disposed || exec.signal?.aborted || steeringPending(exec.agent)) return finish();
          const clicked = deliveryOpen(sessionId);
          // Settled or dropped on its own: end at once, delivered or not.
          if (!clicked && !entry.tests.some(test => test())) return finish();
          // One re-check at the end of the window, also for a delivery that is merely on its way and
          // may never clear; the timer does nothing once the card turned out to be on screen.
          if (timer === undefined) {
            timer = setTimeout(() => { expired = true; try { check(); } catch (error) { finish(error); } }, deadlineMs());
            timer.unref?.();
          }
          // On screen (a click, a receipt) or nobody could ever confirm: wait for the answer itself.
          if (clicked || drew() || !confirmable()) return;
          if (expired) return finish(new CardDeliveryError());
        } catch (error) { finish(error); }
      };
      listeners.add(check);
      exec.signal?.addEventListener('abort', check, { once: true });
      steered?.promise.then(check, check);
      check();
    });
    return next();
  });

  return {
    /** Register what this call waits for; `key` identifies the card the view must report drawing. */
    add(exec, test, key) {
      const id = exec.rootCallId ?? exec.callId;
      if (!id || disposed) return;
      let calls = roots.get(exec.agent);
      if (!calls) roots.set(exec.agent, calls = new Map());
      const entry = calls.get(id) ?? { tests: [] };
      entry.tests.push(test);
      if (typeof key === 'string' && key !== '') entry.key = key;
      calls.set(id, entry);
    },
    /** The conversation view drew a card: its own wait may now take as long as the user needs. */
    received(sessionId, key) {
      if (typeof sessionId !== 'string' || sessionId === '') return false;
      const id = typeof key === 'string' ? key : '';
      let set = drawn.get(sessionId);
      if (!set) drawn.set(sessionId, set = new Set());
      if (set.has(id)) return false;
      set.add(id);
      changed();
      return true;
    },
    /** A committed click may already be visible while its steering message is being queued. */
    delivering(sessionId) {
      const token = Symbol('delivery');
      const rows = deliveries.get(sessionId) ?? new Map();
      deliveries.set(sessionId, rows);
      rows.set(token, Date.now());
      return () => {
        rows.delete(token);
        if (rows.size === 0) deliveries.delete(sessionId);
        changed();
      };
    },
    changed,
  };
}

