export function createProjectCards({ React, h, tf, DecisionCard, commandError, commandCode = () => undefined, stripCode = text => text, projectionValue, useFormValue, useCardReceipts, cardDrafts, openTab = () => false, TaskSection }) {
  const proposalKey = (sessionId, state, p) => cardDrafts.key(sessionId, 'proposal', state?.path, p.id, p.baseRev, p.rev, p.anchor);
  const PROJECT_COMMAND_NAME = 'deep-ptc-project';
  async function runProjectCommand(child, sessionId, payload) {
    const execute = child.remote?.commands?.execute;
    if (typeof execute !== 'function') return { ok: false, error: { message: 'unavailable' } };
    return execute(sessionId, `/${PROJECT_COMMAND_NAME} ` + JSON.stringify({ ...payload, serverNotice: true }), []);
  }
  // The command's success text, or an error text.
  function projectOutcome(result, t) {
    const error = commandError(result, t);
    if (error !== undefined) return { error };
    const outcome = result?.value?.result ?? result?.value;
    const raw = typeof outcome?.text === 'string' ? outcome.text : '';
    // `notified`: the server already told the model (and the setup guide), so the view sends nothing.
    return { text: stripCode(raw), notified: commandCode(raw) === 'notified' };
  }
  // "v4 · stack · +R7 ~R2" → "v4：+R7 ~R2"
  const changeNote = text => {
    const match = /^v(\d+) · [^ ]+ · (.*)$/u.exec(text ?? '');
    return match ? `v${match[1]}${match[2] === '=' ? '' : `：${match[2]}`}` : '';
  };
  const KIND_LABEL = { setting: 'projectKindSetting', features: 'projectKindFeatures', requirements: 'projectKindRequirements', tasks: 'projectKindTasks' };
  const STATUS_LABEL = { active: 'projectStatusActive', done: 'projectStatusDone', superseded: 'projectStatusSuperseded' };
  const svg = children => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' }, ...children);
  const stroke = { stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' };
  const KIND_ICON = {
    setting: () => svg([h('path', { key: 1, d: 'M6 4.5h7.5M6 8h7.5M6 11.5h7.5M2.8 4.5h.1M2.8 8h.1M2.8 11.5h.1', ...stroke })]),
    features: () => svg([h('circle', { key: 1, cx: 8, cy: 8, r: 6, ...stroke }), h('path', { key: 2, d: 'm5.4 8.2 1.8 1.8 3.5-3.8', ...stroke })]),
    requirements: () => svg([h('rect', { key: 1, x: 3, y: 2.5, width: 10, height: 11, rx: 2, ...stroke }), h('path', { key: 2, d: 'M5.8 6h4.4M5.8 8.5h4.4M5.8 11h2.4', ...stroke })]),
    tasks: () => svg([h('rect', { key: 1, x: 2.5, y: 3, width: 11, height: 3, rx: 1, ...stroke }), h('path', { key: 2, d: 'M3.5 6v6.5h9V6M6.5 8.8h3', ...stroke })]),
  };
  // A completed task line: "title — summary (11/21)".
  const taskParts = text => {
    const match = /^(.*?)(?: — (.*?))?(?: \((\d\d\/\d\d)\))?$/u.exec(text ?? '');
    return { title: match?.[1] || text, detail: [match?.[2], match?.[3]].filter(Boolean).join(' · ') };
  };
  const shortDate = value => typeof value === 'string' && value.length >= 10 ? value.slice(5, 10).replace('-', '/') : '';
  const PROJECT_CATEGORIES = ['stack', 'conventions', 'constraints', 'workflow', 'product', 'other'];
  const draftOf = card => ({ title: card?.title ?? '', category: card?.category ?? 'other', items: (card?.items ?? []).map(item => typeof item === 'string' ? { text: item } : { id: item.id, text: item.text }) });

  function ItemRows({ card, t, onQuestion, draftKey }) {
    const [asking, setAsking] = cardDrafts.useField(draftKey, 'asking');
    const [text, setText] = cardDrafts.useField(draftKey, 'text', '');
    if (card.items.length === 0) return h('p', { className: 'dpt-pv-empty-line' }, t('projectNoItems'));
    const tasks = card.kind === 'tasks';
    const items = tasks ? [...card.items].reverse() : card.items;
    return h('ol', { className: 'dpt-pv-items' }, ...items.map(item => h('li', { key: item.id, className: 'dpt-pv-item', 'data-status': item.status },
      h('span', { className: 'dpt-pv-id' }, item.id),
      h('div', { className: 'dpt-pv-item-main' },
        h('span', { className: 'dpt-pv-item-text' }, tasks ? taskParts(item.text).title : item.text),
        tasks && taskParts(item.text).detail ? h('span', { className: 'dpt-pv-note' }, taskParts(item.text).detail) : null,
        tasks ? h('span', { className: 'dpt-pv-status', 'data-state': item.status }, t(item.status === 'dropped' ? 'briefStateDropped' : 'briefStateDone'))
          : item.status && item.status !== 'active' ? h('span', { className: 'dpt-pv-status' }, tf(t, STATUS_LABEL[item.status], { by: item.by ?? '' })) : null,
        asking === item.id ? h('form', { className: 'dpt-pv-ask', onSubmit: async event => { event.preventDefault(); if (text.trim() && await onQuestion(item, text.trim())) cardDrafts.clear(draftKey); } },
          h('input', { className: 'dpt-cc-input', autoFocus: true, value: text, placeholder: t('projectQuestionPlaceholder'), onChange: event => setText(event.target.value) }),
          h('button', { type: 'submit', className: 'dpt-cc-btn', 'data-primary': '', disabled: !text.trim() }, t('projectSend')),
          h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', onClick: () => setAsking(undefined) }, t('projectCancel'))) : null),
      onQuestion ? h('button', { type: 'button', className: 'dpt-pv-link', onClick: () => { setAsking(item.id); setText(''); } }, t('projectQuestion')) : null)));
  }

  // A polish suggestion next to the draft: each entry shows the draft text struck through and the
  // suggested text below; the user takes or keeps each one, then applies the result to the draft.
  function PolishReview({ suggestion, draft, t, onApply, onDismiss }) {
    const byId = new Map(draft.items.filter(item => item.id).map(item => [item.id, item.text]));
    const rows = [
      ...suggestion.items.map(item => ({ kind: item.id === undefined ? 'added' : byId.get(item.id) === item.text ? 'same' : 'changed', item, before: item.id ? byId.get(item.id) : undefined })),
      ...draft.items.filter(item => item.id && !suggestion.items.some(row => row.id === item.id)).map(item => ({ kind: 'dropped', item, before: item.text })),
    ];
    const [take, setTake] = React.useState(() => rows.map(row => row.kind !== 'same'));
    const changes = rows.filter(row => row.kind !== 'same').length;
    function apply() {
      const items = [];
      rows.forEach((row, index) => {
        if (row.kind === 'dropped') { if (!take[index]) items.push({ id: row.item.id, text: row.before }); return; }
        if (row.kind === 'added') { if (take[index]) items.push({ text: row.item.text }); return; }
        items.push({ id: row.item.id, text: take[index] || row.kind === 'same' ? row.item.text : row.before });
      });
      // Draft entries the polisher never saw (typed while it worked) stay at the end.
      for (const item of draft.items) if (!item.id && !rows.some(row => row.item === item)) items.push(item);
      onApply(items);
    }
    return h('section', { className: 'dpt-pv-review', 'aria-label': t('polishReview') },
      h('header', { className: 'dpt-pv-review-head' },
        h('span', { className: 'dpt-pv-review-title' }, t('polishReview')),
        h('span', { className: 'dpt-pv-meta' }, changes === 0 ? t('polishNoChange') : tf(t, 'polishChanges', { count: changes }))),
      h('ol', { className: 'dpt-pv-items' }, ...rows.map((row, index) => row.kind === 'same' ? null : h('li', { key: index, className: 'dpt-pv-item', 'data-diff': row.kind === 'dropped' ? 'removed' : row.kind },
        h('span', { className: 'dpt-pv-id', 'data-new': row.kind === 'added' ? '' : undefined }, row.item.id ?? t('projectNew')),
        h('div', { className: 'dpt-pv-item-main' },
          row.before !== undefined && row.kind !== 'dropped' ? h('del', { className: 'dpt-pv-old' }, row.before) : null,
          row.kind === 'dropped' ? h('del', { className: 'dpt-pv-item-text' }, row.before) : h('span', { className: 'dpt-pv-item-text' }, row.item.text),
          row.item.note ? h('span', { className: 'dpt-pv-note' }, row.item.note) : null),
        h('div', { className: 'dpt-seg dpt-pv-take', role: 'radiogroup', 'aria-label': row.item.id ?? t('projectNew') },
          h('button', { type: 'button', role: 'radio', className: 'dpt-seg-btn', 'aria-checked': take[index], onClick: () => setTake(value => value.map((on, at) => at === index ? true : on)) },
            t(row.kind === 'dropped' ? 'polishTakeDelete' : 'polishTake')),
          h('button', { type: 'button', role: 'radio', className: 'dpt-seg-btn', 'aria-checked': !take[index], onClick: () => setTake(value => value.map((on, at) => at === index ? false : on)) },
            t('polishKeep')))))),
      h('div', { className: 'dpt-cc-actions' },
        h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', onClick: onDismiss }, t('polishDiscard')),
        changes > 0 ? h('button', { type: 'button', className: 'dpt-cc-btn', onClick: () => setTake(rows.map(() => true)) }, t('polishTakeAll')) : null,
        h('button', { type: 'button', className: 'dpt-cc-btn', 'data-primary': '', onClick: apply }, t('polishApply'))));
  }

  const newDraftId = () => `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  function CardEditor({ initial, latest, file, busy, suggestions = [], t, onSubmit, onCancel, onDelete, onPolish, onDismissPolish, submitLabel, draftKey, editorId }) {
    const [base, setBase] = cardDrafts.useField(draftKey, 'base', initial);
    const card = base.card;
    const [draft, setDraft] = cardDrafts.useField(draftKey, 'editor', () => card ? draftOf(card) : { ...draftOf(card), items: [{ text: '' }] });
    const draftId = React.useRef(editorId ?? newDraftId()).current;
    const [polishBy, setPolishBy] = React.useState('subagent');
    const suggestion = suggestions.find(row => row.id === draftId);
    const polishing = suggestion?.state === 'working';
    const setItem = (index, text) => setDraft(current => ({ ...current, items: current.items.map((item, at) => at === index ? { ...item, text } : item) }));
    const changed = file.baseVersion !== base.baseVersion || file.path !== base.path;
    const usable = !changed && draft.title.trim() !== '' && draft.items.some(item => item.text.trim() !== '');
    function rebase() {
      if (card && latest) {
        const old = new Map(card.items.map(item => [item.id, item.text]));
        const fresh = new Map(latest.items.map(item => [item.id, item.text]));
        setDraft(value => ({
          title: value.title === card.title ? latest.title : value.title,
          category: value.category === card.category ? latest.category : value.category,
          items: [
            ...value.items.flatMap(item => {
              if (item.id === undefined) return [item];
              if (!fresh.has(item.id)) return item.text === old.get(item.id) ? [] : [{ text: item.text }];
              return [{ ...item, text: item.text === old.get(item.id) ? fresh.get(item.id) : item.text }];
            }),
            ...latest.items.filter(item => !old.has(item.id)),
          ],
        }));
      }
      setBase({ ...file, card: latest });
    }
    const polishable = draft.title.trim() !== '' && draft.items.some(item => item.text.trim() !== '');
    const applySuggestion = items => { setDraft(current => ({ ...current, items })); onDismissPolish(draftId); };
    return h('form', { className: 'dpt-pv-editor', 'data-polishing': polishing ? '' : undefined,
      onSubmit: event => { event.preventDefault(); if (usable && !busy && !polishing) onSubmit(base, draft); } },
      changed ? h('div', { className: 'dpt-pv-warn', role: 'status' },
        h('p', null, t('projectDraftConflict')),
        latest ? h('details', { open: true }, h('summary', null, t('projectLatestVersion')), h(ItemRows, { card: latest, t })) : null,
        h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: rebase },
          t(card && !latest ? 'projectDraftMakeNew' : 'projectDraftRebase'))) : null,
      h('input', { className: 'dpt-cc-input dpt-pv-title-input', value: draft.title, placeholder: t('projectTitlePlaceholder'), 'aria-label': t('projectTitlePlaceholder'),
        onChange: event => setDraft(current => ({ ...current, title: event.target.value })) }),
      h('div', { className: 'dpt-pv-cats', role: 'radiogroup', 'aria-label': t('projectCategory') }, ...PROJECT_CATEGORIES.map(category =>
        h('button', { key: category, type: 'button', role: 'radio', className: 'dpt-pv-cat', 'aria-checked': draft.category === category,
          onClick: () => setDraft(current => ({ ...current, category })) }, t(`projectCat_${category}`)))),
      h('ol', { className: 'dpt-pv-items' }, ...draft.items.map((item, index) => h('li', { key: item.id ?? `new-${index}`, className: 'dpt-pv-item' },
        h('span', { className: 'dpt-pv-id', 'data-new': item.id ? undefined : '' }, item.id ?? t('projectNew')),
        h('textarea', { className: 'dpt-pv-textarea', rows: Math.min(4, Math.max(1, Math.ceil(item.text.length / 48))), value: item.text,
          placeholder: t('projectItemPlaceholder'), disabled: polishing, onChange: event => setItem(index, event.target.value) }),
        h('button', { type: 'button', className: 'dpt-pv-link', 'aria-label': t('projectRemoveItem'), title: t('projectRemoveItem'),
          onClick: () => setDraft(current => ({ ...current, items: current.items.filter((_, at) => at !== index) })) }, '×')))),
      h('button', { type: 'button', className: 'dpt-pv-add', disabled: polishing, onClick: () => setDraft(current => ({ ...current, items: [...current.items, { text: '' }] })) }, t('projectAddItem')),
      polishing ? h('p', { className: 'dpt-pv-polishing', role: 'status' }, h('span', { className: 'dpt-pv-spinner', 'aria-hidden': 'true' }),
        t(suggestion.by === 'chat' ? 'polishWorkingChat' : 'polishWorkingSubagent'),
        h('button', { type: 'button', className: 'dpt-pv-link', onClick: () => onDismissPolish(draftId) }, t('projectCancel'))) : null,
      suggestion?.state === 'failed' ? h('p', { className: 'dpt-pv-warn', role: 'alert' }, suggestion.error ?? t('polishFailed'), ' ',
        h('button', { type: 'button', className: 'dpt-pv-link', onClick: () => onDismissPolish(draftId) }, t('projectClose'))) : null,
      suggestion?.state === 'ready' ? h(PolishReview, { key: suggestion.at, suggestion, draft, t, onApply: applySuggestion, onDismiss: () => onDismissPolish(draftId) }) : null,
      h('div', { className: 'dpt-pv-editor-foot' },
        onPolish ? h('div', { className: 'dpt-pv-polish' },
          h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy || polishing || !polishable || suggestion?.state === 'ready',
            onClick: () => { void onPolish(base, draft, polishBy, draftId); } }, t('projectPolishNow')),
          h('div', { className: 'dpt-seg', role: 'radiogroup', 'aria-label': t('polishBy') }, ...['subagent', 'chat'].map(by =>
            h('button', { key: by, type: 'button', role: 'radio', className: 'dpt-seg-btn', 'aria-checked': polishBy === by, disabled: polishing,
              title: t(by === 'chat' ? 'polishByChatHint' : 'polishBySubagentHint'), onClick: () => setPolishBy(by) }, t(by === 'chat' ? 'polishByChat' : 'polishBySubagent'))))) : null,
        h('div', { className: 'dpt-cc-actions' },
          card && onDelete ? h('button', { type: 'button', className: 'dpt-cc-btn', 'data-danger': '', disabled: busy || changed, onClick: () => onDelete(base) }, t('projectDelete')) : null,
          h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', disabled: busy, onClick: onCancel }, t('projectCancel')),
          h('button', { type: 'submit', className: 'dpt-cc-btn', 'data-primary': '', disabled: busy || !usable || polishing }, t(submitLabel ?? 'projectSubmit')))));
  }

  function HistoryPanel({ card, versions, busy, t, onRollback, onClose }) {
    const [open, setOpen] = React.useState(versions[0]?.rev);
    const shown = versions.find(version => version.rev === open);
    return h('div', { className: 'dpt-pv-history' },
      h('div', { className: 'dpt-pv-versions', role: 'tablist' }, ...versions.map(version => h('button', { key: version.rev, type: 'button', role: 'tab',
        className: 'dpt-pv-version', 'aria-selected': version.rev === open, onClick: () => setOpen(version.rev) }, `v${version.rev}`, h('span', null, shortDate(version.updated))))),
      shown ? h(ItemRows, { card: { ...card, items: shown.items }, t }) : h('p', { className: 'dpt-pv-empty-line' }, t('projectNoHistory')),
      h('div', { className: 'dpt-cc-actions' },
        h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', onClick: onClose }, t('projectClose')),
        shown && card.kind === 'setting' ? h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: () => onRollback(shown) }, tf(t, 'projectRollback', { rev: shown.rev })) : null));
  }

  function ProjectCard({ card, versions, busy, act, t, onEdit, file, sessionId }) {
    const [history, setHistory] = React.useState();
    const userOwned = card.kind === 'setting';
    const Icon = KIND_ICON[card.kind] ?? KIND_ICON.setting;
    return h('section', { className: 'dpt-cc dpt-pv-card', 'data-family': 'project', 'data-kind': card.kind, 'aria-label': card.title },
      h('header', { className: 'dpt-cc-head' },
        h('span', { className: 'dpt-cc-icon' }, h(Icon)),
        h('div', { className: 'dpt-cc-titles' },
          h('span', { className: 'dpt-cc-kicker' }, t(KIND_LABEL[card.kind])),
          h('span', { className: 'dpt-cc-title' }, card.kind === 'tasks' && /^Completed tasks/u.test(card.title) ? t('projectCompletedTasks') : card.title),
          h('span', { className: 'dpt-cc-sub' }, `v${card.rev}`, card.updated && card.updated !== '-' ? ` · ${shortDate(card.updated)}` : '', card.kind === 'tasks' ? ` · ${tf(t, 'projectTaskCount', { count: card.items.length })}` : '')),
        history === undefined ? h('div', { className: 'dpt-pv-card-actions' },
          versions.length > 0 ? h('button', { type: 'button', className: 'dpt-pv-link', onClick: () => setHistory({ ...file, baseRev: card.rev }) }, t('projectHistory')) : null,
          userOwned ? h('button', { type: 'button', className: 'dpt-pv-link', disabled: busy, onClick: () => onEdit(card) }, t('projectEdit')) : null) : null),
      h('div', { className: 'dpt-cc-body' }, history !== undefined ? h(HistoryPanel, { card, versions, busy, t, onClose: () => setHistory(undefined),
          onRollback: version => { void act({ ...history, op: 'rollback', card: card.id, rev: version.rev }, 'projectMsgRollback', { title: card.title, rev: version.rev }).then(done => { if (done) setHistory(undefined); }); } })
        : h(ItemRows, { card, t, draftKey: cardDrafts.key(sessionId, 'item-question', file.path, card.id, card.rev),
          onQuestion: userOwned || card.kind === 'tasks' ? undefined : (item, question) => act.question(card, item, question) })));
  }

  function ProposalRow({ proposal, card, busy, act, t, settled, previewOnly, draftKey }) {
    const [editing, setEditing] = cardDrafts.useField(draftKey, 'editing', false);
    const [feedback, setFeedback] = cardDrafts.useField(draftKey, 'feedback', null);
    const outcome = settled ? proposal.outcome : undefined;
    const beforeItems = settled ? (Array.isArray(proposal.before) ? proposal.before : []) : (card?.items ?? []);
    const preview = settled ? (Array.isArray(proposal.after) ? proposal.after : []) : (Array.isArray(proposal.preview) ? proposal.preview : []);
    const removed = beforeItems.filter(item => !preview.some(row => row.id === item.id));
    const before = new Map(beforeItems.map(item => [item.id, item.text]));
    const title = proposal.title ?? card?.title ?? '';
    const created = settled ? proposal.created === true : card === undefined;
    if (editing && !settled && !proposal.stale) {
      return h(CardEditor, { initial: { card: { title, category: proposal.category, items: proposal.items ?? preview } }, file: {}, t, busy,
        draftKey, submitLabel: 'projectApproveEdits', onCancel: () => cardDrafts.clear(draftKey),
        onSubmit: (_base, draft) => act({ op: 'approve', proposal: proposal.id, edit: draft }, 'projectMsgApprove', { id: proposal.id, title: draft.title }) });
    }
    return h('article', { className: 'dpt-pv-proposal', 'data-outcome': outcome },
      h('header', { className: 'dpt-pv-card-head' },
        h('div', { className: 'dpt-pv-card-titles' },
          h('span', { className: 'dpt-pv-card-title' }, created ? tf(t, 'projectProposalNew', { title }) : tf(t, 'projectProposalChange', { title })),
          proposal.reason ? h('span', { className: 'dpt-pv-meta' }, proposal.reason) : null,
          settled ? h('span', { className: 'dpt-cc-pill', 'data-phase': 'archived' }, t(outcome === 'approved' ? 'projectProposalApproved' : outcome === 'returned' ? 'briefReturned' : outcome === 'unanswered' ? 'projectProposalUnanswered' : 'projectProposalRejected')) : null),
        h('span', { className: 'dpt-pv-meta' }, [proposal.id, ...(settled ? [] : [proposal.source === 'guide' ? t('projectGuide') : t('projectChatSource'), proposal.session])].filter(Boolean).join(' · '))),
      !settled && proposal.stale ? h('p', { role: 'status' }, t('projectProposalStale')) : null,
      h('ol', { className: 'dpt-pv-items' },
        ...preview.map(item => {
          const old = before.get(item.id);
          const state = old === undefined ? 'added' : old !== item.text ? 'changed' : 'same';
          return h('li', { key: item.id, className: 'dpt-pv-item', 'data-diff': state },
            h('span', { className: 'dpt-pv-id' }, item.id),
            h('div', { className: 'dpt-pv-item-main' },
              state === 'changed' ? h('del', { className: 'dpt-pv-old' }, old) : null,
              h('span', { className: 'dpt-pv-item-text' }, item.text)));
        }),
        ...removed.map(item => h('li', { key: item.id, className: 'dpt-pv-item', 'data-diff': 'removed' },
          h('span', { className: 'dpt-pv-id' }, item.id), h('del', { className: 'dpt-pv-item-text' }, item.text)))),
      settled && proposal.feedback ? h('p', { className: 'dpt-cc-note' }, proposal.feedback) : null,
      !settled && feedback !== null ? h('form', { className: 'dpt-tb-edit', onSubmit: event => {
        event.preventDefault(); void act({ op: 'rethink', proposal: proposal.id, feedback }, 'projectMsgRethink', { title, feedback });
      } }, h('textarea', { className: 'dpt-cq-text', autoFocus: true, value: feedback, maxLength: 1000,
        placeholder: t('briefFeedback'), 'aria-label': t('briefFeedback'), onChange: event => setFeedback(event.target.value) }),
        h('button', { type: 'submit', className: 'dpt-cc-btn', disabled: busy }, t('briefAskOptions'))) : null,
      settled || previewOnly ? null : h('div', { className: 'dpt-cc-actions' },
        h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', disabled: busy,
          onClick: () => { void act({ op: 'reject', proposal: proposal.id }, 'projectMsgReject', { id: proposal.id, title }); } }, t('projectReject')),
        h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, 'aria-expanded': feedback !== null,
          onClick: () => setFeedback(feedback === null ? '' : null) }, t('briefRethink')),
        !proposal.stale ? h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy,
          onClick: () => setEditing(true) }, t('amendProposal')) : null,
        proposal.stale ? h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy || !card || !proposal.delta,
          onClick: () => { void act({ op: 'rebase', proposal: proposal.id }); } }, t('projectReviewMerge')) :
        h('button', { type: 'button', className: 'dpt-cc-btn', 'data-primary': '', disabled: busy,
          onClick: () => { void act({ op: 'approve', proposal: proposal.id }, 'projectMsgApprove', { id: proposal.id, title }); } }, t('projectApprove'))));
  }

  function ProjectDecision({ proposal, card, act, busy, t, draftKey }) {
    const choose = answer => {
      const op = answer?.custom ? 'rethink' : answer === 'no' ? 'reject' : 'approve';
      const key = { rethink: 'projectMsgRethink', approve: 'projectMsgApprove', reject: 'projectMsgReject' }[op];
      const chosen = proposal.review?.options?.find(option => option.value === answer);
      return act({ op, proposal: proposal.id, ...(chosen ? { choice: chosen.value } : {}), ...(answer?.custom ? { feedback: answer.custom } : {}) },
        key, { id: proposal.id, title: chosen?.title ?? proposal.title, feedback: answer?.custom ?? '' });
    };
    return h(DecisionCard, { kind: 'project', title: tf(t, 'projectContentQuestion', { title: proposal.title }), text: proposal.title, review: proposal.review,
      draftKey, allowYes: !proposal.stale, t, onDecide: choose },
      proposal.review?.options ? proposal.review.options.map(option => h('details', { key: option.value },
        h('summary', null, tf(t, 'versionPreview', { label: option.label })),
        h('p', { className: 'dpt-cc-note' }, t('projectCat_' + option.category)),
        h(ProposalRow, { proposal: { ...proposal, ...option }, card, previewOnly: true, t })))
        : h(ProposalRow, { proposal, card, previewOnly: true, t }),
      proposal.stale && proposal.delta ? h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy,
        onClick: () => { void act({ op: 'rebase', proposal: proposal.id }); } }, t('projectReviewMerge')) : null);
  }

  function SettledProposal({ row, t }) {
    const [open, setOpen] = React.useState(false);
    const outcome = row.outcome === 'approved' ? 'projectProposalApproved' : row.outcome === 'returned' ? 'briefReturned' : 'projectProposalRejected';
    if (open) return h('div', { className: 'dpt-cc-stub-open' },
      h('button', { type: 'button', className: 'dpt-cc-stub', 'aria-expanded': true, onClick: () => setOpen(false) }, tf(t, 'projectSettledStub', { title: row.title, outcome: t(outcome) })),
      h(DecisionCard, { kind: 'project', title: tf(t, 'projectContentQuestion', { title: row.title }), text: row.title, review: row.review, selected: row.selected,
        outcome: row.outcome === 'rejected' ? 'declined' : row.outcome, feedback: row.feedback, t }, h(ProposalRow, { proposal: row, settled: true, t })));
    return h('section', { className: 'dpt-cc', 'data-family': 'project', 'data-archived': 'settled', 'aria-label': row.title },
      h('header', { className: 'dpt-cc-head' },
        h('span', { className: 'dpt-cc-icon' }, h(KIND_ICON.setting)),
        h('div', { className: 'dpt-cc-titles' },
          h('span', { className: 'dpt-cc-kicker' }, t('projectTab') + (row.id ? ' · ' + row.id : '')),
          h('span', { className: 'dpt-cc-title' }, row.title),
          row.feedback ? h('span', { className: 'dpt-cc-sub' }, row.feedback) : null),
        h('button', { type: 'button', className: 'dpt-cc-pill', 'data-phase': row.outcome === 'approved' ? 'stopped' : 'archived', 'aria-expanded': false, onClick: () => setOpen(true) },
          t(outcome))));
  }

  function ProjectInline({ sessionId, useProjection, anchor, run, reply, form, t }) {
    const state = projectionValue(useProjection, 'deepPtcProject');
    const enabled = useFormValue(form, 'projectCards') !== false;
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const delegated = projectionValue(useProjection, 'deepPtcTask')?.delegated;
    const settledRows = (state?.settled ?? []).filter(row => String(row.anchor) === anchor);
    // Every open proposal shows at its own place in the chat, at once.
    const open = (state?.proposals ?? []).filter(row => String(row.anchor) === anchor &&
      ((row.chat ?? row.session) === sessionId || (state.guide && row.session === state.guide.childId)));
    const keys = open.map(row => 'proposal:' + row.id);
    const ref = useCardReceipts(sessionId, enabled && !delegated && typeof run === 'function' ? keys : []);
    if (!enabled || delegated) return null;
    if (!open.length && !settledRows.length && !message) return null;
    const act = async (payload, key, values) => {
      setBusy(true);
      try {
        const outcome = projectOutcome(await run(payload), t);
        setMessage(outcome.error ?? '');
        const proposal = open.find(row => row.id === payload.proposal);
        if (proposal && !outcome.error) cardDrafts.clear(proposalKey(sessionId, state, proposal));
        if (key && !outcome.error && !outcome.notified && !await reply(tf(t, key, { ...values, change: changeNote(outcome.text) }))) setMessage(t('cardReplyFailed'));
      } catch (error) { setMessage(String(error?.message ?? error)); } finally { setBusy(false); }
    };
    return h('section', { ref, className: 'dpt-pv-group', 'aria-label': t('projectProposals') },
      ...settledRows.map(row => h(SettledProposal, { key: row.id + ':' + (row.rev ?? ''), row, t })),
      ...open.map(row => h(ProjectDecision, { key: row.id, draftKey: proposalKey(sessionId, state, row), proposal: row, card: state.cards.find(card => card.id === row.card), act, busy, t })),
      message ? h('p', { role: 'alert' }, message) : null);
  }

  // A file selected by the user is sent as text, never as a host path. Inspect before committing.
  function WorkspaceTransfer({ state, run, t }) {
    const [selection, setSelection] = React.useState([]);
    const [preview, setPreview] = React.useState();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [confirm, setConfirm] = React.useState('');
    const request = async (op, more = {}) => {
      const result = projectOutcome(await run({ op, path: state.path, baseVersion: state.fileVersion, ...more }), t);
      if (result.error) throw new Error(result.error);
      return result.text;
    };
    const perform = async action => {
      if (busy) return;
      setBusy(true); setError('');
      try { await action(); setConfirm(''); }
      catch (e) { setError(e.message); }
      finally { setBusy(false); }
    };
    const button = (label, action, disabled = false) => h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy || disabled,
      onClick: () => { void perform(action); } }, t(label));
    const guarded = (label, second, action) => confirm === label
      ? h(React.Fragment, null, button(second, action), button('projectCancelTransfer', () => setConfirm('')))
      : h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: () => setConfirm(label) }, t(label));
    const choices = (rows, multi) => rows.map(row => {
      const value = row.token ?? row.id;
      return h('div', { key: row.path ?? row.id },
        h('label', null, h('input', { type: multi ? 'checkbox' : 'radio', checked: selection.includes(value),
          disabled: busy || !value, onChange: e => setSelection(!multi ? [value] : e.target.checked ? [...selection, value] : selection.filter(v => v !== value)) }),
        row.path ?? row.title + ' · ' + row.id.slice(-8)),
        row.issue ? h('p', { role: 'alert' }, row.issue) : null,
        row.proposals ? h('p', null, tf(t, 'projectPendingCount', { count: row.proposals })) : null,
        row.setup ? h('p', null, t('projectSetup_' + row.setup)) : null,
        ...(row.cards ?? []).map((card, i) => details(card, i)));
    });
    const details = (card, i) => h('details', { key: i }, h('summary', null, card.title + ' · ' + card.items.length),
      card.before?.length ? h('div', null, t('projectWas'), h('ul', null, ...card.before.map((item, j) => h('li', { key: j }, item)))) : null,
      h('div', null, t('projectIncoming'), h('ul', null, ...card.items.map((item, j) => h('li', { key: j }, item)))));
    const alert = error ? h('p', { className: 'dpt-cc-errors', role: 'alert' }, error) : null;
    if (state.unbound) return h('section', { className: 'dpt-transfer' }, h('p', null, t('projectUnbound')),
      ...choices(state.choices ?? [], false), h('div', { className: 'dpt-cc-actions' },
        button('projectRefresh', () => request('refresh')),button('projectLegacyExport', () => download('legacy-export')),
        selection.length ? button('projectBind', () => request('bind-workspace', { workspaceId: selection[0] })) : null), alert);
    if (state.migration) {
      const migrate = tokens => request('migrate', { tokens, generation: state.migration.generation });
      return h('section', { className: 'dpt-transfer' }, h('p', null, t('projectMigrate')),
        ...choices(state.migration.candidates, true), h('div', { className: 'dpt-cc-actions' },
          button('projectMerge', () => migrate(selection), !selection.length),
          guarded('projectSkip', 'projectConfirmEmpty', () => migrate([])), button('projectRefresh', () => request('refresh'))), alert);
    }
    async function download(op = 'export') {
      const { source } = JSON.parse(await request(op));
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([source], { type: 'text/markdown;charset=utf-8' }));
      link.href = url; link.download = 'PROJECT-CARDS.md';
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
    const load = async file => {
      setPreview(undefined);
      const source = await file.text();
      const result = JSON.parse(await request('import-preview', { source }));
      setPreview({ ...result, source, version: state.fileVersion });
    };
    const apply = async mode => {
      await request('import', { source: preview.source, token: preview.token, baseVersion: preview.version, mode });
      setPreview(undefined);
    };
    return h('details', { className: 'dpt-transfer' }, h('summary', null, t('projectTransfer')),
      state.migrated ? h('p', null, t('projectMigrated')) : null,
      h('div', { className: 'dpt-cc-actions' }, state.exists ? button('projectExport', download) : null,
        state.backup ? guarded('projectRestore', 'projectConfirmRestore', () => request('restore-import')) : null),
      h('label', null, t('projectImport'), h('input', { type: 'file', accept: '.md,text/markdown', disabled: busy, onChange: event => {
        const file = event.target.files?.[0]; event.target.value = ''; if (file) void perform(() => load(file));
      } })),
      preview ? h('div', null, ...preview.changes.map(details),
        preview.removed.length ? h('p', null, t('projectRemoved') + ' · ' + preview.removed.join(', ')) : null,
        h('div', { className: 'dpt-cc-actions' }, button('projectMerge', () => apply('merge')),
          state.exists ? button('projectReplace', () => apply('replace')) : null, button('projectCancelTransfer', () => setPreview(undefined)))) : null, alert);
  }

  function ProjectView({ sessionId, useProjection, run, reply, t }) {
    const state = projectionValue(useProjection, 'deepPtcProject');
    const [busy, setBusy] = React.useState(false);
    const [message, setMessage] = React.useState();
    const editorKey = cardDrafts.key(sessionId, 'project-editor', state?.path);
    const [editing, setEditing] = cardDrafts.useField(editorKey, 'editing');
    const delegated = projectionValue(useProjection, 'deepPtcTask')?.delegated;
    React.useEffect(() => { if (!delegated) void run?.({ op: 'refresh' }); }, [sessionId, delegated]);
    if (delegated) return null;
    if (typeof useProjection !== 'function') return h('div', { className: 'dpt-pv' }, h('p', { className: 'dpt-pv-empty-line' }, t('projectUnavailable')));
    const cards = Array.isArray(state?.cards) ? state.cards : [];
    const proposals = Array.isArray(state?.proposals) ? state.proposals : [];
    const fileBasis = { path: state?.path, baseVersion: state?.fileVersion };
    const transfer = state?.workspaceId || state?.unbound ? h(WorkspaceTransfer, { key: sessionId + ':' + state.path + ':' + (state.migration?.generation ?? ''), state, run, t }) : null;
    if (state?.migration || state?.unbound) return h('div', { className: 'dpt-pv' }, h('h2', null, state.workspaceTitle || t('projectTab')), transfer);
    const beginEdit = card => setEditing({ initial: { ...fileBasis, card }, id: newDraftId() });
    const closeEdit = done => { if (done) cardDrafts.clear(editorKey); };
    const say = async (key, values) => {
      const sent = await reply?.(tf(t, key, values));
      if (sent === false) setMessage(t('cardReplyFailed'));
      return sent !== false;
    };
    // Run one command; on success tell the model what changed, so it rereads the new version.
    const act = async (payload, messageKey, values = {}) => {
      setBusy(true); setMessage(undefined);
      try {
        const outcome = projectOutcome(await run(payload), t);
        if (outcome.error) { setMessage(outcome.error); return false; }
        const proposal = proposals.find(row => row.id === payload.proposal);
        if (proposal) cardDrafts.clear(proposalKey(sessionId, state, proposal));
        if (messageKey && !outcome.notified) {
          const details = { ...values, change: changeNote(outcome.text) };
          await say(messageKey, details);
        }
        return true;
      } catch (error) { setMessage(String(error?.message ?? error)); return false; } finally { setBusy(false); }
    };
    act.say = (key, values) => { void say(key, values); };
    // A question about a record goes through the server, which tells the model; the text is the fallback.
    act.question = async (card, item, question) => {
      const outcome = projectOutcome(await run({ op: 'question', card: card.id, item: item.id, question }).catch(() => undefined), t);
      if (outcome.error) { setMessage(outcome.error); return; }
      return outcome.notified || await say('projectMsgQuestion', { title: card.title, id: item.id, text: item.text, question });
    };
    // Guided setup happens in the main conversation: the model asks with question cards there, and
    // the request reaches it at once even mid-task. The editor here never involves the model.
    const guideInChat = async () => {
      setMessage(undefined);
      const asked = projectOutcome(await run({ op: 'ask', kind: cards.length === 0 ? 'guide-first' : 'guide-more' }).catch(() => undefined), t);
      const sent = asked.notified || await reply?.(t(cards.length === 0 ? 'projectMsgGuideFirst' : 'projectMsgGuideMore'));
      if (sent === false) { setMessage(t('cardReplyFailed')); return; }
      openTab(sessionId, (_tab, index) => index === 0);
    };
    const cleanItems = draft => draft.items.map(item => ({ ...item, text: item.text.trim() })).filter(item => item.text !== '');
    const submit = async ({ card, ...basis }, draft) => act({ ...basis, op: 'submit', card: card?.id, title: draft.title.trim(), category: draft.category,
      items: cleanItems(draft), baseRev: card?.rev }, card ? 'projectMsgSubmit' : 'projectMsgCreate', { title: draft.title.trim() });
    // Start a polish and return: a subagent works on its own; the conversation gets the request as a
    // steering message, so it arrives even mid-task. The result comes back as a suggestion.
    const polish = async ({ card }, draft, by, draftId) => {
      setMessage(undefined);
      const items = cleanItems(draft);
      const removed = (card?.items ?? []).filter(old => !items.some(item => item.id === old.id)).map(old => old.id);
      const outcome = projectOutcome(await run({ op: 'polish', by, draftId, card: card?.id, title: draft.title.trim(), category: draft.category, items, removed }), t);
      if (outcome.error) { setMessage(outcome.error); return; }
      let started = {};
      try { started = JSON.parse(outcome.text); } catch { /* an older server answered plainly */ }
      if (by === 'chat' && started.instruction && !outcome.notified) {
        const sent = await reply?.(started.instruction);
        if (sent === false) setMessage(t('cardReplyFailed'));
      }
    };
    const dismissPolish = draftId => { void run({ op: 'polish-dismiss', draftId }); };
    const file = state?.path ? state.path.split(/[\\/]/u).slice(-2).join('/') : '';
    return h('div', { className: 'dpt-pv' },
      h('header', { className: 'dpt-pv-head' },
        h('div', { className: 'dpt-pv-titles' },
          h('h2', { className: 'dpt-pv-title' }, t('projectTab')),
          h('p', { className: 'dpt-pv-sub', title: state?.path }, state?.workspaceTitle || (state?.exists ? file : t('projectNoFile')))),
        h('div', { className: 'dpt-cc-actions' },
          cards.length > 0 && !state?.guide ? h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: () => { void guideInChat(); } }, t(cards.length === 0 ? 'projectPanelGuideFirst' : 'projectPanelGuideMore')) : null,
          h('button', { type: 'button', className: 'dpt-cc-btn', 'data-ghost': '', disabled: busy, onClick: () => { void run?.({ op: 'refresh' }); } }, t('projectRefresh')),
          h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy || editing !== undefined, onClick: () => beginEdit() }, t('projectNewCard')))),
      h('p', { className: 'dpt-pv-intro' }, t('projectIntro')),
      state?.legacyScope ? h('p', { className: 'dpt-pv-warn' }, t('projectOldScope')) : null,
      transfer,
      TaskSection ? h(TaskSection, { sessionId, useProjection, t }) : null,
      h('section', { className: 'dpt-pv-group', 'aria-label': t('projectPastTasks') },
        h('h3', { className: 'dpt-pv-group-title' }, t('projectPastTasks'), h('span', { className: 'dpt-pv-tally' }, t('projectWholeWorkspace'))),
        cards.some(card => card.kind === 'tasks')
          ? h('div', { className: 'dpt-pv-grid dpt-pv-single' }, ...cards.filter(card => card.kind === 'tasks').map(card => h(ProjectCard, { key: card.id, card, onEdit: beginEdit, file: fileBasis,
            versions: Array.isArray(state?.history?.[card.id]) ? state.history[card.id] : [], busy: busy || editing !== undefined, act, t })))
          : h('p', { className: 'dpt-pv-empty-line' }, t('projectNoPastTasks'))),
      !cards.some(card => card.kind === 'setting') ? h('div', { className: 'dpt-cc-actions' },
        state?.setupStatus ? h('span', { role: 'status' }, t('projectSetup_' + state.setupStatus)) : null,
        state?.setupStatus === 'guiding' && state.setupSummary && !state.guide ? h('p', null, state.setupSummary) : null,
        !state?.guide && state?.setupStatus !== 'deferred' ? h('button', { type: 'button', disabled: busy, onClick: () => { void act({ op: 'setup-defer' }); } }, t('projectDefer')) : null) : null,
      message ? h('p', { className: 'dpt-cc-errors', role: 'alert' }, message) : null,
      state?.guide ? h('section', { className: 'dpt-pv-card', 'aria-label': t('projectGuide') },
        h('h3', null, t('projectGuide')),
        h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: () => { void act({ op: 'guide-stop' }); } }, t('projectEndGuide')),
        h('button', { type: 'button', className: 'dpt-cc-btn', disabled: busy, onClick: () => { void guideInChat(); } }, t('projectPanelGuideMore'))) : null,
      (state?.warnings ?? []).length > 0 ? h('p', { className: 'dpt-pv-warn' }, tf(t, 'projectWarnings', { count: state.warnings.length })) : null,
      proposals.length > 0 ? h('section', { className: 'dpt-pv-group', 'aria-label': t('projectProposals') },
        h('h3', { className: 'dpt-pv-group-title' }, t('projectProposals'), h('span', { className: 'dpt-pv-count' }, proposals.length)),
        ...proposals.map(proposal => h(proposal.review ? ProjectDecision : ProposalRow, { key: proposalKey(sessionId, state, proposal),
          draftKey: proposalKey(sessionId, state, proposal), proposal, card: cards.find(card => card.id === proposal.card), busy, act, t }))) : null,
      editing ? h('section', { className: 'dpt-cc dpt-pv-card dpt-pv-editing', 'data-family': 'project', 'data-kind': 'setting' },
        h(CardEditor, { key: editing.id, editorId: editing.id, draftKey: editorKey, initial: editing.initial, latest: cards.find(card => card.id === editing.initial.card?.id), file: fileBasis, busy, t,
          suggestions: Array.isArray(state?.suggestions) ? state.suggestions : [], onPolish: polish, onDismissPolish: dismissPolish,
          onCancel: () => closeEdit(true),
          onDelete: ({ card, ...basis }) => { void act({ ...basis, op: 'delete', card: card.id, baseRev: card.rev }, 'projectMsgDelete', { title: card.title }).then(closeEdit); },
          onSubmit: (base, draft) => { void submit(base, draft).then(closeEdit); } })) : null,
      cards.length === 0 && !editing ? h('section', { className: 'dpt-pv-empty' },
        h('p', { className: 'dpt-pv-empty-title' }, t('projectEmptyTitle')),
        h('p', { className: 'dpt-pv-intro' }, t('projectEmptyHint')),
        h('div', { className: 'dpt-cc-actions' },
          h('button', { type: 'button', className: 'dpt-cc-btn', onClick: () => beginEdit() }, t('projectNewCard')),
          !state?.guide ? h('button', { type: 'button', className: 'dpt-cc-btn', 'data-primary': '', disabled: busy, onClick: () => { void guideInChat(); } }, t(cards.length === 0 ? 'projectPanelGuideFirst' : 'projectPanelGuideMore')) : null)) : null,
      // Setting cards by topic, then the records the model keeps, each group with its own heading.
      ...[...PROJECT_CATEGORIES.map(category => ({ key: category, label: t(`projectCat_${category}`),
        cards: cards.filter(card => card.kind === 'setting' && (card.category ?? 'other') === category) })),
      { key: 'records', label: t('projectRecords'), cards: cards.filter(card => card.kind !== 'setting' && card.kind !== 'tasks') }]
        .filter(group => group.cards.length > 0)
        .map(group => h('section', { key: group.key, className: 'dpt-pv-group', 'aria-label': group.label },
          h('h3', { className: 'dpt-pv-group-title' }, group.label, h('span', { className: 'dpt-pv-tally' }, group.cards.length)),
          h('div', { className: 'dpt-pv-grid' }, ...group.cards.map(card => h(ProjectCard, { key: card.id, sessionId, card, onEdit: beginEdit, file: fileBasis,
            versions: Array.isArray(state?.history?.[card.id]) ? state.history[card.id] : [], busy: busy || editing !== undefined, act, t }))))));
  }
  return { PROJECT_COMMAND_NAME, runProjectCommand, ProjectView, ProjectInline };
}
