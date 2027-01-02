import { CLI_IDS, CLI_META } from './cli-detect.mjs';
import { defaultPermissionFor } from './cli-options.mjs';
import { macPathDirs, windowsPathDirs } from './platform-probe.mjs';

// A cancelled caller leaves a shared probe. Only the final waiter cancels its process.
function subscribe(entry, signal) {
  entry.waiters++;
  return new Promise((resolve, reject) => {
    let done = false;
    function settle(fn, value) {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', cancel);
      entry.waiters--;
      fn(value);
    }
    function cancel() {
      settle(reject, signal.reason);
      if (!entry.waiters) entry.ac.abort(signal.reason);
    }
    entry.task.then(v => settle(resolve, v), e => settle(reject, e));
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** Share only detection results across workspaces. Catalogs also depend on cwd and CLI path. */
export function createGroupCatalog({ detect, customPaths, probeOptions, workspaceOf, workspaceInfoOf, onChange }) {
  let cliCache;
  let cliCacheAt = 0;
  let cliCacheKey = '';
  let cliInflight;
  let pathDirsCache;
  const CLI_TTL_MS = 60_000;
  const CATALOG_TTL_MS = 120_000;
  const catalogCache = new Map();
  const catalogInflight = new Map();
  const activeProbes = new Set();

  // Recovered real PATH dirs, computed once per manager (used to augment spawned CLIs' PATH). Best-effort.
  function getPathDirs() {
    if (pathDirsCache) return pathDirsCache;
    try {
      pathDirsCache = process.platform === 'win32' ? windowsPathDirs({ env: process.env })
        : process.platform === 'darwin' ? macPathDirs({ env: process.env }) : [];
    } catch { pathDirsCache = []; }
    return pathDirsCache;
  }

  const failedRows = () => CLI_IDS.map(id => ({ ...CLI_META[id], available: false, appOnly: false, path: '', transport: '',
    source: 'probe-error', note: 'CLI detection failed. Refresh Deep Group to retry.' }));
  function customKey() {
    let custom = {};
    try { custom = customPaths() ?? {}; } catch { custom = {}; }
    return { custom, key: JSON.stringify(custom) };
  }
  function refreshClis(custom, key, signal) {
    if (cliInflight?.key === key && !cliInflight.ac.signal.aborted) return subscribe(cliInflight, signal);
    const ac = new AbortController();
    const entry = { sessionId: '', member: '', ac };
    activeProbes.add(entry);
    const task = Promise.resolve()
      .then(() => { ac.signal.throwIfAborted(); return detect({ customPaths: custom, signal: ac.signal }); })
      .catch(() => undefined)
      .then(rows => {
        if (ac.signal.aborted) return key === cliCacheKey ? cliCache ?? [] : [];
        // A failed refresh cannot validate a previously selected executable under new settings.
        if (!Array.isArray(rows)) rows = failedRows();
        if (cliInflight?.task !== task) return rows;
        const changed = JSON.stringify(rows) !== JSON.stringify(cliCache);
        cliCache = rows;
        cliCacheAt = Date.now();
        cliCacheKey = key;
        if (changed) onChange();
        return rows;
      })
      .finally(() => {
        activeProbes.delete(entry);
        if (cliInflight?.task === task) cliInflight = undefined;
      });
    cliInflight = { key, task, ac, waiters: 0 };
    return subscribe(cliInflight, signal);
  }
  const needsRefresh = (refresh, key) => !cliCache || refresh || key !== cliCacheKey || Date.now() - cliCacheAt > CLI_TTL_MS;

  /** The cached CLI rows; starts a background refresh when they are missing or old. Never waits. */
  function listClis(refresh = false) {
    const { custom, key } = customKey();
    if (needsRefresh(refresh, key)) void refreshClis(custom, key).catch(() => {});
    return key === cliCacheKey ? cliCache ?? [] : [];
  }

  /** The CLI rows, waiting for a detection when there is none yet, it was asked for, or the paths changed. */
  async function loadClis(refresh = false, { signal } = {}) {
    signal?.throwIfAborted?.();
    const { custom, key } = customKey();
    if (!cliCache || refresh || key !== cliCacheKey) return refreshClis(custom, key, signal);
    if (needsRefresh(false, key)) void refreshClis(custom, key).catch(() => {});
    return cliCache;
  }

  async function cliRow(member, { signal } = {}) {
    signal?.throwIfAborted?.();
    const first = (await loadClis(false, { signal })).find(row => row.id === member);
    if (first) return first;
    signal?.throwIfAborted?.();
    return (await loadClis(true, { signal })).find(row => row.id === member);
  }

  function abortProbes(sessionId, member) {
    for (const entry of [...activeProbes]) {
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
      if (member !== undefined && entry.member !== member) continue;
      entry.ac.abort('stopped');
    }
  }

  function invalidateClis() {
    abortProbes();
    cliInflight?.ac?.abort?.('invalidated');
    cliInflight = undefined;
    cliCache = undefined;
    cliCacheAt = 0;
    cliCacheKey = '';
    catalogCache.clear();
    catalogInflight.clear();
  }

  const infoOf = session => {
    if (typeof workspaceInfoOf === 'function') return workspaceInfoOf(session);
    const cwd = workspaceOf(session);
    return cwd ? { kind: 'local', cwd, host: '', key: `local:${cwd}`, localAvailable: true, reason: '' }
      : { kind: 'unknown', cwd: '', host: '', key: 'unknown', localAvailable: false, reason: 'Workspace directory is unknown.' };
  };

  // OpenCode reports variants for one selected model, which may differ between conversations.
  const catalogKey = (session, member, ws = infoOf(session)) =>
    JSON.stringify([ws.key, member, member === 'opencode' ? session?.id : undefined]);
  const catalogOf = (session, member) => catalogCache.get(catalogKey(session, member))?.catalog;

  async function loadCatalog(member, options = {}) {
    // Track subscribers separately so closing a chat cannot cancel another chat in the same workspace.
    const ac = new AbortController();
    const listener = { sessionId: options.session?.id ?? '', member, ac };
    activeProbes.add(listener);
    const signal = options.signal ? AbortSignal.any([options.signal, ac.signal]) : ac.signal;
    try {
      return await readCatalog(member, { ...options, signal });
    } finally {
      activeProbes.delete(listener);
    }
  }

  async function readCatalog(member, { session, refresh = false, signal, model }) {
    if (!CLI_IDS.includes(member)) throw new Error(`Unknown CLI member: ${member}`);
    signal?.throwIfAborted?.();
    const ws = infoOf(session);
    if (!ws.localAvailable) {
      const defPerm = defaultPermissionFor(member);
      return {
        member,
        available: false,
        source: ws.kind === 'remote' ? 'remote-blocked' : 'workspace-unknown',
        fetchedAt: Date.now(),
        models: [],
        defaultModel: '',
        defaultEffort: '',
        permissions: member === 'opencode' ? [] : [{ id: defPerm, name: 'Auto-review', description: '', isAutoReview: true }],
        defaultPermission: defPerm,
        error: ws.reason || 'Local CLI probing is disabled for this workspace.',
      };
    }
    const cli = await cliRow(member, { signal });
    signal?.throwIfAborted?.();
    const key = catalogKey(session, member, ws);
    const cached = catalogCache.get(key);
    if (!refresh && cached && cached.model === model && cached.path === cli?.path && Date.now() - cached.at < CATALOG_TTL_MS) {
      return cached.catalog;
    }
    const pending = catalogInflight.get(key);
    if (pending && pending.model === model && pending.path === cli?.path && !pending.ac.signal.aborted) return subscribe(pending, signal);

    const ac = new AbortController();

    const options = { cli, cwd: ws.cwd, pathDirs: getPathDirs(), signal: ac.signal, model };
    const task = Promise.resolve()
      .then(() => { ac.signal.throwIfAborted(); return probeOptions(member, options); })
      .then(catalog => {
        if (!ac.signal.aborted && catalogInflight.get(key)?.task === task && !catalog?.aborted) {
          for (const [id, entry] of catalogCache) {
            if (Date.now() - entry.at >= CATALOG_TTL_MS) catalogCache.delete(id);
          }
          catalogCache.set(key, { catalog, model, at: Date.now(), path: cli?.path });
        }
        if (ac.signal.aborted) throw new Error('Deep Group options probe aborted.');
        return catalog;
      })
      .finally(() => {
        if (catalogInflight.get(key)?.task === task) catalogInflight.delete(key);
      });
    const entry = { path: cli?.path, model, task, ac, waiters: 0 };
    catalogInflight.set(key, entry);
    return subscribe(entry, signal);
  }

  return { listClis, loadClis, cliRow, getPathDirs, invalidateClis, abortProbes, catalogOf, loadCatalog };
}
