// The waiting bar above the input box (#69): every card that waits for the user, listed straight from
// the ledger projection, answerable here. It never depends on the card being drawn in the chat.
export function createWaitingDock({ React, h, tf, commandError, projectionValue, useFeatures, waitingVersions, CardVersion, cardDrafts }) {
  const KIND_LABEL = { card: 'waitKind_card', question: 'waitKind_question', 'task-ask': 'waitKind_taskAsk',
    'task-confirm': 'waitKind_taskConfirm', 'task-adjust': 'waitKind_taskAdjust', 'sleep-confirm': 'waitKind_sleep' };

  function WaitingDock({ sessionId, useProjection, run, form, t }) {
    const state = projectionValue(useProjection, 'deepPtcCards');
    const features = useFeatures(form);
    const [open, setOpen] = cardDrafts.useField(cardDrafts.key(sessionId, 'waiting'), 'open');
    const [busy, setBusy] = React.useState();
    const list = state ? waitingVersions(state, features) : [];
    if (!list.length || typeof run !== 'function') return null;
    const key = version => cardDrafts.ledgerKey(sessionId, version) ?? version.id + ':' + version.rev;
    const current = list.find(version => key(version) === open);
    const bound = version => async (action, extra) => {
      const pendingKey = key(version);
      setBusy(pendingKey);
      let result;
      try { result = await run(version.id, action, { rev: version.rev, ...extra }); } catch (error) { result = { ok: false, error }; }
      if (commandError(result, t) !== undefined) setBusy(current => current === pendingKey ? undefined : current);
      return result;
    };
    return h('section', { className: 'dpt-wait', 'aria-label': t('waitTitle') },
      h('div', { className: 'dpt-wait-head' },
        h('span', { className: 'dpt-wait-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'dpt-wait-title' }, tf(t, 'waitCount', { count: list.length })),
        h('span', { className: 'dpt-wait-hint' }, t('waitHint'))),
      h('ul', { className: 'dpt-wait-list' }, ...list.map(version => h('li', { key: key(version) },
        h('button', { type: 'button', className: 'dpt-wait-row', 'aria-expanded': open === key(version),
          onClick: () => setOpen(open === key(version) ? undefined : key(version)) },
          h('span', { className: 'dpt-wait-kind' }, t(version.to === 'parent' ? 'waitKind_parent' : KIND_LABEL[version.kind ?? 'card'] ?? 'waitKind_card')),
          h('span', { className: 'dpt-wait-name' }, version.title || version.id),
          h('span', { className: 'dpt-wait-action' }, t(open === key(version) ? 'waitCollapse' : 'waitAnswer')))))),
      current ? h('div', { className: 'dpt-wait-card' },
        h(CardVersion, { key: key(current), sessionId, version: current, run: bound(current), pending: busy === key(current), t })) : null);
  }

  return { WaitingDock };
}
