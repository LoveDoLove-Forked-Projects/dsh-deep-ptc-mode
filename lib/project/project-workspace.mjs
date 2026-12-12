import { projectDirectory } from '../core/rc-host.mjs';
// Which DSH workspace a conversation belongs to, so its project cards stay inside that workspace.
//
// DSH keeps a durable workspace registry (@deepseek-ai/dsh-workspace): every record owns one
// canonical directory and the sessions attached to it. The registry is an optional host service;
// when the installed Harness provides none (older builds, unit tests), callers fall back to the
// historical search upward from the conversation folder.

import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const SERVICE = 'workspaceRegistry';

const fold = path => process.platform === 'win32' ? path.toLowerCase() : path;

/** Whether folder is root itself or lies below it, by path segment. */
export function within(root, folder) {
  const path = relative(fold(root), fold(folder));
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

function canonical(path) {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

function workspacesOf(ctx) {
  try {
    const registry = ctx?.get?.(SERVICE);
    if (typeof registry?.list !== 'function') return [];
    const rows = registry.list();
    return Array.isArray(rows) ? rows.filter(row => typeof row?.path === 'string' && row.path !== '') : [];
  } catch { return []; }
}

function closest(workspaces, cwd) {
  const folder = canonical(cwd);
  let best;
  for (const row of workspaces) {
    if (within(row.path, folder) && (best === undefined || row.path.length > best.length)) best = row.path;
  }
  if (best !== undefined) return best;
  // A workspace the host registered under another spelling (symlink, 8.3 name) still owns the folder.
  for (const row of workspaces) {
    const root = canonical(row.path);
    if (within(root, folder) && (best === undefined || root.length > best.length)) best = root;
  }
  return best;
}

/**
 * The workspace root a conversation belongs to, or undefined when the host has no registry or no
 * workspace owns the conversation. An attached session wins; otherwise the closest enclosing
 * workspace answers, which covers conversations opened in a subfolder and subagent sessions.
 * @param ctx - plugin context; the registry service is read optionally.
 * @param session - the conversation, with an id and a cwd on its header (or itself).
 */
export function workspaceRootOf(ctx, session) {
  const cwd = projectDirectory(ctx, session);
  if (typeof cwd !== 'string' || cwd === '') return undefined;
  const workspaces = workspacesOf(ctx);
  if (workspaces.length === 0) return undefined;
  const id = session?.id;
  if (typeof id === 'string') {
    const owner = workspaces.find(row => Array.isArray(row.sessionIds) && row.sessionIds.includes(id));
    if (owner !== undefined && within(canonical(owner.path), canonical(cwd))) return owner.path;
  }
  return closest(workspaces, cwd);
}
