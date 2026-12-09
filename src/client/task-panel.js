// This conversation's task card outside the chat: the composer dock (the task in force and its progress)
// and the task group of the 特点卡片 view (status, items, version history, and a read-only task brief
// from releases before 2.8.2). Everything is read from the projections; acting on the task happens on
// its cards in the chat, so nothing here sends a command.
export function createTaskPanel({ React, h, tf, projectionValue, useFeatures, ItemGroups }) {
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

  function TaskDock({ useProjection, form, t }) {
    const state = projectionValue(useProjection, 'deepPtcTask');
    const sleep = projectionValue(useProjection, 'deepPtcSleep');
    const features = useFeatures(form);
    const [open, setOpen] = React.useState(false);
    const status = state?.status;
    if (!features.effective('taskSystem') || (status !== 'confirmed' && status !== 'was-confirmed')) return null;
    const items = liveItems(state);
    const progress = checks(items);
    const running = sleep?.phase === 'running';
    return h('section', { className: 'dpt-taskdock', 'data-open': open ? '' : undefined, 'data-status': status, 'aria-label': t('taskTitle') },
      h('button', { type: 'button', className: 'dpt-taskdock-head', 'aria-expanded': open, onClick: () => setOpen(!open) },
        h('span', { className: 'dpt-taskdock-lead', 'aria-hidden': 'true' }, h(TaskIcon)),
        h('span', { className: 'dpt-taskdock-label' }, tf(t, 'taskVersion', { v: state.current })),
        h('span', { className: 'dpt-taskdock-text', title: state.title }, state.title),
        running ? h('span', { className: 'dpt-taskdock-progress' }, t('sleepRunning')) : null,
        status === 'was-confirmed' ? h('span', { className: 'dpt-taskdock-progress', 'data-warn': '' }, t('taskStatus_wasConfirmed')) : null,
        h('span', { className: 'dpt-taskdock-progress', 'data-done': progress.total > 0 && progress.done === progress.total ? '' : undefined },
          tf(t, 'taskChecks', progress)),
        h('span', { className: 'dpt-taskdock-chevron', 'aria-hidden': 'true' }, svg(14, [h('path', { key: 1, d: open ? 'm4 6 4 4 4-4' : 'm4 10 4-4 4 4', ...stroke })]))),
      open ? h('div', { className: 'dpt-taskdock-body dpt-tb' }, h(ItemGroups, { items, t })) : null);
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
        version.note ? h('span', { className: 'dpt-tb-quote' }, version.note) : null))));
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
  function TaskProjectSection({ useProjection, t }) {
    const state = projectionValue(useProjection, 'deepPtcTask');
    const brief = projectionValue(useProjection, 'deepPtcBrief');
    if (!state && !brief) return null;
    const items = liveItems(state);
    const draft = state?.draft?.items ?? [];
    const status = state?.status ?? 'none';
    return h('section', { className: 'dpt-pv-group', 'aria-label': t('taskTitle') },
      h('h3', { className: 'dpt-pv-group-title' }, t('taskTitle'),
        h('span', { className: 'dpt-pv-tally' }, STATUS_KEY[status] ? t(STATUS_KEY[status]) : t('taskThisConversation'))),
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

  return { TaskDock, TaskProjectSection, LegacyBriefInline };
}
