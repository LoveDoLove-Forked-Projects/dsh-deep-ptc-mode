// Long virtual DSH work outside run_code: a result ready within a moment is the call's value, anything
// longer arrives as a message while the turn waits at the tool boundary (lib/card-wait.mjs).
// Split from lib/virtual-dsh.mjs, which still exports createOperations and VIRTUAL_SOURCE.
import { deliver } from '../cards/model-view.mjs';
import { quietly } from '../core/quiet.mjs';

// What a run_code program may still hold on to without risking its budget.
const INLINE_MS = 20_000;

export const VIRTUAL_SOURCE = 'deep-ptc-virtual-dsh';

/**
 * Long work outside run_code. A result that is ready within a moment is the call's own value; anything
 * longer is delivered as a message, and the turn waits for it unless the user writes meanwhile.
 * @param options - `{ waits }`: lib/card-wait.mjs; without it the result still arrives as a message.
 */
export function createOperations({ waits, logger, send = deliver, inlineMs = INLINE_MS } = {}) {
  const open = new Map();
  let seq = 0;
  return {
    /** The operation under way in a conversation. */
    current: sessionId => [...open.values()].find(op => op.sessionId === sessionId),
    /** The user stopped the turn: finish quietly instead of opening another one. */
    mute(sessionId) { for (const op of open.values()) if (op.sessionId === sessionId) op.muted = true; },
    async run(exec, label, work, { waitsForUser = false, inline = inlineMs } = {}) {
      const op = { id: `virtual-${++seq}`, label, sessionId: exec.agent?.session?.id, stage: waitsForUser ? 'waiting for the user to allow it in the approval card' : 'working', since: Date.now() };
      open.set(op.id, op);
      let detached = false;
      const settled = Promise.resolve().then(() => work(op)).then(value => ({ value }), error => ({ error }));
      void settled.then(async outcome => {
        try {
          if (detached && !op.muted) {
            const text = outcome.error ? `[Virtual DSH: ${label} failed]\n${outcome.error.message ?? outcome.error}` : `[Virtual DSH: ${label}]\n${JSON.stringify(outcome.value)}`;
            await send(exec.agent, { text, summary: `虚拟 DSH · ${label}${outcome.error ? ' · 失败' : ''}` }, VIRTUAL_SOURCE);
          }
        } catch (error) { logger?.warn?.('Deep PTC: a virtual DSH result was not delivered (%s)', error?.message); }
        finally { open.delete(op.id); waits?.changed?.(); }
      });
      if (!waitsForUser && inline > 0) {
        let timer;
        const first = await Promise.race([settled, new Promise(done => { timer = setTimeout(done, inline); timer.unref?.(); })]);
        clearTimeout(timer);
        if (first !== undefined) { if (first.error) throw first.error; return first.value; }
      }
      detached = true;
      waits?.add?.(exec, () => open.has(op.id), null);
      return { operation: op.id, state: op.stage, next: 'End this program now. The turn waits for the result and continues by itself; the result arrives as a [Virtual DSH: …] message. Do not poll, sleep or call it again.' };
    },
  };
}
