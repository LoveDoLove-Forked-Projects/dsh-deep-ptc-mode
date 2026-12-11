// Deep Group web UI:
//   - DeepGroupHeaderButton: top header button (beside DSH's official agent team control) that opens
//     a popover showing locally detected CLIs (Codex, Claude Code, Antigravity), waking/sleeping
//     them, reviewing/approving cross-agent task delegation cards, and viewing recent group cards.
//   - GroupChatView: dedicated conversation view tab (`Codex 对话`, `Claude 对话`, `Antigravity 对话`)
//     next to 对话 / 轨迹 / 统计 / 特点卡片, letting the user chat directly with each awakened CLI
//     while displaying live streamed replies, tool badges, and inline Deep Group cards.

export function createGroupUi({ React, h, ReactDOM, tf, projectionValue, useFeatures, openTab }) {
  const API_CLIS = '/deep-ptc/group/clis';
  const API_STATE = '/deep-ptc/group/state';
  const API_STREAM = '/deep-ptc/group/stream';
  const API_ACTION = '/deep-ptc/group/action';
  const GROUP_COMMAND = 'deep-ptc-group';
  const CLI_IDS = ['codex', 'claude', 'antigravity'];

  const MEMBER_TAB_KEY = { codex: 'groupTabCodex', claude: 'groupTabClaude', antigravity: 'groupTabAntigravity' };
  const MEMBER_NAME = { dsh: 'Deep PTC (DSH)', codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', user: 'You', all: 'All' };

  // Client-side live cache per sessionId, fed by both the session projection and SSE streams.
  const STORE = {
    bySession: new Map(),
    clis: [],
    clisLoaded: false,
    subs: new Set(),
    streams: new Map(),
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
      if (Array.isArray(snapshot.clis) && snapshot.clis.length) {
        this.clis = snapshot.clis;
        this.clisLoaded = true;
      }
      const prev = this.bySession.get(sessionId);
      const next = { ...(prev ?? {}), ...snapshot, streams: snapshot.streams ?? prev?.streams ?? {} };
      this.bySession.set(sessionId, next);
      const prevAwake = (this.awakeBySession.get(sessionId) ?? []).join(',');
      const nextAwake = Array.isArray(next.awake) ? next.awake : CLI_IDS.filter(id => next.members?.[id]?.awake === true);
      if (prevAwake !== nextAwake.join(',')) {
        this.awakeBySession.set(sessionId, nextAwake);
        this.emitAwake();
      }
      this.emit();
    },
    setStream(sessionId, member, patch) {
      if (!sessionId || !member) return;
      const prev = this.bySession.get(sessionId) ?? { sessionId, members: {}, threads: {}, cards: {}, authorizations: {}, streams: {} };
      const streams = { ...(prev.streams ?? {}), [member]: patch };
      this.bySession.set(sessionId, { ...prev, streams });
      this.emit();
    },
    syncProjection(sessionId, proj) {
      if (!sessionId || !proj || typeof proj !== 'object') return;
      const current = this.bySession.get(sessionId);
      const projSeq = Number(proj.seq ?? 0);
      const curSeq = Number(current?.seq ?? -1);
      if (projSeq >= curSeq) {
        this.setSnapshot(sessionId, { ...proj, streams: current?.streams ?? {} });
      }
    },
    awakeOf(sessionId) {
      return this.awakeBySession.get(sessionId) ?? [];
    },
    ensureStream(sessionId) {
      if (!sessionId || this.streams.has(sessionId) || typeof EventSource !== 'function') return;
      try {
        const es = new EventSource(`${API_STREAM}?sessionId=${encodeURIComponent(sessionId)}`);
        es.onmessage = event => {
          try {
            const payload = JSON.parse(event.data);
            if (payload?.type === 'state' && payload.snapshot) this.setSnapshot(sessionId, payload.snapshot);
            else if (payload?.type === 'stream') this.setStream(sessionId, payload.member, { id: payload.id, text: payload.text, tools: payload.tools ?? [] });
          } catch { /* malformed event */ }
        };
        es.onerror = () => { /* EventSource reconnects automatically */ };
        this.streams.set(sessionId, es);
      } catch { /* fallback to fetch polling */ }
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
    if (response.ok && data.state) {
      STORE.setSnapshot(sessionId, data.state);
      return data.state;
    }
    return undefined;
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
    if (data.state) STORE.setSnapshot(sessionId, data.state);
    return data;
  }

  const subscribeStore = listener => { STORE.subs.add(listener); return () => STORE.subs.delete(listener); };
  const readStoreVersion = () => STORE.version;

  function useGroupState(sessionId, useProjection) {
    React.useSyncExternalStore(subscribeStore, readStoreVersion, readStoreVersion);
    const proj = projectionValue(useProjection, 'deepPtcGroup');
    React.useEffect(() => { if (sessionId && proj) STORE.syncProjection(sessionId, proj); }, [sessionId, proj]);
    React.useEffect(() => {
      if (!sessionId) return undefined;
      STORE.ensureStream(sessionId);
      void fetchState(sessionId).catch(() => {});
      if (!STORE.clisLoaded) void fetchClis(false).catch(() => {});
      return undefined;
    }, [sessionId]);
    const live = sessionId ? STORE.bySession.get(sessionId) : undefined;
    const state = live ?? proj ?? { awake: [], members: {}, threads: {}, cards: [], authorizations: {}, streams: {} };
    return { state, clis: STORE.clis.length ? STORE.clis : (live?.clis ?? []) };
  }

  const GroupIcon = ({ size = 14 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('circle', { cx: 5, cy: 5.5, r: 2.2, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('circle', { cx: 11.2, cy: 5.5, r: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', { d: 'M1.8 13c.4-2.2 1.8-3.3 3.2-3.3s2.8 1.1 3.2 3.3M8.8 12.8c.3-1.7 1.3-2.6 2.5-2.6 1.2 0 2.2.9 2.5 2.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }));

  const memberName = (id, t) => id === 'user' ? t('projectYou') : id === 'all' ? t('groupAllMembers') : (MEMBER_NAME[id] ?? id);

  function kindLabel(kind, t) {
    const map = {
      reminder: 'groupKindReminder',
      bug_report: 'groupKindBug',
      handoff: 'groupKindHandoff',
      question: 'groupKindQuestion',
      task_delegation: 'groupKindDelegation',
      ui_card: 'groupKindUiCard',
    };
    return t(map[kind] ?? 'groupKindReminder');
  }

  function statusLabel(status, t) {
    const map = {
      open: 'groupStatusOpen',
      delivered: 'groupStatusDelivered',
      acknowledged: 'groupStatusAcked',
      pending_auth: 'groupStatusPendingAuth',
      approved: 'groupStatusApproved',
      rejected: 'groupStatusRejected',
      completed: 'groupStatusCompleted',
    };
    return t(map[status] ?? 'groupStatusOpen');
  }

  // Render simplified Deep PTC blocks inside a Deep Group ui_card.
  function renderCardBlock(block, idx) {
    if (!block || typeof block !== 'object') return null;
    if (block.type === 'text') return h('p', { key: idx, className: 'dpt-cc-text' }, block.text);
    if (block.type === 'callout') return h('div', { key: idx, className: 'dpt-cc-callout', 'data-tone': block.tone }, block.text);
    if (block.type === 'rows' && Array.isArray(block.items)) {
      return h('dl', { key: idx, className: 'dpt-cc-rows' }, ...block.items.flatMap((row, i) => [
        h('dt', { key: `k${i}` }, row.label), h('dd', { key: `v${i}` }, row.value ?? ''),
      ]));
    }
    if (block.type === 'stats' && Array.isArray(block.items)) {
      return h('div', { key: idx, className: 'dpt-cc-stats' }, ...block.items.map((item, i) =>
        h('div', { key: i, className: 'dpt-cc-stat', 'data-tone': item.tone },
          h('span', { className: 'dpt-cc-stat-label' }, item.label),
          h('span', { className: 'dpt-cc-stat-value' }, item.value))));
    }
    if (block.type === 'steps' && Array.isArray(block.items)) {
      return h('ul', { key: idx, className: 'dpt-dg-items' }, ...block.items.map((item, i) =>
        h('li', { key: i, className: 'dpt-dg-item', 'data-status': item.status },
          h('span', { className: 'dpt-dg-item-sec' }, item.status === 'done' ? '✓' : item.status === 'failed' ? '×' : '•'),
          h('span', null, item.label))));
    }
    if (block.type === 'tags' && Array.isArray(block.items)) {
      return h('div', { key: idx, className: 'dpt-dg-tags' }, ...block.items.map((item, i) =>
        h('span', { key: i, className: 'dpt-dg-tag' }, typeof item === 'string' ? item : item.label)));
    }
    if (block.type === 'progress' && Array.isArray(block.items)) {
      return h('div', { key: idx, className: 'dpt-dg-progress' }, ...block.items.map((item, i) => {
        const max = item.max ?? 100;
        const pct = Math.max(0, Math.min(100, Math.round((Number(item.value) || 0) / (max || 1) * 100)));
        return h('div', { key: i, className: 'dpt-cc-meter' },
          h('div', { className: 'dpt-cc-meter-head' }, h('span', null, item.label), h('span', null, `${pct}%`)),
          h('div', { className: 'dpt-cc-track' }, h('span', { className: 'dpt-cc-fill', style: { width: `${pct}%` } })));
      }));
    }
    if (block.type === 'bars' && Array.isArray(block.items)) {
      const peak = Math.max(...block.items.map(item => Number(item.value) || 0), 1);
      return h('ul', { key: idx, className: 'dpt-cc-bars' }, ...block.items.map((item, i) =>
        h('li', { key: i },
          h('span', { className: 'dpt-cc-bar-label' }, item.label),
          h('span', { className: 'dpt-cc-bar-track' }, h('span', { className: 'dpt-cc-bar', style: { width: `${((Number(item.value) || 0) / peak) * 100}%` } })),
          h('span', { className: 'dpt-cc-bar-value' }, String(item.value)))));
    }
    if (block.type === 'table' && Array.isArray(block.columns) && Array.isArray(block.rows)) {
      return h('table', { key: idx, className: 'dpt-cc-table' },
        h('thead', null, h('tr', null, ...block.columns.map((col, i) => h('th', { key: i }, col)))),
        h('tbody', null, ...block.rows.map((row, r) => h('tr', { key: r }, ...(Array.isArray(row) ? row : []).map((cell, c) => h('td', { key: c }, String(cell ?? '')))))));
    }
    return null;
  }

  // Reusable card widget for reminder, bug_report, handoff, question, task_delegation, and ui_card.
  function GroupCardItem({ card, sessionId, compact = false, onBusyError, t }) {
    const [busy, setBusy] = React.useState(false);
    const [replyOpen, setReplyOpen] = React.useState(false);
    const [replyText, setReplyText] = React.useState('');

    async function decide(decision) {
      setBusy(true);
      try { await postAction(sessionId, { op: 'decide', cardId: card.id, decision }); }
      catch (err) { onBusyError?.(String(err?.message ?? err)); }
      finally { setBusy(false); }
    }

    async function submitReply(status = 'acknowledged') {
      const text = replyText.trim();
      if (!text) return;
      setBusy(true);
      try {
        await postAction(sessionId, { op: 'reply_card', cardId: card.id, from: 'user', text, status });
        setReplyText('');
        setReplyOpen(false);
      } catch (err) { onBusyError?.(String(err?.message ?? err)); }
      finally { setBusy(false); }
    }

    const pendingAuth = card.kind === 'task_delegation' && card.status === 'pending_auth';
    const canReply = !compact && card.kind !== 'ui_card' && !pendingAuth && card.status !== 'rejected';

    return h('article', { className: 'dpt-dg-card', 'data-kind': card.kind, 'data-tone': card.tone, 'data-compact': compact ? '' : undefined },
      h('header', { className: 'dpt-dg-card-head' },
        h('span', { className: 'dpt-dg-badge', 'data-tone': card.tone }, kindLabel(card.kind, t)),
        h('span', { className: 'dpt-dg-route' }, `${memberName(card.from, t)} → ${memberName(card.to, t)}`),
        h('span', { className: 'dpt-dg-status', 'data-status': card.status }, statusLabel(card.status, t))),
      h('div', { className: 'dpt-dg-card-title' }, card.title),
      card.severity ? h('div', { className: 'dpt-dg-meta' }, `${t('groupSeverity')}: ${card.severity}`) : null,
      card.summary ? h('p', { className: 'dpt-dg-summary' }, card.summary) : null,
      card.repro ? h('div', { className: 'dpt-cc-callout', 'data-tone': 'warn' }, card.repro) : null,
      Array.isArray(card.blocks) && card.blocks.length
        ? h('div', { className: 'dpt-dg-blocks' }, ...card.blocks.map(renderCardBlock))
        : null,
      Array.isArray(card.items) && card.items.length
        ? h('ul', { className: 'dpt-dg-items' }, ...card.items.map((item, index) =>
          h('li', { key: index, className: 'dpt-dg-item' },
            h('span', { className: 'dpt-dg-item-sec' }, item.section),
            h('span', null, item.text))))
        : null,
      Array.isArray(card.replies) && card.replies.length
        ? h('ul', { className: 'dpt-dg-replies' }, ...card.replies.slice(-4).map((rep, i) =>
          h('li', { key: i }, h('strong', null, `${memberName(rep.from, t)}: `), rep.text)))
        : null,
      pendingAuth ? h('div', { className: 'dpt-dg-actions' },
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: busy, onClick: () => { void decide('once'); } }, t('groupApproveOnce')),
        h('button', { type: 'button', className: 'dpt-btn', disabled: busy, onClick: () => { void decide('session'); } },
          tf(t, 'groupApproveSession', { from: memberName(card.from, t), to: memberName(card.to, t) })),
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-danger', disabled: busy, onClick: () => { void decide('reject'); } }, t('groupReject'))) : null,
      canReply && !replyOpen ? h('div', { className: 'dpt-dg-actions' },
        h('button', { type: 'button', className: 'dpt-link', onClick: () => setReplyOpen(true) }, t('groupReplyCard'))) : null,
      replyOpen ? h('div', { className: 'dpt-dg-reply-form' },
        h('input', { className: 'dpt-dg-input', value: replyText, placeholder: t('groupReplyPlaceholder'),
          onChange: e => setReplyText(e.target.value),
          onKeyDown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submitReply('acknowledged'); } } }),
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: busy || !replyText.trim(), onClick: () => { void submitReply('acknowledged'); } }, t('projectSend')),
        h('button', { type: 'button', className: 'dpt-btn', disabled: busy, onClick: () => setReplyOpen(false) }, t('projectCancel'))) : null);
  }

  // Top header button + floating popover (mounted in conversation.session.header.actions).
  function DeepGroupHeaderButton({ sessionId, useProjection, form, t }) {
    const preset = projectionValue(useProjection, 'agentPreset');
    const features = useFeatures(form);
    const active = preset === 'deep-ptc' && features.effective('deepGroup');
    const { state, clis } = useGroupState(active ? sessionId : undefined, useProjection);
    const [open, setOpen] = React.useState(false);
    const [busyMember, setBusyMember] = React.useState('');
    const [refreshing, setRefreshing] = React.useState(false);
    const [error, setError] = React.useState('');
    const btnRef = React.useRef(null);
    const popRef = React.useRef(null);
    const [anchor, setAnchor] = React.useState(null);

    React.useEffect(() => {
      if (!open) return undefined;
      void fetchClis(false).catch(() => {});
      void fetchState(sessionId).catch(() => {});
      const updatePos = () => {
        const rect = btnRef.current?.getBoundingClientRect?.();
        if (!rect) return;
        const width = 360;
        const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
        setAnchor({ top: Math.round(rect.bottom + 6), left: Math.round(left), width });
      };
      updatePos();
      const onDocClick = event => {
        if (btnRef.current?.contains?.(event.target) || popRef.current?.contains?.(event.target)) return;
        setOpen(false);
      };
      const onKey = event => { if (event.key === 'Escape') setOpen(false); };
      if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
      window.addEventListener('resize', updatePos);
      document.addEventListener('mousedown', onDocClick);
      document.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('resize', updatePos);
        document.removeEventListener('mousedown', onDocClick);
        document.removeEventListener('keydown', onKey);
      };
    }, [open, sessionId]);

    if (!active) return null;

    const awake = Array.isArray(state.awake) ? state.awake : CLI_IDS.filter(id => state.members?.[id]?.awake === true);
    const pendingCards = (state.cards ?? []).filter(card => card.kind === 'task_delegation' && card.status === 'pending_auth');
    const recentCards = (state.cards ?? []).filter(card => !(card.kind === 'task_delegation' && card.status === 'pending_auth')).slice(-5).reverse();
    const authRules = Object.values(state.authorizations ?? {});

    async function openMemberTab(memberId) {
      const label = t(MEMBER_TAB_KEY[memberId]);
      // Wait briefly for dynamic conversation.view registration to render its tab button.
      for (let i = 0; i < 8; i++) {
        const opened = await openTab(sessionId, node => node.textContent.trim() === label);
        if (opened) return true;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      return false;
    }

    async function wakeMember(memberId) {
      setError('');
      setBusyMember(memberId);
      try {
        await postAction(sessionId, { op: 'wake', member: memberId });
        setOpen(false);
        await openMemberTab(memberId);
      } catch (err) {
        setError(String(err?.message ?? err));
      } finally {
        setBusyMember('');
      }
    }

    async function sleepMember(memberId) {
      setError('');
      setBusyMember(memberId);
      try {
        await postAction(sessionId, { op: 'sleep', member: memberId });
      } catch (err) {
        setError(String(err?.message ?? err));
      } finally {
        setBusyMember('');
      }
    }

    async function revokeAuth(rule) {
      setError('');
      try { await postAction(sessionId, { op: 'auth', from: rule.from, to: rule.to, allow: false }); }
      catch (err) { setError(String(err?.message ?? err)); }
    }

    async function refreshClis() {
      setRefreshing(true);
      setError('');
      try { await fetchClis(true); }
      catch (err) { setError(String(err?.message ?? err)); }
      finally { setRefreshing(false); }
    }

    const cliRows = CLI_IDS.map(id => {
      const detected = clis.find(row => row.id === id) ?? { id, name: MEMBER_NAME[id], available: false, appOnly: false, path: '', note: '' };
      const runtime = state.members?.[id];
      return { ...detected, awake: runtime?.awake === true, status: runtime?.status ?? 'sleeping' };
    });

    const popover = open ? h('div', {
      ref: popRef,
      className: 'dpt-dg-popover',
      role: 'dialog',
      'aria-label': t('groupTitle'),
      style: anchor ? { position: 'fixed', top: `${anchor.top}px`, left: `${anchor.left}px`, width: `${anchor.width}px` } : undefined,
    },
    h('header', { className: 'dpt-dg-pop-head' },
      h('div', null,
        h('strong', null, t('groupTitle')),
        h('span', { className: 'dpt-dg-pop-sub' }, t('groupSubtitle'))),
      h('button', { type: 'button', className: 'dpt-link', disabled: refreshing, onClick: () => { void refreshClis(); } },
        refreshing ? t('groupRefreshing') : t('projectRefresh'))),
    error ? h('p', { className: 'dpt-side-note', role: 'alert', 'data-tone': 'error' }, error) : null,
    h('section', { className: 'dpt-dg-section' },
      h('div', { className: 'dpt-dg-sec-title' }, t('groupLocalClis')),
      h('ul', { className: 'dpt-dg-cli-list' }, ...cliRows.map(row =>
        h('li', { key: row.id, className: 'dpt-dg-cli-row', 'data-awake': row.awake ? '' : undefined, 'data-available': row.available ? '' : undefined },
          h('div', { className: 'dpt-dg-cli-info', title: row.path || row.note || '' },
            h('span', { className: 'dpt-agent-dot', 'data-state': row.awake ? (row.status === 'running' ? 'running' : 'completed') : 'idle' }),
            h('div', { className: 'dpt-dg-cli-text' },
              h('span', { className: 'dpt-dg-cli-name' }, row.name),
              h('span', { className: 'dpt-dg-cli-meta' },
                row.awake
                  ? (row.status === 'running' ? t('agentRunning') : t('groupAwake'))
                  : row.available ? t('groupInstalled') : (row.appOnly ? t('groupAppOnly') : t('groupNotFound'))),
              row.available && row.path ? h('span', { className: 'dpt-dg-cli-meta', title: row.path }, `${t('groupDetectedSource')}: ${row.source || 'path'}`) : null)),
          h('div', { className: 'dpt-dg-cli-btns' },
            row.awake
              ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', onClick: () => { setOpen(false); void openMemberTab(row.id); } }, t('groupOpenChat')),
                h('button', { type: 'button', className: 'dpt-btn', disabled: busyMember === row.id, onClick: () => { void sleepMember(row.id); } }, t('groupSleep')))
              : h('button', { type: 'button', className: 'dpt-btn', disabled: !row.available || busyMember === row.id, onClick: () => { void wakeMember(row.id); } },
                busyMember === row.id ? t('groupWaking') : t('groupWake'))))))),
    pendingCards.length ? h('section', { className: 'dpt-dg-section' },
      h('div', { className: 'dpt-dg-sec-title', 'data-tone': 'warn' }, tf(t, 'groupPendingAuthTitle', { count: pendingCards.length })),
      h('div', { className: 'dpt-dg-card-stack' }, ...pendingCards.map(card =>
        h(GroupCardItem, { key: card.id, card, sessionId, compact: true, onBusyError: setError, t })))) : null,
    authRules.length ? h('section', { className: 'dpt-dg-section' },
      h('div', { className: 'dpt-dg-sec-title' }, t('groupAuthRules')),
      h('ul', { className: 'dpt-dg-auth-list' }, ...authRules.map(rule =>
        h('li', { key: `${rule.from}->${rule.to}`, className: 'dpt-dg-auth-row' },
          h('span', null, `${memberName(rule.from, t)} → ${memberName(rule.to, t)}`),
          h('button', { type: 'button', className: 'dpt-link', onClick: () => { void revokeAuth(rule); } }, t('groupRevoke')))))) : null,
    recentCards.length ? h('section', { className: 'dpt-dg-section' },
      h('div', { className: 'dpt-dg-sec-title' }, t('groupRecentCards')),
      h('div', { className: 'dpt-dg-card-stack' }, ...recentCards.map(card =>
        h(GroupCardItem, { key: card.id, card, sessionId, compact: true, onBusyError: setError, t })))) : null) : null;

    return h('div', { className: 'dpt-dg-header', 'data-dpt-group-header': sessionId },
      h('button', {
        ref: btnRef,
        type: 'button',
        className: 'dpt-dg-trigger',
        'aria-expanded': open,
        'aria-haspopup': 'dialog',
        'data-active': awake.length > 0 ? '' : undefined,
        'data-pending': pendingCards.length > 0 ? '' : undefined,
        title: t('groupTriggerHint'),
        onClick: () => setOpen(v => !v),
      },
      h(GroupIcon, null),
      h('span', null, t('groupTitle')),
      awake.length > 0 ? h('span', { className: 'dpt-dg-count' }, String(awake.length)) : null,
      pendingCards.length > 0 ? h('span', { className: 'dpt-dg-alert-dot', 'aria-label': tf(t, 'groupPendingAuthTitle', { count: pendingCards.length }) }, String(pendingCards.length)) : null),
      popover && typeof document !== 'undefined' && typeof ReactDOM?.createPortal === 'function'
        ? ReactDOM.createPortal(popover, document.body)
        : popover);
  }

  // Dedicated chat view for an awakened CLI (`Codex 对话`, `Claude 对话`, `Antigravity 对话`).
  function GroupChatView({ member, sessionId, useProjection, t }) {
    const { state } = useGroupState(sessionId, useProjection);
    const [draft, setDraft] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const [error, setError] = React.useState('');
    const [cardFormOpen, setCardFormOpen] = React.useState(false);
    const [cardKind, setCardKind] = React.useState('reminder');
    const [cardTo, setCardTo] = React.useState('dsh');
    const [cardTitle, setCardTitle] = React.useState('');
    const [cardSummary, setCardSummary] = React.useState('');
    const listRef = React.useRef(null);

    const memberState = state.members?.[member] ?? { id: member, awake: false, status: 'sleeping' };
    const messages = Array.isArray(state.threads?.[member]) ? state.threads[member] : [];
    const cardsById = new Map((state.cards ?? []).map(c => [c.id, c]));
    const stream = state.streams?.[member];
    const running = memberState.status === 'running' || sending;

    React.useEffect(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [messages.length, stream?.text?.length]);

    async function send() {
      const text = draft.trim();
      if (!text || running) return;
      setError('');
      setSending(true);
      setDraft('');
      try {
        await postAction(sessionId, { op: 'send', member, text });
      } catch (err) {
        setDraft(text);
        setError(String(err?.message ?? err));
      } finally {
        setSending(false);
      }
    }

    async function stop() {
      try { await postAction(sessionId, { op: 'interrupt', member }); }
      catch (err) { setError(String(err?.message ?? err)); }
    }

    async function clear() {
      setError('');
      try { await postAction(sessionId, { op: 'clear', member }); }
      catch (err) { setError(String(err?.message ?? err)); }
    }

    async function sleep() {
      setError('');
      try {
        await postAction(sessionId, { op: 'sleep', member });
        await openTab(sessionId, (_tab, idx) => idx === 0);
      } catch (err) { setError(String(err?.message ?? err)); }
    }

    async function submitCard(event) {
      event.preventDefault();
      if (!cardTitle.trim()) return;
      setError('');
      try {
        if (cardKind === 'task_delegation') {
          await postAction(sessionId, {
            op: 'delegate',
            from: member,
            to: cardTo,
            title: cardTitle.trim(),
            goals: [cardSummary.trim() || cardTitle.trim()],
            summary: cardSummary.trim(),
          });
        } else {
          await postAction(sessionId, {
            op: 'send_card',
            from: member,
            to: cardTo,
            kind: cardKind,
            title: cardTitle.trim(),
            summary: cardSummary.trim(),
          });
        }
        setCardTitle('');
        setCardSummary('');
        setCardFormOpen(false);
      } catch (err) {
        setError(String(err?.message ?? err));
      }
    }

    const peerTargets = ['dsh', ...CLI_IDS.filter(id => id !== member), 'all'];

    return h('div', { className: 'dpt-dg-chat', 'data-dpt-group-chat': member },
      h('header', { className: 'dpt-dg-chat-head' },
        h('div', { className: 'dpt-dg-chat-ident' },
          h('span', { className: 'dpt-agent-dot', 'data-state': running ? 'running' : memberState.status === 'error' ? 'failed' : 'completed' }),
          h('strong', null, MEMBER_NAME[member] ?? member),
          h('span', { className: 'dpt-dg-pill' }, t('groupMcpSynced')),
          memberState.nativeSessionId
            ? h('span', { className: 'dpt-dg-session-tag', title: memberState.nativeSessionId }, `#${memberState.nativeSessionId.slice(0, 8)}`)
            : null),
        h('div', { className: 'dpt-dg-chat-tools' },
          h('button', { type: 'button', className: 'dpt-btn', onClick: () => setCardFormOpen(v => !v) }, t('groupComposeCard')),
          h('button', { type: 'button', className: 'dpt-btn', disabled: running, onClick: () => { void clear(); } }, t('groupClear')),
          h('button', { type: 'button', className: 'dpt-btn', onClick: () => { void sleep(); } }, t('groupSleep')))),

      cardFormOpen ? h('form', { className: 'dpt-dg-card-composer', onSubmit: submitCard },
        h('div', { className: 'dpt-dg-card-composer-row' },
          h('select', { className: 'dpt-sound-select', value: cardKind, onChange: e => setCardKind(e.target.value) },
            h('option', { value: 'reminder' }, t('groupKindReminder')),
            h('option', { value: 'bug_report' }, t('groupKindBug')),
            h('option', { value: 'handoff' }, t('groupKindHandoff')),
            h('option', { value: 'task_delegation' }, t('groupKindDelegation'))),
          h('select', { className: 'dpt-sound-select', value: cardTo, onChange: e => setCardTo(e.target.value) },
            ...peerTargets.filter(id => !(cardKind === 'task_delegation' && id === 'all')).map(id =>
              h('option', { key: id, value: id }, memberName(id, t))))),
        h('input', { className: 'dpt-dg-input', value: cardTitle, required: true, placeholder: t('groupCardTitlePlaceholder'), onChange: e => setCardTitle(e.target.value) }),
        h('textarea', { className: 'dpt-dg-textarea', rows: 2, value: cardSummary, placeholder: t('groupCardBodyPlaceholder'), onChange: e => setCardSummary(e.target.value) }),
        h('div', { className: 'dpt-dg-actions' },
          h('button', { type: 'submit', className: 'dpt-btn dpt-btn-primary' }, t('projectSend')),
          h('button', { type: 'button', className: 'dpt-btn', onClick: () => setCardFormOpen(false) }, t('projectCancel')))) : null,

      h('div', { ref: listRef, className: 'dpt-dg-messages' },
        messages.length === 0 && !stream
          ? h('div', { className: 'dpt-dg-empty' },
            h('strong', null, tf(t, 'groupEmptyTitle', { name: MEMBER_NAME[member] ?? member })),
            h('p', null, t('groupEmptyHint')))
          : null,
        ...messages.map(msg => {
          if (msg.role === 'card') {
            const card = cardsById.get(msg.cardId);
            if (!card) return null;
            return h('div', { key: msg.id, className: 'dpt-dg-msg-card' },
              h(GroupCardItem, { card, sessionId, onBusyError: setError, t }));
          }
          return h('div', { key: msg.id, className: 'dpt-dg-msg', 'data-role': msg.role },
            h('div', { className: 'dpt-dg-msg-meta' },
              h('span', null, msg.role === 'user' ? t('projectYou') : (MEMBER_NAME[member] ?? member)),
              Array.isArray(msg.tools) && msg.tools.length
                ? h('span', { className: 'dpt-dg-tools-used' }, msg.tools.slice(-4).join(' · '))
                : null),
            h('div', { className: 'dpt-dg-msg-body' }, msg.text));
        }),
        stream ? h('div', { className: 'dpt-dg-msg', 'data-role': 'assistant', 'data-streaming': '' },
          h('div', { className: 'dpt-dg-msg-meta' },
            h('span', null, MEMBER_NAME[member] ?? member),
            h('span', { className: 'dpt-dg-streaming-tag' }, t('agentRunning')),
            Array.isArray(stream.tools) && stream.tools.length
              ? h('span', { className: 'dpt-dg-tools-used' }, stream.tools.slice(-4).join(' · '))
              : null),
          h('div', { className: 'dpt-dg-msg-body' }, stream.text || '…')) : null),

      error || memberState.lastError
        ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error || memberState.lastError)
        : null,

      h('div', { className: 'dpt-dg-composer' },
        h('textarea', {
          className: 'dpt-dg-composer-input',
          rows: 2,
          value: draft,
          placeholder: tf(t, 'groupInputPlaceholder', { name: MEMBER_NAME[member] ?? member }),
          onChange: e => setDraft(e.target.value),
          onKeyDown: e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          },
        }),
        running
          ? h('button', { type: 'button', className: 'dpt-btn dpt-btn-danger', onClick: () => { void stop(); } }, t('cardStopDefault'))
          : h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: !draft.trim(), onClick: () => { void send(); } }, t('projectSend'))));
  }

  return {
    GROUP_COMMAND,
    CLI_IDS,
    MEMBER_TAB_KEY,
    GROUP_STORE: STORE,
    DeepGroupHeaderButton,
    GroupChatView,
  };
}
