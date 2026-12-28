export function createGroupHeader({ React, h, ReactDOM, tf, projectionValue, useFeatures, openTab,
  CLI_IDS, MEMBER_NAME, MEMBER_TAB_KEY, memberName, GroupCardItem, useGroupState, fetchClis, fetchState, postAction }) {
  const GroupIcon = ({ size = 14 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('circle', { cx: 5, cy: 5.5, r: 2.2, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('circle', { cx: 11.2, cy: 5.5, r: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', { d: 'M1.8 13c.4-2.2 1.8-3.3 3.2-3.3s2.8 1.1 3.2 3.3M8.8 12.8c.3-1.7 1.3-2.6 2.5-2.6 1.2 0 2.2.9 2.5 2.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }));

  // Top header button + floating popover (mounted in conversation.session.header.actions).
  function DeepGroupHeaderButton({ sessionId, useProjection, form, t }) {
    const preset = projectionValue(useProjection, 'agentPreset');
    const taskState = projectionValue(useProjection, 'deepPtcTask');
    const cardsState = projectionValue(useProjection, 'deepPtcCards');
    const sideSession = taskState?.side === true || cardsState?.side === true;
    const features = useFeatures(form);
    const active = preset === 'deep-ptc' && !sideSession && features.effective('deepGroup');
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
        const width = Math.min(360, window.innerWidth - 24);
        const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
        // In the advanced controls this trigger can sit at the bottom of the screen.
        const above = rect.top - 18;
        const below = window.innerHeight - rect.bottom - 18;
        const up = above > below;
        setAnchor({ position: 'fixed', boxSizing: 'border-box', left: Math.round(left), width,
          ...(up ? { bottom: Math.round(window.innerHeight - rect.top + 6) } : { top: Math.round(rect.bottom + 6) }),
          maxHeight: Math.min(560, window.innerHeight * .76, Math.max(above, below)),
        });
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
    const waitsForUser = card => (card.kind === 'task_delegation' || card.kind === 'cli_approval') && card.status === 'pending_auth';
    const pendingCards = (state.cards ?? []).filter(waitsForUser);
    const system = state.team?.system;
    const systemCount = Number(system?.status === 'pending') +
      (system?.dispatches?.filter(d => d.stage === 'uncertain').length ?? 0);
    const pendingCount = pendingCards.length + systemCount;
    const recentCards = (state.cards ?? []).filter(card => !waitsForUser(card)).slice(-5).reverse();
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
      return {
        ...detected,
        awake: runtime?.awake === true,
        status: runtime?.status ?? 'sleeping',
        processRunning: runtime?.processRunning === true,
      };
    });
    const wsInfo = state.workspaceInfo;
    const localBlocked = wsInfo?.localAvailable === false;
    const localBlockText = localBlocked
      ? (wsInfo.kind === 'remote' ? tf(t, 'groupRemoteBlocked', { host: wsInfo.host || 'remote' }) : (wsInfo.reason || t('groupWorkspaceUnknown')))
      : '';
    const isPaused = state.execution?.state === 'paused' || state.execution?.state === 'unavailable';

    const popover = open ? h('div', {
      ref: popRef,
      className: 'dpt-dg-popover',
      'data-plugin': 'dsh-deep-ptc-mode',
      'data-dpt-group-dialog': sessionId,
      role: 'dialog',
      'aria-label': t('groupTitle'),
      style: anchor,
    },
    h('header', { className: 'dpt-dg-pop-head' },
      h('div', null,
        h('strong', null, t('groupTitle')),
        h('span', { className: 'dpt-dg-pop-sub' }, t('groupSubtitle'))),
      h('button', { type: 'button', className: 'dpt-link', disabled: refreshing, onClick: () => { void refreshClis(); } },
        refreshing ? t('groupRefreshing') : t('projectRefresh'))),
    error ? h('p', { className: 'dpt-side-note', role: 'alert', 'data-tone': 'error' }, error) : null,
    system && system.status !== 'none' ? h('button', { type: 'button', className:'dpt-btn', onClick: async () => {
      setOpen(false);
      await openTab(sessionId, node => node.textContent.trim() === t('teamTab'));
    } }, 'Group System · ', t(systemCount && system.status !== 'pending' ? 'gs_unresolved' : 'gs_' + system.status), ' →') : null,
    localBlocked ? h('div', { className: 'dpt-dg-banner', role: 'status', 'data-dpt-group-remote-banner': '' }, localBlockText) : null,
    isPaused ? h('div', { className: 'dpt-dg-banner', role: 'status', 'data-dpt-group-paused-banner': '' },
      state.execution?.reason ? `${t('groupPausedNotice')} (${state.execution.reason})` : t('groupPausedNotice')) : null,
    h('section', { className: 'dpt-dg-section' },
      h('div', { className: 'dpt-dg-sec-title' }, t('groupLocalClis')),
      h('ul', { className: 'dpt-dg-cli-list' }, ...cliRows.map(row =>
        h('li', { key: row.id, className: 'dpt-dg-cli-row', 'data-awake': row.awake ? '' : undefined, 'data-available': row.available ? '' : undefined },
          h('div', { className: 'dpt-dg-cli-info', title: row.path || row.note || '' },
            h('span', { className: 'dpt-agent-dot', 'data-state': row.awake ? ((row.status === 'running' || row.processRunning) ? 'running' : 'completed') : 'idle' }),
            h('div', { className: 'dpt-dg-cli-text' },
              h('span', { className: 'dpt-dg-cli-name' }, row.name),
              h('span', { className: 'dpt-dg-cli-meta' },
                row.awake
                  ? ((row.status === 'running' || row.processRunning)
                    ? (isPaused ? t('groupProcessStillRunning') : t('agentRunning'))
                    : t('groupAwake'))
                  : row.available ? t('groupInstalled') : row.appOnly ? t(row.id === 'opencode' ? 'groupOpenCodeAppOnly' : 'groupAppOnly')
                    : row.source === 'probe-error' ? t('groupProbeFailed')
                    : row.source === 'invalid-path' ? t('groupInvalidPath') : t('groupNotFound')),
              row.available && row.path ? h('span', { className: 'dpt-dg-cli-meta', title: row.path }, `${t('groupDetectedSource')}: ${row.source || 'path'}`) : null)),
          h('div', { className: 'dpt-dg-cli-btns' },
            row.awake
              ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', onClick: () => { setOpen(false); void openMemberTab(row.id); } }, t('groupOpenChat')),
                h('button', { type: 'button', className: 'dpt-btn', disabled: busyMember === row.id, onClick: () => { void sleepMember(row.id); } }, t('groupSleep')))
              : h('button', { type: 'button', className: 'dpt-btn', disabled: localBlocked || !row.available || busyMember === row.id, onClick: () => { void wakeMember(row.id); } },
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
        'data-pending': pendingCount > 0 ? '' : undefined,
        title: t('groupTriggerHint'),
        onClick: () => setOpen(v => !v),
      },
      h(GroupIcon, null),
      h('span', null, t('groupTitle')),
      awake.length > 0 ? h('span', { className: 'dpt-dg-count' }, String(awake.length)) : null,
      pendingCount > 0 ? h('span', { className: 'dpt-dg-alert-dot', 'aria-label': tf(t, 'groupPendingAuthTitle', { count: pendingCount }) }, String(pendingCount)) : null),
      popover && typeof document !== 'undefined' && typeof ReactDOM?.createPortal === 'function'
        ? ReactDOM.createPortal(popover, document.body)
        : popover);
  }

  return { DeepGroupHeaderButton };
}
