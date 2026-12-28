export function createGroupStore({ React, projectionValue, CLI_IDS }) {
  const API_CLIS = '/deep-ptc/group/clis';
  const API_OPTIONS = '/deep-ptc/group/options';
  const API_STATE = '/deep-ptc/group/state';
  const API_STREAM = '/deep-ptc/group/stream';
  const API_ACTION = '/deep-ptc/group/action';

  // Client-side live cache per sessionId, fed by both the session projection and SSE streams.
  const STORE = {
    bySession: new Map(),
    clis: [],
    clisLoaded: false,
    subs: new Set(),
    streams: new Map(),
    subscribers: new Map(),
    awakeBySession: new Map(),
    awakeSubs: new Set(),
    version: 0,
    emit() {
      this.version += 1;
      for (const fn of this.subs) { try { fn(); } catch { /* ignore */ } }
    },
    emitAwake() {
      for (const fn of this.awakeSubs) { try { fn(); } catch { /* ignore */ } }
    },
    setClis(list) {
      if (!Array.isArray(list)) return;
      this.clis = list;
      this.clisLoaded = true;
      this.emit();
    },
    setSnapshot(sessionId, snapshot) {
      if (!sessionId || !snapshot || typeof snapshot !== 'object') return;
      if (snapshot.sessionId && snapshot.sessionId !== sessionId) return;
      const prev = this.bySession.get(sessionId);
      const prevEpoch = Number.isSafeInteger(prev?.contextEpoch) ? prev.contextEpoch : -1;
      const nextEpoch = Number.isSafeInteger(snapshot.contextEpoch) ? snapshot.contextEpoch : prevEpoch;
      if (nextEpoch < prevEpoch) return;
      const sameEpoch = nextEpoch === prevEpoch;
      if (sameEpoch) {
        if (snapshot.snapshotVersion != null && prev?.snapshotVersion != null && snapshot.snapshotVersion < prev.snapshotVersion) return;
        if (snapshot.snapshotVersion == null && prev?.snapshotVersion == null && snapshot.seq != null && prev?.seq != null && snapshot.seq < prev.seq) return;
      }
      if (Array.isArray(snapshot.clis) && snapshot.clis.length) {
        this.clis = snapshot.clis;
        this.clisLoaded = true;
      }
      const nextStreams = !sameEpoch ? (snapshot.streams ?? {}) : (snapshot.streams ?? prev?.streams ?? {});
      const next = { ...(prev ?? {}), ...snapshot, contextEpoch: nextEpoch >= 0 ? nextEpoch : 0, streams: nextStreams };
      if (sameEpoch && prev?.team && next.team?.seq < prev.team.seq) next.team = prev.team;
      this.bySession.set(sessionId, next);
      const prevAwake = (this.awakeBySession.get(sessionId) ?? []).join(',');
      const nextAwake = Array.isArray(next.awake) ? next.awake : CLI_IDS.filter(id => next.members?.[id]?.awake === true);
      if (prevAwake !== nextAwake.join(',')) {
        this.awakeBySession.set(sessionId, nextAwake);
        this.emitAwake();
      }
      this.emit();
    },
    acceptTeam(sessionId, team) {
      if (!sessionId || team?.sessionId !== sessionId || !this.subscribers.has(sessionId)) return;
      const prev = this.bySession.get(sessionId);
      if (!prev || !Number.isSafeInteger(team.seq) || prev.team?.seq > team.seq) return;
      this.bySession.set(sessionId,{...prev,team});
      this.emit();
    },
    setStream(sessionId, member, patch) {
      if (!sessionId || !member) return;
      const prev = this.bySession.get(sessionId) ?? { sessionId, contextEpoch: 0, members: {}, threads: {}, cards: [], authorizations: {}, streams: {} };
      if (Number.isSafeInteger(patch?.contextEpoch) && Number.isSafeInteger(prev.contextEpoch) && patch.contextEpoch < prev.contextEpoch) return;
      if (patch?.snapshotVersion != null && prev.snapshotVersion != null && patch.snapshotVersion < prev.snapshotVersion) return;
      const streams = { ...(prev.streams ?? {}), [member]: patch };
      this.bySession.set(sessionId, { ...prev, streams });
      this.emit();
    },
    syncProjection(sessionId, proj) {
      if (!sessionId || !proj || typeof proj !== 'object') return;
      if (proj.sessionId && proj.sessionId !== sessionId) return;
      const current = this.bySession.get(sessionId);
      const projEpoch = Number(proj.contextEpoch ?? 0);
      const curEpoch = Number(current?.contextEpoch ?? 0);
      if (projEpoch < curEpoch) return;
      const projSeq = Number(proj.seq ?? 0);
      const curSeq = Number(current?.seq ?? -1);
      if (projEpoch > curEpoch || projSeq >= curSeq) {
        this.setSnapshot(sessionId, { ...proj, streams: projEpoch > curEpoch ? {} : (current?.streams ?? {}) });
      }
    },
    awakeOf(sessionId) {
      return this.awakeBySession.get(sessionId) ?? [];
    },
    subscribeSession(sessionId) {
      const count = this.subscribers.get(sessionId) ?? 0;
      this.subscribers.set(sessionId, count + 1);
      if (!count) this.ensureStream(sessionId);
      return () => {
        const remaining = (this.subscribers.get(sessionId) ?? 1) - 1;
        if (remaining > 0) return this.subscribers.set(sessionId, remaining);
        this.subscribers.delete(sessionId);
        this.closeStream(sessionId);
        this.bySession.delete(sessionId);
        // Tab registration can outlive the component. Retain only the lightweight IDs.
        if (this.awakeBySession.size > 64) {
          const old = [...this.awakeBySession.keys()].find(id => !this.subscribers.has(id));
          if (old) this.awakeBySession.delete(old);
        }
      };
    },
    ensureStream(sessionId) {
      if (!sessionId || this.streams.has(sessionId) || typeof EventSource !== 'function') return;
      try {
        const es = new EventSource(`${API_STREAM}?sessionId=${encodeURIComponent(sessionId)}`);
        es.onmessage = event => {
          if (this.streams.get(sessionId) !== es || !this.subscribers.has(sessionId)) return;
          try {
            const payload = JSON.parse(event.data);
            if (payload?.type === 'state' && payload.snapshot) this.setSnapshot(sessionId, payload.snapshot);
            else if (payload?.type === 'stream') this.setStream(sessionId, payload.member, {
              id: payload.id,
              text: payload.text,
              tools: payload.tools ?? [],
              contextEpoch: payload.contextEpoch,
              snapshotVersion: payload.snapshotVersion,
            });
          } catch { /* malformed event */ }
        };
        es.onerror = () => { /* EventSource reconnects automatically */ };
        this.streams.set(sessionId, es);
      } catch { /* Host projections and the initial state fetch still work. */ }
    },
    closeStream(sessionId) {
      const es = this.streams.get(sessionId);
      if (es) { try { es.close(); } catch { /* ignore */ } this.streams.delete(sessionId); }
    },
  };

  async function fetchClis(refresh = false) {
    if (typeof fetch !== 'function') return [];
    const response = await fetch(`${API_CLIS}${refresh ? '?refresh=1' : ''}`);
    const data = await response.json().catch(() => ({}));
    if (response.ok && Array.isArray(data.clis)) {
      STORE.setClis(data.clis);
      return data.clis;
    }
    return STORE.clis;
  }

  async function fetchState(sessionId) {
    if (!sessionId || typeof fetch !== 'function') return undefined;
    const response = await fetch(`${API_STATE}?sessionId=${encodeURIComponent(sessionId)}`);
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.state && STORE.subscribers.has(sessionId)) {
      STORE.setSnapshot(sessionId, data.state);
      return data.state;
    }
    return undefined;
  }

  // Keep probe results local to the active chat. A slow response from the previous
  // workspace must never replace the current model or permission choices.
  function useMemberCatalog(sessionId, member, workspace, workspaceInfo, selectedModel) {
    const [result, setResult] = React.useState({});
    const [revision, refresh] = React.useReducer(n => n + 1, 0);
    const localBlocked = workspaceInfo?.localAvailable === false;
    const key = JSON.stringify([sessionId, member, workspace, workspaceInfo?.kind ?? '', workspaceInfo?.host ?? '']);
    // OpenCode reports effort options only for the active model. Use the persisted
    // choice, never the catalog default, so receiving a probe cannot start another.
    const model = member === 'opencode' ? selectedModel || '' : '';
    React.useEffect(() => {
      if (!sessionId || !member || typeof fetch !== 'function') return undefined;
      if (localBlocked) {
        setResult({ key, revision, model, catalog: { available: false, error: workspaceInfo?.reason || 'Local CLI unavailable.' } });
        return undefined;
      }
      let active = true;
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
      const qs = new URLSearchParams({ member, sessionId });
      if (revision) qs.set('refresh', '1');
      async function load() {
        try {
          const response = await fetch(`${API_OPTIONS}?${qs}`, controller ? { signal: controller.signal } : undefined);
          const data = await response.json();
          if (!response.ok || !data.catalog) throw new Error(data.error || response.statusText);
          if (active) setResult({ key, revision, model, catalog: data.catalog });
        } catch (error) {
          if (active && !controller?.signal?.aborted) setResult({ key, revision, model, catalog: { error: error.message } });
        }
      }
      void load();
      return () => { active = false; controller?.abort?.(); };
    }, [sessionId, member, key, revision, model, localBlocked, workspaceInfo?.reason]);
    return {
      catalog: result.key === key ? result.catalog : undefined,
      loadingCatalog: !localBlocked && (result.key !== key || result.revision !== revision || result.model !== model),
      reloadCatalog: refresh,
    };
  }

  async function postAction(sessionId, payload) {
    if (typeof fetch !== 'function') throw new Error('Network unavailable');
    const response = await fetch(API_ACTION, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, sessionId }),
    });
    const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
    if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
    if (data.state && STORE.subscribers.has(sessionId)) STORE.setSnapshot(sessionId, data.state);
    return data;
  }

  const subscribeStore = listener => { STORE.subs.add(listener); return () => STORE.subs.delete(listener); };
  const readStoreVersion = () => STORE.version;

  function useGroupState(sessionId, useProjection) {
    React.useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
    const raw = projectionValue(useProjection, 'deepPtcGroup');
    const proj = raw?.sessionId && raw.sessionId !== sessionId ? undefined : raw;
    React.useEffect(() => { if (sessionId && proj) STORE.syncProjection(sessionId, proj); }, [sessionId, proj]);
    React.useEffect(() => {
      if (!sessionId) return undefined;
      const first = !STORE.subscribers.has(sessionId);
      const release = STORE.subscribeSession(sessionId);
      if (first) {
        void fetchState(sessionId).catch(() => {});
        if (!STORE.clisLoaded) void fetchClis(false).catch(() => {});
      }
      return release;
    }, [sessionId]);
    const live = sessionId ? STORE.bySession.get(sessionId) : undefined;
    const state = live ?? proj ?? { awake: [], members: {}, threads: {}, cards: [], authorizations: {}, streams: {} };
    return {
      state,
      clis: STORE.clis.length ? STORE.clis : (live?.clis ?? []),
    };
  }

  return { STORE, useGroupState, useMemberCatalog, postAction, fetchClis, fetchState };
}
