// The waiting bar above the input box (#69): every card that waits for the user, listed straight from
// the ledger projection, answerable here. It never depends on the card being drawn in the chat.
export function createWaitingDock({ React, h, tf, commandError, projectionValue, useFeatures, waitingVersions, useLedgerIndex, CardVersion, cardDrafts }) {
  const KIND_LABEL = { card: 'waitKind_card', question: 'waitKind_question', 'task-ask': 'waitKind_taskAsk',
    'task-confirm': 'waitKind_taskConfirm', 'task-adjust': 'waitKind_taskAdjust', 'sleep-confirm': 'waitKind_sleep' };

  function WaitingDock({ sessionId, useProjection, run, runTaskControl, form, t }) {
    const state = projectionValue(useProjection, 'deepPtcCards');
    const features = useFeatures(form);
    const [open, setOpen] = cardDrafts.useField(cardDrafts.key(sessionId, 'waiting'), 'open');
    const index = useLedgerIndex(state, sessionId);
    const list = index ? waitingVersions(state, features) : [];
    if (!list.length || typeof run !== 'function') return null;
    const key = version => cardDrafts.ledgerKey(sessionId, version) ?? version.id + ':' + version.rev;
    const current = list.find(version => key(version) === open);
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
        h(CardVersion, { key: key(current), sessionId, version: current, runTaskControl, run, size: 'full', t })) : null);
  }

  return { WaitingDock };
}
