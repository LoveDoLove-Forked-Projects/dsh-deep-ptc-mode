// The one place that reads the host's workspace registry (@deepseek-ai/dsh-workspace).
//
// DSH 0.4.0 moved a workspace's directory off its record: `path` is gone and `defaultEnvironmentId`
// names an environment whose main directory is where the workspace starts. Hosts before 0.4.0 keep
// the directory in `path`. Callers get the same plain rows from both.

const SERVICE = 'workspaceRegistry';

function directoryOf(registry, row) {
  if (typeof row?.path === 'string') return row.path;
  if (row?.defaultEnvironmentId === undefined) return undefined;
  // An environment that is missing or half-written hides its own workspace, never the others.
  try { return registry.environments?.mainDirectory?.(row.defaultEnvironmentId); } catch { return undefined; }
}

/**
 * Every registered workspace with a directory, in registry order.
 * @param ctx - plugin context; the registry service is read optionally.
 * @returns `[{ path, title, sessionIds }]`; empty without a registry or while it is not ready.
 */
export function workspaceRows(ctx) {
  try {
    const registry = ctx?.get?.(SERVICE);
    const rows = registry?.list?.();
    if (!Array.isArray(rows)) return [];
    return rows.flatMap(row => {
      const path = directoryOf(registry, row);
      if (typeof path !== 'string' || path.trim() === '') return [];
      return [{ path, title: row.title, sessionIds: Array.isArray(row.sessionIds) ? row.sessionIds : [] }];
    });
  } catch { return []; }
}
