// One in-memory store for the lifetime of this client. Chat, waiting dock and member
// tabs may mount the same card simultaneously, or unmount it during navigation.
export function createCardDrafts({ React }) {
  const entries = new Map();
  const pending = new Set();
  function begin(id) {
    if (!id || pending.has(id)) return false;
    pending.add(id);
    bump(id);
    return true;
  }
  function release(id) {
    if (pending.delete(id)) bump(id);
    if (!listeners.has(id) && !entries.has(id)) forget(id);
  }
  const listeners = new Map();
  const revisions = new Map();
  const key = (sessionId, ...parts) => sessionId ? JSON.stringify([sessionId, ...parts]) : undefined;
  const ledgerKey = (sessionId, card) => key(sessionId, 'ledger', card.id, card.rev);
  const revision = id => revisions.get(id) ?? 0;
  function notify(id) {
    for (const fn of listeners.get(id) ?? []) fn();
  }
  function bump(id) {
    revisions.set(id, revision(id) + 1);
    notify(id);
  }
  function forget(id) {
    revisions.delete(id);
  }
  function clear(id) {
    if (!id || !entries.delete(id)) return;
    bump(id);
    if (!listeners.has(id)) forget(id);
  }
  function useSubscription(id) {
    const subscribe = React.useCallback(fn => {
      if (!id) return () => {};
      const set = listeners.get(id) ?? new Set();
      listeners.set(id, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (!set.size) {
          listeners.delete(id);
          if (!entries.has(id)) forget(id);
        }
      };
    }, [id]);
    return subscribe;
  }
  function usePending(id) {
    const subscribe = useSubscription(id);
    const read = () => !id || pending.has(id);
    return React.useSyncExternalStore(subscribe, read, read);
  }
  function useField(id, field, initial) {
    const [local, setLocal] = React.useState(initial);
    const subscribe = useSubscription(id);
    // Subscribe to a primitive revision. The value itself may come from a fresh initializer
    // after a clear; useSyncExternalStore must not be asked to cache that object for us.
    const snapshot = () => id ? revision(id) : 0;
    React.useSyncExternalStore(subscribe, snapshot, snapshot);
    const fallback = typeof initial === 'function' ? initial() : initial;
    const read = () => {
      if (!id) return local;
      const entry = entries.get(id);
      return entry && Object.hasOwn(entry, field) ? entry[field] : fallback;
    };
    const value = read();
    const write = next => {
      if (!id) return setLocal(next);
      if (pending.has(id)) return;
      const updated = typeof next === 'function' ? next(read()) : next;
      const entry = entries.get(id);
      entries.delete(id);
      entries.set(id, { ...entry, [field]: updated });
      // Bound abandoned drafts without evicting inputs currently shown on screen.
      if (entries.size > 256) {
        for (const old of entries.keys()) if (!listeners.has(old)) { entries.delete(old); forget(old); break; }
      }
      bump(id);
    };
    return [value, write];
  }
  return { key, ledgerKey, useField, clear, begin, release, usePending };
}
