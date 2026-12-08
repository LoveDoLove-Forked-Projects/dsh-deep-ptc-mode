// UI presence and early receipts can arrive before the root tool finishes.
// Bound that history. Active waits remember their own receipts independently.
const VIEW_LEASE_MS = 120_000;

function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

export function createDeliveryLedger(changed) {
  const views = new Map(), receipts = new Map();
  const id = (session, key) => JSON.stringify([session, key]);
  return {
    viewing(session) {
      if (!session) return;
      remember(views, session, Date.now() + VIEW_LEASE_MS, 512);
      changed();
    },
    connected: session => views.get(session) > Date.now(),
    received(session, key) {
      if (!session || typeof key !== 'string' || !key) return false;
      const tag = id(session, key);
      const fresh = !receipts.has(tag);
      remember(receipts, tag, true, 2048);
      remember(views, session, Date.now() + VIEW_LEASE_MS, 512);
      changed();
      return fresh;
    },
    has: (session, key) => receipts.has(id(session, key)),
  };
}

// A new version gets a fresh window. Disconnecting mid-delivery cannot
// cancel a running deadline. Only an exact receipt permits a human wait.
export function deliveryWindow(session, ledger, duration) {
  const deadlines = new Map();
  let connected = false;
  return keys => {
    connected ||= ledger.connected(session);
    let next = Infinity;
    for (const key of keys) {
      if (ledger.has(session, key)) deadlines.set(key, Infinity);
      if (!connected) continue;
      if (!deadlines.has(key)) deadlines.set(key, Date.now() + duration);
      next = Math.min(next, deadlines.get(key));
    }
    return next;
  };
}

export const cardKey = version => `card:${version.id}:${version.rev}`;
