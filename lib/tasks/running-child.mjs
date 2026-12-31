// A catalog contains historical identities, including ordinary idle children. Only a
// live, running direct child should delay automation. The catalog is optional on older hosts.
export function runningChild(ctx, session) {
  try {
    const view = ctx.get?.('sessionProjections')?.getProjections?.(session, ['subagentCatalog']);
    const children = view?.values?.subagentCatalog;
    if (!Array.isArray(children)) return;
    const agents = ctx.get?.('agents');
    for (const child of children) {
      if (child?.id && child.id !== session.id && agents?.get?.(child.id)?.status === 'running') return child.id;
    }
  } catch { /* A missing projection must not disable ordinary task execution. */ }
}
