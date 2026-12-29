import { randomUUID } from 'node:crypto';

// DSH's full-access preset pairs an unrestricted host shell with "never" (reject
// every *host* escalation without showing it). Codex still has its own sandbox.
// Its independent consent must be a blocking, non-remembering user decision.
export function codexConsent(ctx, session, sandbox) {
  if (sandbox !== 'danger-full-access' || ctx.get('approval')?.effectivePolicy?.(session) !== 'never')
    return false;
  return ctx.get('permissionPresets')?.current?.(session) === 'danger-full-access';
}

export async function askCodexConsent(ctx, agent, signal, details) {
  const id = 'deep-group-codex-' + randomUUID();
  const scope = details.kind === 'permissions';
  const approve = scope ? '仅本回合允许所列权限 / Allow for this turn' : '仅批准本次 / Allow once';
  const reject = '拒绝 / Deny';
  const question = scope
    ? '允许 Codex 在当前回合使用下列额外权限？ / Allow these Codex permissions for this turn?'
    : '允许 Codex 在工作区沙箱外执行这一次操作？ / Allow this Codex action outside its sandbox?';
  const answer = await ctx.get('userQuestions')?.ask?.({
    agent, signal,
    questions: [{
      id, header: 'Deep Group · Codex', question, detail: JSON.stringify(details, null, 2),
      options: [{ label: approve }, { label: reject }],
      intent: { kind: 'approval', approve, reject },
    }],
  });
  signal.throwIfAborted();
  const row = answer?.answers?.[0];
  return answer?.answers?.length === 1 && row?.id === id && !row.custom &&
    Array.isArray(row.selected) && row.selected.length === 1 && row.selected[0] === approve;
}
