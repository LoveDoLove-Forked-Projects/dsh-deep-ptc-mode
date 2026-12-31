// Only explicit clicks copy suggestions into editable fields. No submit capability here.
export function createDiscussion({ React, h, ItemGroups, fetchReply = (...args) => fetch(...args) }) {
  const button = (caption, onClick, disabled, primary) => h('button', {
    type: 'button', className: 'dpt-btn' + (primary ? ' dpt-btn-primary' : ''), onClick, disabled,
  }, caption);
  const sections = ['goal', 'constraint', 'acceptance', 'context'];
  function Discussion({ sessionId, run, context, t, onUse, disabled }) {
    const [route, setRoute] = React.useState('');
    const [history, setHistory] = React.useState([]);
    const [input, setInput] = React.useState('');
    const [suggestion, setSuggestion] = React.useState();
    const [error, setError] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const active = React.useRef(null);
    const snapshot = JSON.stringify(context);
    const stop = () => {
      const requestId = active.current;
      active.current = null;
      if (requestId) void Promise.resolve(run({ op: 'advisor-stop', requestId })).catch(() => {});
    };
    React.useEffect(() => stop, []);
    async function ask() {
      if (active.current || disabled) return;
      if (!sessionId || !globalThis.crypto?.getRandomValues) return setError(true);
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
      active.current = requestId;
      setBusy(true);
      setError(false);
      setSuggestion(undefined);
      const next = route ? [...history, { role: 'user', text: input.trim() }] : [];
      try {
        const response = await run({ op: 'advisor', ...context, requestId, route, history: next });
        if (active.current !== requestId) return;
        const result = response?.value?.result ?? response?.value ?? response;
        if (result?.kind !== 'success') throw Error();
        // Only the receipt goes through DSH commands, whose result text is persisted.
        const reply = await fetchReply('/deep-ptc/task/advice', {
          method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, requestId }),
        });
        if (!reply.ok) throw Error();
        const data = await reply.json();
        if (active.current !== requestId) return;
        if (!route) {
          if (history.length) setHistory([]);
          return setRoute(data.route);
        }
        setHistory([...next, { role: 'assistant', text: data.reply }]);
        setInput('');
        if (data.items || data.answers) setSuggestion({ snapshot, data });
      } catch {
        if (active.current === requestId) { setError(true); setRoute(''); }
      } finally {
        if (active.current === requestId) { active.current = null; setBusy(false); }
      }
    }
    return h('div', { className: 'dpt-discuss' },
      !route && button(t('discuss'), ask, disabled || busy),
      route && h('small', null, route + ' · ' + t('advisorCost')),
      history.map((row, i) => h('p', { key: i }, h('strong', null, (row.role === 'user' ? t('advisorYou') : route) + ' · '), row.text)),
      error && h('p', { role: 'alert' }, t('advisorError')),
      suggestion?.snapshot === snapshot && button(t(context.card ? 'fillSuggestion' : 'useSuggestion'), () => {
        if (onUse(suggestion.data)) setSuggestion(undefined);
        else setError(true);
      }, disabled),
      route && h('textarea', { className: 'dpt-cq-text', rows: 2, value: input, disabled: disabled || busy,
        maxLength: 3000, placeholder: t('advisorHint'), 'aria-label': t('discuss'), onChange: e => setInput(e.target.value) }),
      busy ? button(t('stopAdvisor'), () => { stop(); setBusy(false); }) :
        route && button(t('advisorSend'), ask, disabled || !input.trim()));
  }

  function QuestionDiscussion({ sessionId, card, run, t, setAnswers, pending }) {
    function fill({ answers }) {
      const values = {};
      for (const q of card.questions) {
        const value = answers?.[q.id];
        const allowed = v => q.options?.some(o => o.value === v);
        if (q.type === 'text' ? typeof value === 'string' && value.length <= 1000 :
          q.type === 'multi' ? Array.isArray(value) && value.length && value.every(allowed) : allowed(value))
          values[q.id] = value;
      }
      if (!Object.keys(values).length) return false;
      setAnswers(old => ({ ...old, ...values }));
      return true;
    }
    return h(Discussion, { sessionId, t, run, context: { card: card.id, cardRev: card.rev }, disabled: pending, onUse: fill });
  }

  function Editor({ sessionId, state, items, t, sendControl, run, pending, disabled }) {
    const [rows, setRows] = React.useState(() => items.map(({ id, text, section }) => ({ id, text, section })));
    const [section, setSection] = React.useState('constraint');
    const editId = state.editing.seq;
    const discard = button(t('editDiscard'), () => sendControl('discard-edit', { editId }), !!pending);
    if (disabled) return h('div', { className: 'dpt-taskdock-bar' }, t('taskEditing') + ' · v' + state.current, discard);
    const prior = id => items.find(item => item.id === id);
    const removed = items.filter(old => !rows.some(row => row.id === old.id));
    const changed = removed.length || rows.some(row => prior(row.id)?.text !== row.text.trim());
    const valid = rows.every(row => row.text.trim()) && ['goal', 'acceptance'].every(s => rows.some(row => row.section === s));
    const hold = !!(state.hold || state.paused);
    function adopt({ items: proposed }) {
      if (!Array.isArray(proposed) || !proposed.length || proposed.length > 100) return false;
      const used = new Set();
      for (const row of proposed) {
        if (!sections.includes(row?.section) || typeof row.text !== 'string' || !row.text.trim() || row.text.length > 600 ||
          (row.id && (used.has(row.id) || prior(row.id)?.section !== row.section))) return false;
        used.add(row.id);
      }
      setRows(proposed.map(({ id, section, text }) => ({ id, section, text })));
      return true;
    }
    return h('details', { className: 'dpt-editor', open: true },
      h('summary', null, t('taskEditing') + ' · v' + state.current),
      h('p', { role: 'status' }, t('editStatus')),
      h(Discussion, { sessionId, run, t, onUse: adopt, disabled: !!pending, context: { editId, rev: state.rev, draft: rows } }),
      h('fieldset', { disabled: !!pending },
        rows.map((row, i) => {
          const old = prior(row.id);
          const label = (row.id ?? '+') + ' · ' + t('taskSection_' + row.section);
          return h('div', { key: row.id || i },
            h('strong', null, label),
            old && old.text !== row.text.trim() && h('del', null, old.text),
            h('textarea', { rows: 2, maxLength: 600, className: 'dpt-cq-text', 'aria-label': label, value: row.text,
              onChange: e => setRows(rows.map((r, j) => i === j ? { ...r, text: e.target.value } : r)) }),
            button(t('editRemove'), () => setRows(rows.filter((_, j) => j !== i))));
        }),
        removed.map(row => h('del', { key: row.id }, row.id + ' · ' + row.text)),
        h('select', { value: section, 'aria-label': t('editAdd'), onChange: e => setSection(e.target.value) },
          sections.map(s => h('option', { key: s, value: s }, t('taskSection_' + s)))),
        button(t('editAdd'), () => setRows([...rows, { section, text: '' }])),
        h('div', { className: 'dpt-cc-actions' },
          discard,
          button(t(hold ? 'editHold' : 'editApply'), () => sendControl('apply-edit', { editId, items: rows }),
            !valid || !changed || state.status !== 'confirmed', true))));
  }

  function ActiveTask({ anchor, useProjection, t }) {
    const state = useProjection('deepPtcTask');
    const version = state?.versions?.find(v => String(v.seq) === String(anchor) && v.via === 'auto');
    if (!version) return null;
    const items = version.items.map(item => ({ ...item, done: state.current === version.v ? state.progress?.[item.id] : undefined }));
    const firstStep = items.find(row => row.section === 'context');
    const summary = i => ['goal', 'constraint'].includes(i.section) || i === firstStep;
    const more = items.filter(item => !summary(item));
    return h('section', { className: 'dpt-cards' },
      h('article', { className: 'dpt-cc dpt-tb', 'data-family': 'task' },
        h('header', { className: 'dpt-cc-head' },
          h('strong', { className: 'dpt-cc-title' }, t('taskAuto') + ' · v' + version.v)),
        h(ItemGroups, { t, items: items.filter(summary) }),
        more.length > 0 && h('details', null, h('summary', null, t('taskTitle')), h(ItemGroups, { t, items: more }))));
  }
  return { Editor, QuestionDiscussion, ActiveTask };
}
