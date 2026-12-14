// One in-memory store for the lifetime of this client. Chat, waiting dock and member
// tabs may mount the same card simultaneously, or unmount it during navigation.
export function createCardDrafts({ React }) {
  const entries = new Map();
  const listeners = new Map();
  const key = (sessionId, ...parts) => sessionId ? JSON.stringify([sessionId, ...parts]) : undefined;
  const ledgerKey = (sessionId, card) => key(sessionId, 'ledger', card.id, card.rev);
  function notify(id) {
    for (const fn of listeners.get(id) ?? []) fn();
  }
  function clear(id) {
    if (entries.delete(id)) notify(id);
  }
  function useField(id, field, initial) {
    const [local, setLocal] = React.useState(initial);
    const subscribe = React.useCallback(fn => {
      if (!id) return () => {};
      const set = listeners.get(id) ?? new Set();
      listeners.set(id, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (!set.size) listeners.delete(id);
      };
    }, [id]);
    const read = () => {
      const entry = entries.get(id);
      return entry && Object.hasOwn(entry, field) ? entry[field] : local;
    };
    const value = React.useSyncExternalStore(subscribe, read, read);
    const write = next => {
      if (!id) return setLocal(next);
      const updated = typeof next === 'function' ? next(read()) : next;
      const entry = entries.get(id);
      entries.delete(id);
      entries.set(id, { ...entry, [field]: updated });
      // Bound abandoned drafts without evicting inputs currently shown on screen.
      if (entries.size > 256) {
        for (const old of entries.keys()) if (!listeners.has(old)) { entries.delete(old); break; }
      }
      notify(id);
    };
    return [value, write];
  }
  return { key, ledgerKey, useField, clear };
}
