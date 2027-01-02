import { isSubagentSession } from '../core/session-kind.mjs';

// Only the root may receive a remote command. Resolve each live link again at submission time.
export function ownerOfChild(ctx, target) {
  const agents = ctx.get?.('agents');
  const seen = new Set();
  let agent = target;
  while (isSubagentSession(agent?.session)) {
    if (seen.has(agent.session.id)) return;
    seen.add(agent.session.id);
    agent = agents?.get(agent.session.header.parentSession);
  }
  if (seen.size && agent?.session) return agent;
}

export function cardWireView(ctx, state) {
  if (!state.delegated) return state;
  const child = ctx.get?.('agents')?.get(state.sessionId);
  const commandOwner = ownerOfChild(ctx, child)?.session.id ?? state.parentId;
  if (!commandOwner) return state;
  return { ...state, versions: state.versions.map(row =>
    row.kind === 'question' && row.posted >= (state.own ?? 0) ? { ...row, commandOwner } : row) };
}

// The parent tool and user surfaces can race for the same question.
const decisions = new WeakMap();
export function reserveDecision(store, session, request) {
  let pending = decisions.get(store);
  if (!pending) decisions.set(store, pending = new Set());
  const key = JSON.stringify([session.id, request.id, request.rev]);
  if (pending.has(key)) return;
  pending.add(key);
  return () => pending.delete(key);
}
