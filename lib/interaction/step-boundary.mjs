// A live driver may be safely parked at the pre-step gate while the user edits.
const parked = new WeakSet();
export const atStepBoundary = session => parked.has(session);
export async function waitAtBoundary(session, wait) {
  parked.add(session);
  try { return await wait(); }
  finally { parked.delete(session); }
}
