// The host owns both the main model selector and the transcript. This section only
// manages permissions, work items and links to official child conversations.
export function createModelConsole({
  React,
  h,
  tf,
  ReactDOM,
  HOST,
  projectionValue,
  useFeatures,
  openSubagent,
  openConversationTab,
  commandError,
  DeepGroupHeaderButton,
  GROUP_STORE,
}) {
  const legacy = new Set();
  const sections = new Map();
  const same = (a, b) => a?.provider === b?.provider && a?.model === b?.model;
  const title = route => (route ? route.provider.replace(/^deep-group-/u, '') + ' · ' + route.model : '—');
  const running = row => ['running', 'starting', 'stopping'].includes(row.run);

  function useVisible(props) {
    const preset = projectionValue(props.useProjection, 'agentPreset');
    const task = projectionValue(props.useProjection, 'deepPtcTask');
    const cards = projectionValue(props.useProjection, 'deepPtcCards');
    const features = useFeatures(props.form);
    return preset === 'deep-ptc' && features.effective('deepGroup') && !task?.delegated && !task?.side && !cards?.side;
  }

  function ModelHeader(props) {
    const { sessionId, t } = props;
    const visible = useVisible(props);
    const [open, setOpen] = React.useState(false);
    const ref = React.useRef(null);
    const [style, setStyle] = React.useState({});
    React.useEffect(() => setOpen(false), [sessionId]);
    React.useEffect(() => {
      if (!open || typeof document === 'undefined') return;
      const close = e => {
        if (
          e.key === 'Escape' ||
          (e.type === 'pointerdown' &&
            !ref.current?.contains(e.target) &&
            !e.target.closest?.('[data-dpt-model-dialog]') &&
            // The nested team menu is a portal on the document body.
            e.target.closest?.('[data-dpt-group-dialog]')?.dataset.dptGroupDialog !== sessionId)
        )
          setOpen(false);
      };
      document.addEventListener('keydown', close);
      document.addEventListener('pointerdown', close);
      return () => {
        document.removeEventListener('keydown', close);
        document.removeEventListener('pointerdown', close);
      };
    }, [open, sessionId]);
    if (!visible) return null;
    const activate = () => {
      const section = sections.get(sessionId);
      if (section?.node?.getClientRects?.().length) {
        section.show();
        section.node.scrollIntoView?.({ block: 'start' });
        section.node.focus?.({ preventScroll: true });
        return;
      }
      const r = ref.current?.getBoundingClientRect?.();
      if (r)
        setStyle({
          boxSizing: 'border-box',
          maxWidth: 'calc(100vw - 16px)',
          top: Math.min(r.bottom + 6, window.innerHeight * 0.3),
          right: Math.max(8, Math.min(window.innerWidth - 366, window.innerWidth - r.right)),
        });
      setOpen(!open);
    };
    const popup = open
      ? h(
          'div',
          {
            className: 'dpt-dg-popover dpt-mc-dialog',
            role: 'dialog',
            'aria-label': t('groupTitle'),
            'data-plugin': 'dsh-deep-ptc-mode',
            'data-dpt-model-dialog': sessionId,
            style,
          },
          h(
            'div',
            { className: 'dpt-mc-line' },
            h('strong', null, t('groupTitle')),
            h('button', { type: 'button', className: 'dpt-link', onClick: () => setOpen(false) }, t('mcClose'))
          ),
          h(ConsoleBody, { ...props, key: sessionId })
        )
      : null;
    return h(
      'div',
      { className: 'dpt-dg-header', 'data-dpt-group-header': sessionId },
      h(
        'button',
        {
          ref,
          type: 'button',
          className: 'dpt-dg-trigger',
          'aria-expanded': open,
          onClick: activate,
          title: t('mcOpen'),
        },
        h(
          'svg',
          {
            width: 15,
            height: 15,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.3,
            'aria-hidden': true,
          },
          h('circle', { cx: 8, cy: 3, r: 2 }),
          h('path', { d: 'M8 5v3H3v3m5-3h5v3' }),
          h('circle', { cx: 3, cy: 13, r: 2 }),
          h('circle', { cx: 13, cy: 13, r: 2 })
        ),
        t('groupTitle')
      ),
      popup && ReactDOM?.createPortal && typeof document !== 'undefined'
        ? ReactDOM.createPortal(popup, document.body)
        : popup
    );
  }

  function ModelPanel(props) {
    const visible = useVisible(props);
    const { sessionId, t } = props;
    const ref = React.useRef(null);
    const [open, setOpen] = React.useState(false);
    const model = projectionValue(props.useProjection, 'deepPtcModel');
    const team = projectionValue(props.useProjection, 'deepPtcTeam');
    const count =
      team?.items?.filter(i => i.native?.parent === sessionId && !i.closedAt && i.phase !== 'accepted').length ?? 0;
    React.useEffect(() => {
      if (!visible) return;
      const entry = { node: ref.current, show: () => setOpen(true) };
      sections.set(sessionId, entry);
      return () => {
        if (sections.get(sessionId) === entry) sections.delete(sessionId);
      };
    }, [visible, sessionId]);
    if (!visible) return null;
    return h(
      'section',
      { ref, className: 'dpt-mc', tabIndex: -1, 'data-dpt-models': sessionId },
      h(
        'button',
        { className: 'dpt-mc-switch', type: 'button', 'aria-expanded': open, onClick: () => setOpen(v => !v) },
        h('span', null, (open ? '▾ ' : '▸ ') + t('mcDelegation')),
        h(
          'span',
          null,
          count
            ? tf(t, 'mcPending', { count })
            : model?.policy?.mode === 'selected'
              ? tf(t, 'mcCount', { count: model.policy.routes.length })
              : t(model?.policy?.mode === 'off' ? 'mcOff' : 'mcChoose')
        )
      ),
      open ? h(ConsoleBody, { ...props, key: sessionId }) : null
    );
  }

  function WorkRow({ row, sessionId, t, save, busy }) {
    const [note, setNote] = React.useState('');
    const [confirm, setConfirm] = React.useState(false);
    const cmd = (op, extra = {}) => save({ op, itemId: row.itemId, expectRev: row.rev, ...extra });
    const button = (key, fn, disabled) =>
      h('button', { type: 'button', className: 'dpt-btn', disabled: busy || disabled, onClick: fn }, t(key));
    const verdict = v => cmd('work-review', { deliveryId: row.delivery.id, verdict: v, text: note.trim() });
    const status = row.phase === 'cancelled' ? 'cancelled' : row.stale
      ? 'outdated'
      : running(row) || ['unknown', 'stopped'].includes(row.run)
        ? row.run
        : row.phase;
    return h(
      'article',
      { className: 'dpt-mc-work', 'data-phase': status },
      h(
        'div',
        { className: 'dpt-mc-line' },
        h('strong', null, row.itemId + ' · ' + row.title),
        h('span', { className: 'dpt-mc-state' }, t('mc_' + status))
      ),
      h('div', { className: 'dpt-mc-muted' }, title(row.route)),
      row.waitingFor?.length ? h('p', null, t('mcDepends') + ' ' + row.waitingFor.join(', ')) : null,
      row.latest
        ? h('p', null, [row.latest.done || row.latest.text, row.latest.next].filter(Boolean).join(' → '))
        : null,
      ...row.blockers.map(b => h('p', { key: b.id, role: 'status' }, b.id + ' · ' + b.what)),
      row.run === 'unknown' && row.phase !== 'cancelled' && !row.note
        ? h('p', { role: 'status' }, t('mcInterrupted')) : null,
      row.note ? h('p', { role: 'status' }, row.note) : null,
      h(
        'details',
        null,
        h('summary', null, t('mcChecks')),
        h('ul', null, ...row.acceptance.map((line, i) => h('li', { key: i }, line))),
        row.delivery
          ? h(
              'div',
              null,
              h('b', null, row.delivery.id),
              h('p', null, row.delivery.summary),
              h('ul', null, ...(row.delivery.evidence ?? []).map((line, i) => h('li', { key: i }, line)))
            )
          : null,
        row.review ? h('p', null, row.review.text) : null
      ),
      row.phase !== 'cancelled' && row.delivery?.status === 'submitted' && row.run === 'settled' && !row.stale
        ? h(
            'div',
            null,
            h('textarea', {
              value: note,
              placeholder: t('mcReview'),
              'aria-label': t('mcReview'),
              onChange: e => setNote(e.target.value),
            }),
            h(
              'div',
              { className: 'dpt-mc-buttons' },
              button('mcAccept', () => verdict('pass'), !note.trim()),
              button('mcChanges', () => verdict('changes'), !note.trim())
            )
          )
        : null,
      h(
        'div',
        { className: 'dpt-mc-buttons' },
        row.childId
          ? button('mcView', () => openSubagent({ id: row.childId, parentId: sessionId, mode: 'continuable' }))
          : null,
        row.phase !== 'cancelled' && (running(row) || row.needsCheck)
          ? button(row.run === 'unknown' ? 'mcCheckStop' : 'mcStop', () => cmd('work-stop'))
          : null,
        !running(row) && !['accepted', 'cancelled'].includes(row.phase)
          ? button(confirm ? 'mcCancelConfirm' : 'mcCancel', () => (confirm ? cmd('work-cancel') : setConfirm(true)))
          : null
      )
    );
  }

  function ConsoleBody(props) {
    const { t, sessionId, useProjection } = props;
    const projection = projectionValue(useProjection, 'deepPtcModel');
    const selection = projectionValue(useProjection, 'modelSelection');
    const team = projectionValue(useProjection, 'deepPtcTeam');
    const task = projectionValue(useProjection, 'deepPtcTask');
    const group = projectionValue(useProjection, 'deepPtcGroup');
    const [data, setData] = React.useState();
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [filter, setFilter] = React.useState('');
    const [legacyOn, setLegacy] = React.useState(legacy.has(sessionId));
    const [finish, setFinish] = React.useState(false);
    const runningIds = (data?.items ?? []).filter(running).map(row => row.childId).join(',');
    React.useEffect(() => setFinish(false), [runningIds]);
    const [reset, setReset] = React.useState(false);
    const latest = React.useRef(0);
    const pending = React.useRef();
    const saving = React.useRef(false);
    const mounted = React.useRef(true);
    React.useEffect(() => {
      mounted.current = true;
      return () => { mounted.current = false; };
    }, []);
    const reload = async (refresh = false) => {
      if (!mounted.current) return;
      const id = ++latest.current;
      pending.current?.abort();
      const controller = pending.current = typeof AbortController === 'function' ? new AbortController() : undefined;
      try {
        const res = await fetch(
          '/deep-ptc/group/models?sessionId=' + encodeURIComponent(sessionId) + (refresh ? '&refresh=1' : ''),
          { cache: 'no-store', signal: controller?.signal }
        );
        const result = await res.json();
        if (!result.ok) throw new Error(result.error || t('mcFailed'));
        if (id !== latest.current) return;
        setData(result.data);
        if (refresh) await HOST.ctx?.get?.('modelDirectories')?.refreshCatalog?.();
      } catch (e) {
        if (id === latest.current) setError(e.message);
      }
    };
    React.useEffect(() => {
      void reload();
      return () => {
        latest.current++;
        pending.current?.abort();
      };
    }, [sessionId, projection?.policy?.rev]);
    // Team events can arrive many times during a single call. Refresh only the work
    // list without querying every model provider, and ignore late responses.
    React.useEffect(() => {
      if (!data || typeof fetch !== 'function') return;
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
      let active = true;
      const id = latest.current;
      fetch('/deep-ptc/group/models?only=work&sessionId=' + encodeURIComponent(sessionId), { cache: 'no-store', signal: controller?.signal })
        .then(response => response.json())
        .then(result => {
          if (active && id === latest.current && result.ok) setData(old => ({ ...old, items: result.data.items }));
        })
        .catch(() => {});
      return () => {
        active = false;
        controller?.abort();
      };
    }, [sessionId, team?.seq, task?.rev]);
    const save = async input => {
      if (saving.current) return;
      saving.current = true;
      setBusy(true);
      setError('');
      try {
        if (!HOST.runModels) throw new Error(t('mcFailed'));
        const result = await HOST.runModels(sessionId, input);
        const message = commandError(result, t);
        if (message) throw new Error(message);
        await reload();
      } catch (e) {
        setError(e.message);
        await reload();
      } finally {
        saving.current = false;
        setBusy(false);
      }
    };
    const button = (label, fn, disabled = false) =>
      h('button', { type: 'button', className: 'dpt-link', disabled: busy || disabled, onClick: fn }, t(label));
    const refresh = async () => {
      if (saving.current) return;
      saving.current = true;
      setBusy(true);
      setError('');
      try { await reload(true); }
      finally { saving.current = false; setBusy(false); }
    };
    if (!data)
      return h(
        'div',
        { className: 'dpt-mc', role: 'status' },
        error || t('groupModelLoading'),
        error ? button('projectRefresh', refresh) : null
      );
    const p = data.policy;
    const all = data.groups.flatMap(g => g.entries);
    // A partial directory after a provider outage must not silently revoke a saved selection.
    const picked = p.mode === 'selected' ? p.routes : [];
    const missing = picked.filter(route => !all.some(m => m.enabled && same(m, route)));
    const change = fields => void save({
      op: 'model-policy', ...p, routes: picked.map(({ provider, model }) => ({ provider, model })),
      ...fields, finishCurrent: finish,
    });
    const pick = m => {
      const routes = picked.some(item => same(item, m))
        ? picked.filter(item => !same(item, m)) : [...picked, m];
      change({ mode: 'selected', routes: routes.map(({ provider, model }) => ({ provider, model })) });
    };
    const chips = (field, entries) =>
      h(
        'div',
        { className: 'dpt-mc-options' },
        ...entries.map(([value, key]) =>
          h(
            'button',
            {
              key: value,
              type: 'button',
              'aria-pressed': p[field] === value,
              disabled: busy,
              onClick: () =>
                change({ [field]: value, ...(field === 'mode' ? { routes: value === 'selected' ? picked : [] } : {}) }),
            },
            t(key)
          )
        )
      );
    const history = Object.entries(group?.threads ?? {}).filter(([, list]) => Array.isArray(list) && list.length);
    const active = data.items.filter(row => !['accepted', 'cancelled'].includes(row.phase));
    const available = all.filter(row => row.enabled);
    const main = selection?.next || data.main;
    const primary = all.find(m => same(m, main));
    const primaryName = data.groups.find(g => g.id === main?.provider)?.name?.replace(/ · Deep PTC$/u, '');
    const unknown = data.uncertain || projection?.channels?.some(row => row.phase === 'unknown');
    const past = data.items.filter(row => ['accepted', 'cancelled'].includes(row.phase));
    const hasLegacy = history.length || group?.awake?.length || team?.leader;
    return h(
      'div',
      { className: 'dpt-mc', 'data-dpt-model-console': sessionId, 'aria-busy': busy },
      h(
        'div',
        { className: 'dpt-mc-line' },
        h('span', { className: 'dpt-mc-muted' }, t('mcMain')),
        button('projectRefresh', refresh)
      ),
      h('strong', { title: title(main) }, primary ? primary.name + ' · ' + primaryName : title(main)),
      h('div', { className: 'dpt-mc-muted' }, t(main?.provider?.startsWith('deep-group-') ? 'mcBackground' : 'mcSwitchHint')),
      ...(projection?.channels ?? [])
        .filter(c => c.phase === 'running')
        .map(row =>
          h('p', { key: title(row), role: 'status' }, title(row) + ' · ' + (row.tools.at(-1) || t('mc_running')))
        ),
      error ? h('p', { role: 'alert' }, error) : null,
      h(
        'div',
        { className: 'dpt-mc-line' },
        h('strong', null, t('mcAllowed')),
        h('span', null, tf(t, 'mcCount', { count: picked.length }))
      ),
      h(
        'div',
        { className: 'dpt-mc-options' },
        p.mode !== 'inherit' ? button('mcInherit', () => change({ mode: 'inherit', routes: [] })) : null,
        button('mcOff', () => change({ mode: 'off', routes: [] }), p.mode === 'off')
      ),
      chips('permission', [
        ['consult', 'mcConsult'],
        ['execute', 'mcExecute'],
      ]),
      h(
        'p',
        { className: 'dpt-mc-muted' },
        t(p.mode === 'off' ? 'mcDisabled' : p.mode === 'inherit' ? 'mcDefaultHint' : 'mcOnly')
      ),
      missing.length ? h('div', { role: 'alert' },
        h('p', null, t('mcMissing') + ' ' + missing.map(title).join(', ')),
        button('mcRemoveMissing', () => change({ routes: picked.filter(r => !missing.includes(r)) }))) : null,
      p.expired ? h('p', { role: 'alert' }, t('mcExpired')) : null,
      !available.length ? h('p', { role: 'status' }, t('mcGlobal')) : null,
      h('input', {
        type: 'search',
        value: filter,
        placeholder: t('mcSearch'),
        'aria-label': t('mcSearch'),
        onChange: e => setFilter(e.target.value),
      }),
      h(
        'div',
        { className: 'dpt-mc-models' },
        ...data.groups.map(g => {
          const rows = g.entries.filter(row =>
            (g.name + ' ' + row.model + ' ' + row.name).toLowerCase().includes(filter.trim().toLowerCase())
          );
          if (!rows.length) return null;
          return h(
            'div',
            { key: g.id },
            h('div', { className: 'dpt-mc-label' }, g.name),
            ...rows.map(m => {
              const reason = !m.enabled
                ? t('mcGlobalShort')
                : p.permission === 'consult' && !m.consult
                  ? t('mcNoConsult')
                  : '';
              return h(
                'label',
                { key: m.model, title: reason || title(m) },
                h('input', {
                  type: 'checkbox',
                  checked: m.checked,
                  disabled: busy || (!!reason && !m.checked),
                  onChange: () => pick(m),
                }),
                h('span', null, h('span', null, m.name), m.name !== m.model ? h('small', null, ' · ' + m.model) : null,
                  reason ? h('small', { style: { display: 'block' } }, reason) : null)
              );
            })
          );
        })
      ),
      h(
        'label',
        { className: 'dpt-mc-line' },
        t('mcLimit'),
        h(
          'select',
          {
            value: Math.min(p.concurrency, data.hostLimit),
            disabled: busy,
            onChange: e => change({ concurrency: Number(e.target.value) }),
          },
          ...Array.from({ length: Math.min(32, data.hostLimit) }, (_, i) =>
            h('option', { value: i + 1, key: i }, i + 1)
          )
        )
      ),
      active.some(running)
        ? h(
            'label',
            null,
            h('input', { type: 'checkbox', checked: finish, onChange: e => setFinish(e.target.checked) }),
            t('mcFinish')
          )
        : null,
      active.length
        ? h(
            'div',
            { className: 'dpt-mc-line' },
            h('strong', null, t('mcWork')),
            button('mcStopAll', () => change({ mode: 'off', routes: [] }))
          )
        : null,
      ...active.map(row => h(WorkRow, { key: JSON.stringify([row.itemId, row.rev, row.delivery?.id]), row, sessionId, t, save, busy })),
      past.length
        ? h(
            'details',
            null,
            h('summary', null, tf(t, 'mcPast', { count: past.length })),
            ...past.map(row => h(WorkRow, { key: JSON.stringify([row.itemId, row.rev, row.delivery?.id]), row, sessionId, t, save, busy }))
          )
        : null,
      h(
        'div',
        { className: 'dpt-mc-buttons' },
        button('teamTab', () => openConversationTab(sessionId, node => node.textContent.trim() === t('teamTab')))
      ),
      h(
        'details',
        { open: unknown || undefined },
        h('summary', null, t('mcMore')),
        ...data.errors.map((row, i) => h('p', { key: i }, row.name + ' · ' + (row.reason || t('mcFailed')))),
        h('p', { className: 'dpt-mc-muted' }, t('mcScope')),
        unknown ? h('p', { role: 'alert' }, t('mcUnknown')) : null,
        button(reset ? 'mcConfirmReset' : 'mcReset', () => {
          if (reset) {
            setReset(false);
            void save({ op: 'model-reset' });
          } else setReset(true);
        }),
        ...history.map(([member, rows]) =>
          h(
            'details',
            { key: member },
            h('summary', null, member + ' · ' + t('mcHistory')),
            ...rows.map((row, i) =>
              h('p', { key: row.id || i }, h('b', null, row.from || row.role), ' ', row.text || row.title)
            )
          )
        ),
        hasLegacy
          ? button(legacyOn ? 'mcLegacyOff' : 'mcLegacyOn', () => {
              if (legacyOn) legacy.delete(sessionId);
              else legacy.add(sessionId);
              GROUP_STORE.emitAwake();
              setLegacy(!legacyOn);
            })
          : null,
        legacyOn ? h(DeepGroupHeaderButton, props) : null
      )
    );
  }
  return { ModelPanel, ModelHeader, legacy };
}
