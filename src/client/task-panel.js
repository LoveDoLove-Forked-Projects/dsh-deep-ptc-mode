// This conversation's task card outside the chat: the composer dock (the task in force, its progress,
// and explicit pause/resume controls), the side-panel task control banner, and the task group of the
// 特点卡片 view (status, items, version history, and a read-only task brief from releases before 2.8.2).
// Pause/resume calls `/deep-ptc-task-control` and trusts the `deepPtcTask` projection receipt as truth.
export function createTaskPanel({ Editor, React, h, tf, projectionValue, useFeatures, ItemGroups, commandError, waitingVersions }) {
  const TASK_CONTROL_COMMAND_NAME = 'deep-ptc-task-control';
  const stroke = { stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' };
  const svg = (size, children) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true' }, ...children);
  const TaskIcon = () => svg(14, [h('rect', { key: 1, x: 3, y: 2.5, width: 10, height: 11, rx: 2, ...stroke }),
    h('path', { key: 2, d: 'm5.5 6.5 1.2 1.2 2.3-2.4M5.5 10.5h5', ...stroke })]);

  const STATUS_KEY = { pending: 'taskStatus_pending', confirmed: 'taskStatus_confirmed', 'was-confirmed': 'taskStatus_wasConfirmed',
    done: 'taskStatus_done', dropped: 'taskStatus_dropped' };

  /** The task in force: the newest version's items with their progress (liveItems() on the server). */
  function liveItems(state) {
    const version = state?.versions?.at(-1);
    if (!version) return [];
    return version.items.map(item => state.progress?.[item.id] ? { ...item, done: state.progress[item.id] } : item);
  }
  function checks(items) {
    const rows = items.filter(item => item.section === 'goal' || item.section === 'acceptance');
    return { done: rows.filter(item => item.done).length, total: rows.length };
  }

  /**
   * Derive explicit execution display state strictly from `deepPtcTask` and `deepPtcCards` projections.
   * Never infers wait or pause semantics from free text or chat messages.
   */
  function describeTaskExecution(state, cardsState, features, sleep) {
    const status = state?.status ?? 'none';
    const hasHold = Boolean(state?.hold && typeof state.hold === 'object');
    const holdReason = hasHold && typeof state.hold.reason === 'string' ? state.hold.reason.trim() : '';
    const holdSource = hasHold && typeof state.hold.source === 'string' ? state.hold.source.trim() : '';
    const waitingList = cardsState && typeof waitingVersions === 'function' ? waitingVersions(cardsState, features) : [];
    const waitingCount = waitingList.filter(version => version?.to !== 'parent').length;
    const isStopped = !hasHold && state?.paused === true;
    const isSubagent = state?.delegated === true;
    const isSide = state?.side === true || cardsState?.side === true;
    const needsReconfirm = status === 'was-confirmed';
    const inForce = status === 'confirmed' || status === 'was-confirmed';
    // A revision draft hides the previous task, but its sleep lock still needs a cancellation path.
    const canCancel = inForce || (status === 'pending' && !!state.current && !!sleep?.taskOpen);
    const rev = Number.isSafeInteger(state?.rev) ? state.rev : 0;
    const editing = !!state?.editing;
    const execKind = editing || hasHold ? 'paused'
      : waitingCount > 0 ? 'waiting'
      : isStopped ? 'stopped'
      : status === 'confirmed' ? 'active'
      : 'none';
    return {
      status, rev, editing, hasHold, holdReason, holdSource, waitingCount, isStopped, isSubagent, isSide, needsReconfirm, inForce, canCancel, execKind,
    };
  }

  function sourceText(source, t) {
    const key = { card: 'taskHoldSource_card', panel: 'taskHoldSource_panel', tui: 'taskHoldSource_tui', model: 'taskHoldSource_model' }[source];
    return key ? t(key) : '';
  }

  /**
   * Manage `/deep-ptc-task-control` invocation with synchronous duplicate-click prevention,
   * session-switch reset, and projection-receipt reconciliation (rejecting stale rev updates).
   */
  function useTaskControl({ sessionId, exec, runTaskControl, t }) {
    const [pending, setPending] = React.useState(null);
    const [error, setError] = React.useState('');
    const lockRef = React.useRef(null);
    const latestRef = React.useRef({ sessionId, rev: exec.rev, hasHold: exec.hasHold, status: exec.status });
    latestRef.current = { sessionId, rev: exec.rev, hasHold: exec.hasHold, status: exec.status };

    React.useEffect(() => {
      lockRef.current = null;
      setPending(null);
      setError('');
    }, [sessionId]);

    React.useEffect(() => {
      const req = lockRef.current;
      if (!req || req.sessionId !== sessionId) return;
      // Ignore stale projections older than the sent revision.
      if (exec.rev < req.rev) return;
      const expectedHold = req.op === 'pause';
      const terminal = exec.status === 'done' || exec.status === 'dropped' || exec.status === 'was-confirmed';
      const reflected = (exec.hasHold === expectedHold && (exec.rev > req.rev || req.settled)) || (terminal && exec.rev > req.rev);
      if (reflected) {
        lockRef.current = null;
        setPending(null);
      }
    }, [sessionId, exec.rev, exec.hasHold, exec.status]);

    const sendControl = React.useCallback(async (op, extra) => {
      if (lockRef.current || !sessionId || typeof runTaskControl !== 'function') return;
      const sentRev = latestRef.current.rev;
      const req = { op, rev: sentRev, sessionId, settled: false };
      lockRef.current = req;
      setPending(req);
      setError('');
      try {
        const result = await runTaskControl({ ...extra, op, sessionId, rev: sentRev, via: 'panel' });
        if (lockRef.current !== req) return;
        const message = typeof commandError === 'function' ? commandError(result, t) : (result?.ok === false ? (result.error?.message ?? 'failed') : undefined);
        if (message) {
          lockRef.current = null;
          setPending(null);
          setError(message);
          return;
        }
        req.settled = true;
        const latest = latestRef.current;
        const expectedHold = op === 'pause';
        if (op.endsWith('edit') || op === 'request-drop' || (latest.sessionId === sessionId && latest.rev >= sentRev && (latest.hasHold === expectedHold || latest.rev > sentRev))) {
          lockRef.current = null;
          setPending(null);
        }
      } catch (err) {
        if (lockRef.current !== req) return;
        lockRef.current = null;
        setPending(null);
        setError(String(err?.message ?? err));
      }
    }, [sessionId, runTaskControl, t]);

    const isPending = Boolean(pending && pending.sessionId === sessionId);
    return { pending: isPending ? pending : null, error, sendControl };
  }

  function execBadge(exec, t) {
    if (exec.execKind === 'paused') return h('span', { className: 'dpt-taskdock-state', 'data-exec': 'paused', role: 'status' }, t('taskExecPaused'));
    if (exec.execKind === 'waiting') return h('span', { className: 'dpt-taskdock-state', 'data-exec': 'waiting', role: 'status' }, t('taskExecWaiting'));
    if (exec.execKind === 'stopped') return h('span', { className: 'dpt-taskdock-state', 'data-exec': 'stopped', role: 'status' }, t('taskExecStopped'));
    if (exec.execKind === 'active') return h('span', { className: 'dpt-taskdock-state', 'data-exec': 'active', role: 'status' }, t('taskExecActive'));
    return null;
  }

  function controlActionButton(props) {
    const { exec, pending, sendControl, canControl, t } = props;
    const control = pauseOrResume(props);
    if (!canControl || !exec.canCancel) return control;
    return h(React.Fragment, null, control, h('button', {
      type: 'button', className: 'dpt-btn', 'data-dpt-task-op': 'request-drop',
      disabled: Boolean(pending), onClick: () => { void sendControl('request-drop'); },
    }, t('taskCancelBtn')));
  }

  function pauseOrResume({ exec, pending, sendControl, canControl, t }) {
    if (!canControl || exec.isSubagent || exec.isSide) return null;
    if (exec.editing) return null;
    if (exec.hasHold) {
      const blocked = exec.needsReconfirm || exec.waitingCount > 0;
      const busy = pending?.op === 'resume';
      return h('button', {
        type: 'button',
        className: 'dpt-btn dpt-btn-primary',
        'data-dpt-task-op': 'resume',
        'aria-busy': busy ? 'true' : undefined,
        disabled: Boolean(pending) || blocked,
        title: exec.needsReconfirm ? t('taskReconfirmBeforeResume') : exec.waitingCount > 0 ? t('taskWaitingHint') : undefined,
        onClick: () => { void sendControl('resume'); },
      }, busy ? t('taskResuming') : t('taskResumeBtn'));
    }
    if (exec.status === 'confirmed') {
      const busy = pending?.op === 'pause';
      return h('button', {
        type: 'button',
        className: 'dpt-btn',
        'data-dpt-task-op': 'pause',
        'aria-busy': busy ? 'true' : undefined,
        disabled: Boolean(pending),
        onClick: () => { void sendControl('pause'); },
      }, busy ? t('taskPausing') : t('taskPauseBtn'));
    }
    return null;
  }

  function reasonLine(exec, canControl, t) {
    const parts = [];
    if (exec.hasHold) {
      const generic = !exec.holdReason || exec.holdReason === 'paused by the user' || exec.holdReason === 'the user asked to wait';
      parts.push(generic ? t('taskWaitForResume') : tf(t, 'taskHoldReason', { reason: exec.holdReason }));
      if (exec.inForce) parts.push(t('taskInForce'));
      if (exec.needsReconfirm) parts.push(t('taskReconfirmBeforeResume'));
      if (exec.waitingCount > 0) parts.push(t('taskWaitingHint'));
    } else if (exec.waitingCount > 0) {
      parts.push(t('taskWaitingHint'));
    } else if (exec.isStopped) {
      parts.push(t('taskStoppedHint'));
    }
    if (exec.isSubagent && (exec.hasHold || exec.isStopped)) {
      parts.push(t('taskDelegatedReadonly'));
    } else if (!exec.isSubagent && !exec.isSide && !canControl && (exec.hasHold || exec.isStopped)) {
      parts.push(t('taskControlUnavailable'));
    }
    if (!parts.length) return null;
    const source = exec.hasHold ? sourceText(exec.holdSource, t) : '';
    return h('div', { className: 'dpt-taskdock-reason', 'data-exec': exec.execKind },
      h('span', { className: 'dpt-taskdock-reason-text' }, parts.join(' · ')),
      source ? h('span', { className: 'dpt-taskdock-reason-meta' }, source) : null);
  }

  function TaskDock({ sessionId, useProjection, runTaskControl, form, t }) {
    const preset = projectionValue(useProjection, 'agentPreset');
    const state = projectionValue(useProjection, 'deepPtcTask');
    const cardsState = projectionValue(useProjection, 'deepPtcCards');
    const sleep = projectionValue(useProjection, 'deepPtcSleep');
    const features = useFeatures(form);
    const [open, setOpen] = React.useState(false);
    const exec = describeTaskExecution(state, cardsState, features, sleep);
    const canControl = !exec.isSubagent && !exec.isSide && Boolean(sessionId) && typeof runTaskControl === 'function';
    const { pending, error, sendControl } = useTaskControl({ sessionId, exec, runTaskControl, t });

    if (preset && preset !== 'deep-ptc') return null;
    if (exec.isSide) return null;
    const status = state?.status;
    if (!exec.canCancel && !exec.hasHold && !exec.editing) return null;
    const enabled = features.effective('taskSystem');
    const items = exec.inForce ? liveItems(state) : [];
    const editor = Editor && canControl && exec.editing ? h(Editor, { key: sessionId + ':' + state.editing.seq, sessionId, state, items, t,
      pending, sendControl, run: runTaskControl, disabled: !enabled }) : null;
    const failure = error ? h('p', { className: 'dpt-taskdock-error', role: 'alert' }, error) : null;
    // Preserve the keyed editor across setting changes until the user explicitly discards it.
    if (!enabled) return editor ? h('section', { className: 'dpt-taskdock' }, failure, editor) : null;
    const progress = checks(items);
    const running = sleep?.phase === 'running' && !exec.hasHold && !exec.isStopped;
    const actionBtn = controlActionButton({ exec, pending, sendControl, canControl, t });
    const showWaitingAlso = exec.hasHold && exec.waitingCount > 0;
    const reason = reasonLine(exec, canControl, t);

    return h('section', {
      className: 'dpt-taskdock',
      'data-open': open ? '' : undefined,
      'data-status': status,
      'data-exec': exec.execKind,
      'aria-label': t('taskTitle'),
    },
    h('div', { className: 'dpt-taskdock-bar' },
      items.length ? h('button', { type: 'button', className: 'dpt-taskdock-head', 'aria-expanded': open, onClick: () => setOpen(!open) },
        h('span', { className: 'dpt-taskdock-lead', 'aria-hidden': 'true' }, h(TaskIcon)),
        h('span', { className: 'dpt-taskdock-label' }, state.current ? tf(t, 'taskVersion', { v: state.current }) : t('taskTitle')),
        h('span', { className: 'dpt-taskdock-text', title: state.title }, state.title),
        state.versions?.at(-1)?.via === 'auto' ? h('span', { className: 'dpt-taskdock-progress' }, t('taskAuto')) : null,
        running ? h('span', { className: 'dpt-taskdock-progress' }, t('sleepRunning')) : null,
        status === 'was-confirmed' ? h('span', { className: 'dpt-taskdock-progress', 'data-warn': '' }, t('taskStatus_wasConfirmed')) : null,
        progress.total > 0 && h('span', { className: 'dpt-taskdock-progress', 'data-done': progress.done === progress.total ? '' : undefined },
          tf(t, 'taskChecks', progress)),
        h('span', { className: 'dpt-taskdock-chevron', 'aria-hidden': 'true' }, svg(14, [h('path', { key: 1, d: open ? 'm4 6 4 4 4-4' : 'm4 10 4-4 4 4', ...stroke })])))
        : h('div', { className: 'dpt-taskdock-head', style: {cursor:'default'} }, t('sessionExecution')),
      (exec.execKind !== 'none' && (!exec.isSubagent || exec.hasHold || exec.isStopped)) || actionBtn
        ? h('div', { className: 'dpt-taskdock-ctl' },
          execBadge(exec, t),
          showWaitingAlso ? h('span', { className: 'dpt-taskdock-state', 'data-exec': 'waiting', role: 'status' }, t('taskExecWaiting')) : null,
          Editor && canControl && !exec.editing && status === 'confirmed' && !exec.waitingCount
            ? h('button', { type: 'button', className: 'dpt-btn', disabled: !!pending, onClick: () => sendControl('edit') }, t('editStart')) : null,
          actionBtn)
        : null),
    progress.total > 0 ? h('div', { className: 'dpt-task-meter', role: 'progressbar',
      'aria-label': tf(t, 'taskChecks', progress), 'aria-valuenow': progress.done, 'aria-valuemin': 0, 'aria-valuemax': progress.total },
      h('span', { style: { width: (100 * progress.done / progress.total) + '%' } })) : null,
    reason,
    failure,
    editor,
    open && items.length ? h('div', { className: 'dpt-taskdock-body dpt-tb' }, h(ItemGroups, { items, t })) : null);
  }

  /** Compact task execution control banner rendered inside DeepPtcPanel (sidecar / sidebar tab / narrow peek). */
  function TaskControlBanner({ sessionId, useProjection, runTaskControl, form, t }) {
    const preset = projectionValue(useProjection, 'agentPreset');
    const state = projectionValue(useProjection, 'deepPtcTask');
    const cardsState = projectionValue(useProjection, 'deepPtcCards');
    const features = useFeatures(form);
    const exec = describeTaskExecution(state, cardsState, features, projectionValue(useProjection, 'deepPtcSleep'));
    const canControl = !exec.isSubagent && !exec.isSide && Boolean(sessionId) && typeof runTaskControl === 'function';
    const { pending, error, sendControl } = useTaskControl({ sessionId, exec, runTaskControl, t });

    if (preset !== 'deep-ptc' || !features.effective('taskSystem') || exec.isSide) return null;
    if (!state || (!exec.canCancel && !exec.hasHold && !exec.isStopped)) return null;
    const actionBtn = controlActionButton({ exec, pending, sendControl, canControl, t });
    const showWaitingAlso = exec.hasHold && exec.waitingCount > 0;
    const reason = reasonLine(exec, canControl, t);

    return h('div', {
      className: 'dpt-task-ctrl-card',
      'data-dpt-task-control': sessionId || '',
      'data-exec': exec.execKind,
      'data-status': exec.status,
    },
    h('div', { className: 'dpt-task-ctrl-top' },
      h('span', { className: 'dpt-task-ctrl-title', title: state.title || '' },
        state.current ? `${tf(t, 'taskVersion', { v: state.current })}${state.title ? ' · ' + state.title : ''}` : t('sessionExecution')),
      h('div', { className: 'dpt-task-ctrl-actions' },
        execBadge(exec, t),
        showWaitingAlso ? h('span', { className: 'dpt-taskdock-state', 'data-exec': 'waiting', role: 'status' }, t('taskExecWaiting')) : null,
        actionBtn)),
    reason,
    error ? h('p', { className: 'dpt-taskdock-error', role: 'alert' }, error) : null);
  }

  function History({ state, t }) {
    const versions = state.versions ?? [];
    if (versions.length < 2 && !state.closed) return null;
    return h('details', { className: 'dpt-tb-manage' },
      h('summary', null, tf(t, 'taskHistory', { count: versions.length })),
      h('ol', { className: 'dpt-tb-msgs' }, ...versions.slice().reverse().map(version => h('li', { key: version.v, className: 'dpt-tb-msg' },
        h('div', { className: 'dpt-tb-msg-head' },
          h('span', { className: 'dpt-tb-id' }, 'v' + version.v),
          h('span', null, t('taskVia_' + (version.via ?? 'new'))),
          h('span', { className: 'dpt-tb-msg-cover' }, tf(t, 'taskItemCount', { count: version.items.length }))),
        version.via === 'editor' ? h(ItemGroups, { items: version.items, t })
          : version.note ? h('span', { className: 'dpt-tb-quote' }, version.note) : null))));
  }

  /** A task brief from 2.8.1 or earlier: shown as it was, read-only. */
  function LegacyBrief({ brief, t }) {
    const items = brief?.items ?? [];
    if (!items.length) return null;
    return h('details', { className: 'dpt-tb-manage' },
      h('summary', null, t('taskLegacyBrief')),
      h('ul', { className: 'dpt-tb-items' }, ...items.map(item => h('li', { key: item.id, className: 'dpt-tb-item', 'data-status': item.status },
        h('span', { className: 'dpt-tb-id' }, item.id), h('span', { className: 'dpt-tb-text' }, item.text)))));
  }

  /** The 特点卡片 view's first group: this conversation's task. */
  function TaskProjectSection({ useProjection, form, t }) {
    const state = projectionValue(useProjection, 'deepPtcTask');
    const cardsState = projectionValue(useProjection, 'deepPtcCards');
    const brief = projectionValue(useProjection, 'deepPtcBrief');
    const features = useFeatures(form);
    if (!state && !brief) return null;
    const exec = describeTaskExecution(state, cardsState, features);
    const items = liveItems(state);
    const draft = state?.draft?.items ?? [];
    const status = state?.status ?? 'none';
    return h('section', { className: 'dpt-pv-group', 'aria-label': t('taskTitle') },
      h('h3', { className: 'dpt-pv-group-title' }, t('taskTitle'),
        h('span', { className: 'dpt-pv-tally' }, exec.editing ? t('taskEditing') : status === 'confirmed' && state.versions?.at(-1)?.via === 'auto'
          ? t('taskAuto') : STATUS_KEY[status] ? t(STATUS_KEY[status]) : t('taskThisConversation')),
        exec.hasHold || exec.isStopped ? execBadge(exec, t) : null),
      exec.hasHold && exec.holdReason ? h('p', { className: 'dpt-pv-warn' }, tf(t, 'taskHoldReason', { reason: exec.holdReason })) : null,
      items.length > 0 ? h('div', { className: 'dpt-cc dpt-tb', 'data-readonly': '' },
        h('header', { className: 'dpt-cc-head' }, h('div', { className: 'dpt-cc-titles' },
          h('span', { className: 'dpt-cq-kicker' }, tf(t, 'taskVersion', { v: state.current })),
          h('span', { className: 'dpt-cc-title' }, state.title))),
        h(ItemGroups, { items, t }))
        : draft.length > 0 ? h('div', { className: 'dpt-cc dpt-tb', 'data-readonly': '' },
          h('header', { className: 'dpt-cc-head' }, h('div', { className: 'dpt-cc-titles' },
            h('span', { className: 'dpt-cq-kicker' }, t('taskDraft')), h('span', { className: 'dpt-cc-title' }, state.title))),
          h(ItemGroups, { items: draft, t }))
        : h('p', { className: 'dpt-pv-empty-line' }, t('taskNone')),
      state ? h(History, { state, t }) : null,
      h(LegacyBrief, { brief, t }));
  }

  /** A task brief record of an older release in the chat: a read-only marker. */
  function LegacyBriefInline({ t }) {
    return h('p', { className: 'dpt-cc-stub', role: 'note' }, t('taskLegacyInline'));
  }

  return { TASK_CONTROL_COMMAND_NAME, TaskDock, TaskControlBanner, TaskProjectSection, LegacyBriefInline };
}
