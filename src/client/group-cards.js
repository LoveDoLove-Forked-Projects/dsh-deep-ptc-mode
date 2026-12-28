export function createGroupCards({ React, h, tf, MEMBER_NAME, postAction, drafts }) {
  const memberName = (id, t) => id === 'user' ? t('projectYou') : id === 'all' ? t('groupAllMembers') : (MEMBER_NAME[id] ?? id);

  const APPROVAL_TITLE_KEYS = { command: 'groupApprovalCommand', file: 'groupApprovalFile', permissions: 'groupApprovalPermissions' };

  function kindLabel(kind, t) {
    const map = {
      reminder: 'groupKindReminder',
      bug_report: 'groupKindBug',
      handoff: 'groupKindHandoff',
      question: 'groupKindQuestion',
      task_delegation: 'groupKindDelegation',
      ui_card: 'groupKindUiCard',
      cli_approval: 'groupKindApproval',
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
      failed: 'groupDelivery_failed',
      cancelled: 'groupStatusCancelled',
      expired: 'groupStatusExpired',
    };
    return t(map[status] ?? 'groupStatusOpen');
  }

  function deliveryLabel(state, t) {
    const map = {
      recorded: 'groupDelivery_recorded',
      queued: 'groupDelivery_queued',
      delivered: 'groupDelivery_delivered',
      accepted: 'groupDelivery_accepted',
      completed: 'groupDelivery_completed',
      failed: 'groupDelivery_failed',
    };
    return t(map[state] ?? 'groupDelivery_recorded');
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
    const draftKey = drafts.key(sessionId, 'group-reply', card.epoch, card.id, card.seq ?? card.createdAt);
    const busy = drafts.usePending(draftKey);
    const [replyOpen, setReplyOpen] = drafts.useField(draftKey, 'open', false);
    const [replyText, setReplyText] = drafts.useField(draftKey, 'text', '');

    async function decide(decision) {
      if (!draftKey || !drafts.begin(draftKey)) return;
      try { await postAction(sessionId, { op: 'decide', cardId: card.id, decision }); }
      catch (err) { drafts.release(draftKey); onBusyError?.(String(err?.message ?? err)); }
    }

    async function submitReply(status = 'acknowledged') {
      const text = replyText.trim();
      if (!text || !draftKey || !drafts.begin(draftKey)) return;
      try {
        await postAction(sessionId, { op: 'reply_card', cardId: card.id, expectSeq: card.seq, from: 'user', text, status });
        drafts.clear(draftKey);
      } catch (err) { onBusyError?.(String(err?.message ?? err)); }
      finally { drafts.release(draftKey); }
    }

    const approval = card.kind === 'cli_approval';
    // OpenCode's “always” choice can outlive this session. Delegation grants remain session-scoped.
    const allowSession = !approval || card.from !== 'opencode';
    const pendingAuth = (card.kind === 'task_delegation' || approval) && card.status === 'pending_auth';
    React.useEffect(() => {
      if ((card.kind === 'task_delegation' || approval) && !pendingAuth) drafts.release(draftKey);
    }, [draftKey, pendingAuth, approval, card.kind]);
    const canReply = !compact && card.kind !== 'ui_card' && !approval && !pendingAuth && !['rejected','expired','cancelled'].includes(card.status);
    const deliveryEntries = card.deliveries && typeof card.deliveries === 'object' ? Object.entries(card.deliveries) : [];

    return h('article', { className: 'dpt-dg-card', 'data-kind': card.kind, 'data-tone': card.tone, 'data-compact': compact ? '' : undefined },
      h('header', { className: 'dpt-dg-card-head' },
        card.to === 'all' && deliveryEntries.length ? h('span', { className:'dpt-team-muted' },
          t('gs_signed'), ' ', Object.keys(card.receipts ?? {}).length, '/', deliveryEntries.length) : null,
        h('span', { className: 'dpt-dg-badge', 'data-tone': card.tone }, kindLabel(card.kind, t)),
        h('span', { className: 'dpt-dg-route' }, `${memberName(card.from, t)} → ${memberName(card.to, t)}`),
        h('span', { className: 'dpt-dg-status', 'data-status': card.status }, statusLabel(card.status, t))),
      h('div', { className: 'dpt-dg-card-title' }, approval && APPROVAL_TITLE_KEYS[card.severity]
        ? `${memberName(card.from, t)} · ${t(APPROVAL_TITLE_KEYS[card.severity])}` : card.title),
      card.severity && !approval ? h('div', { className: 'dpt-dg-meta' }, `${t('groupSeverity')}: ${card.severity}`) : null,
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
      deliveryEntries.length
        ? h('div', { className: 'dpt-dg-deliveries' }, ...deliveryEntries.map(([target, info]) =>
          h('span', {
            key: target,
            className: 'dpt-dg-delivery',
            'data-delivery': info?.state ?? 'recorded',
            title: info?.reason || '',
          }, `${memberName(target, t)}: ${deliveryLabel(info?.state, t)}`)))
        : null,
      Array.isArray(card.replies) && card.replies.length
        ? h('ul', { className: 'dpt-dg-replies' }, ...card.replies.slice(-4).map((rep, i) =>
          h('li', { key: i }, h('strong', null, `${memberName(rep.from, t)}: `), rep.text)))
        : null,
      pendingAuth ? h('div', { className: 'dpt-dg-actions' },
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: busy, onClick: () => { void decide('once'); } }, t('groupApproveOnce')),
        allowSession ? h('button', { type: 'button', className: 'dpt-btn', disabled: busy, onClick: () => { void decide('session'); } },
          approval ? t('groupApproveSimilar') : tf(t, 'groupApproveSession', { from: memberName(card.from, t), to: memberName(card.to, t) })) : null,
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-danger', disabled: busy, onClick: () => { void decide('reject'); } }, t('groupReject'))) : null,
      canReply && !replyOpen ? h('div', { className: 'dpt-dg-actions' },
        h('button', { type: 'button', className: 'dpt-link', onClick: () => setReplyOpen(true) }, t('groupReplyCard'))) : null,
      canReply && replyOpen ? h('div', { className: 'dpt-dg-reply-form' },
        h('input', { className: 'dpt-dg-input', disabled:busy, value: replyText, placeholder: t('groupReplyPlaceholder'),
          onChange: e => setReplyText(e.target.value),
          onKeyDown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submitReply('acknowledged'); } } }),
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: busy || !replyText.trim(), onClick: () => { void submitReply('acknowledged'); } }, t('projectSend')),
        h('button', { type: 'button', className: 'dpt-btn', disabled: busy, onClick: () => setReplyOpen(false) }, t('projectCancel'))) : null);
  }

  return { GroupCardItem, memberName };
}
