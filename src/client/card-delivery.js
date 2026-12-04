// Presence starts the delivery clock for this conversation. A receipt ends
// it only after a live decision has mounted. Neither request sends card text.
export function createCardDelivery({ React }) {
  async function post(body) {
    try {
      const response = await fetch('/deep-ptc/cards/received', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return response.ok;
    } catch { return false; }
  }

  function onResume(fn) {
    globalThis.addEventListener?.('online', fn);
    globalThis.document?.addEventListener?.('visibilitychange', fn);
    return () => {
      globalThis.removeEventListener?.('online', fn);
      globalThis.document?.removeEventListener?.('visibilitychange', fn);
    };
  }

  function useCardPresence(sessionId) {
    React.useEffect(() => {
      if (!sessionId || typeof fetch !== 'function') return;
      const announce = () => {
        if (!globalThis.document?.hidden) void post({ sessionId, viewing: true });
      };
      announce();
      const off = onResume(announce);
      const timer = globalThis.setInterval?.(announce, 45_000);
      return () => { off(); globalThis.clearInterval?.(timer); };
    }, [sessionId]);
  }

  function useCardReceipts(sessionId, keys) {
    const ref = React.useRef(null);
    const signature = JSON.stringify(keys);
    React.useEffect(() => {
      if (!sessionId || !keys.length || typeof fetch !== 'function') return;
      const node = ref.current;
      const pending = new Set(keys);
      let retry, closed = false, sending = false;
      async function send() {
        if (closed || sending || globalThis.document?.hidden || node?.getClientRects().length === 0 ||
            node?.checkVisibility?.({ visibilityProperty: true }) === false) return;
        sending = true;
        for (const key of pending) {
          if (closed) return;
          if (await post({ sessionId, key })) pending.delete(key);
        }
        sending = false;
        if (!pending.size) { off(); observer?.disconnect(); }
        if (!closed && pending.size && retry === undefined) retry = globalThis.setTimeout?.(send, 1000);
      }
      const off = onResume(send);
      const observer = node && globalThis.ResizeObserver && new ResizeObserver(send);
      observer?.observe(node);
      void send();
      return () => {
        closed = true;
        off();
        observer?.disconnect();
        globalThis.clearTimeout?.(retry);
      };
    }, [sessionId, signature]);
    return ref;
  }
  return { useCardPresence, useCardReceipts };
}
