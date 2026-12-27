// The Deep PTC side panel: the subagent list and the sections (panel-sections.js) in the order the user
// set by dragging or with the keyboard, remembered per browser. panel-host.js places it on screen.
export function createSidePanel({ React, h, tf, HOST, PLUGIN, useFeatures, ToolStateControls, EnvironmentSection, BackgroundJobs, LiveBackgroundJobs, OutputsSection, SshSection, CreativeSection, ProjectSection, DeepSleepSection, TaskControlBanner, projectionValue, readStored, writeStored }) {
  // ---------------------------------------------------------------------------------------------
  // The Deep PTC panel. Subagent rows follow the official subagent catalog and timing projections;
  // a row opens the official subagent chat in the right sidebar.
  // ---------------------------------------------------------------------------------------------
  // A safety cap only: the panel lists every subagent and the list scrolls inside its section.
  const AGENT_ROWS = 200;

  function subagentRows(sessions, rootId, now) {
    const catalogOf = id => {
      const value = sessions?.projectionsBySession?.[id]?.values?.subagentCatalog ?? sessions?.byId?.[id]?.projectionValues?.subagentCatalog;
      return Array.isArray(value) ? value : [];
    };
    const rows = [];
    const seen = new Set([rootId]);
    const visit = (parentId, depth) => {
      if (depth > 2) return;
      for (const entry of catalogOf(parentId)) {
        if (rows.length >= AGENT_ROWS) return;
        if (typeof entry?.id !== 'string' || seen.has(entry.id)) continue;
        seen.add(entry.id);
        const summary = sessions?.byId?.[entry.id];
        const timing = summary?.projectionValues?.subagentTiming;
        const external = entry.mode === 'external';
        // The parent's catalog refreshes only when the official dropdown opens; the session list carries
        // each session's live running flag.
        const running = !external && (entry.activity === 'running' || summary?.running === true);
        const completed = !external && entry.activity === 'inactive' && timing?.lastTurnCompleted === true;
        const duration = timing === undefined || external ? undefined : timing.active === undefined ? timing.settledMs
          : timing.settledMs + Math.max(0, (running ? now : timing.active.through) - timing.active.since);
        rows.push({ id: entry.id, parentId, mode: entry.mode, depth,
          label: entry.label ?? summary?.title ?? summary?.displayTitle ?? entry.id,
          state: external ? 'external' : running ? 'running' : completed ? 'completed' : 'idle',
          duration: Number.isFinite(duration) ? duration : undefined });
        visit(entry.id, depth + 1);
      }
    };
    visit(rootId, 0);
    return rows;
  }

  function formatDuration(ms, t) {
    const total = Math.floor(Math.max(0, ms) / 1000);
    const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
    if (h > 0) return tf(t, 'durationHours', { h, m });
    if (total >= 60) return tf(t, 'durationMinutes', { m: Math.floor(total / 60), s });
    return tf(t, 'durationSeconds', { s });
  }

  function openSubagent(row) {
    const sidebar = HOST.ctx?.get?.('sidebarRight');
    if (typeof sidebar?.openResource === 'function') {
      const query = new URLSearchParams({ parent: row.parentId, mode: row.mode ?? 'unknown' });
      sidebar.openResource(`dsh-resource://subagentchat/session/${encodeURIComponent(row.id)}?${query}`, { kind: 'subagentchat', preferNewPane: true });
      return;
    }
    const workspace = HOST.ctx?.get?.('uiWorkspace');
    if (typeof workspace?.openSession === 'function') {
      workspace.openSession({ parentSessionId: row.parentId, childSessionId: row.id, mode: row.mode });
    }
  }

  function DeepPtcPanel({ sessionId, useSessions, useProjection, useJobs, watchJobs, reset, reply, runProject, runVirtual, runCreative, runSleep, runTaskControl, form, inline, hostSections, t }) {
    const sessions = typeof useSessions === 'function' ? useSessions(state => state) : undefined;
    const preset = projectionValue(useProjection, 'agentPreset');
    const activity = projectionValue(useProjection, 'deepPtcActivity');
    const taskState = projectionValue(useProjection, 'deepPtcTask');
    const cardsState = projectionValue(useProjection, 'deepPtcCards');
    const sideSession = taskState?.side === true || cardsState?.side === true;
    const [now, setNow] = React.useState(() => Date.now());
    const deep = preset === 'deep-ptc';
    const rowsRef = React.useRef({ at: 0, rows: [] });
    if (deep && now - rowsRef.current.at >= 400) rowsRef.current = { at: now, rows: subagentRows(sessions, sessionId, now) };
    const rows = deep && !hostSections?.has('subagents') ? rowsRef.current.rows : [];
    const running = rows.filter(row => row.state === 'running').length;
    React.useEffect(() => {
      if (running === 0) return undefined;
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [running > 0]);
    const stateText = row => row.state === 'running' ? t('agentRunning') : row.state === 'completed' ? t('agentCompleted') : row.state === 'external' ? t('agentExternal') : t('agentIdle');
    // The feature tree (features.js): a section shows only while its feature takes effect.
    const features = useFeatures(form);
    const disabled = label => hostSections && deep && !sideSession ? h('section', { className: 'dpt-side-section', 'aria-label': t(label) },
      h('div', { className: 'dpt-side-label' }, t(label), h('span', { className: 'dpt-side-hint' }, t('panelFeatureOff')))) : null;
    return h('div', { className: 'dpt-panel', 'data-inline': inline ? '' : undefined, 'aria-label': t('sideTitle') },
      h('div', { className: 'dpt-side-body' },
        !deep ? h('section', { className: 'dpt-side-section' }, h('p', { className: 'dpt-side-note' }, t('sideOtherMode'))) : null,
        // The native chat already has the dock. Keep its controls in the standalone panel too.
        deep && !hostSections && !sideSession && TaskControlBanner ? h(TaskControlBanner, { sessionId, useProjection, runTaskControl, form, t }) : null,
        h(SortableSections, { t, sections: [
        { key: 'environment', label: t('environment'), node: form ? h(EnvironmentSection, { form, t }) : null },
        { key: 'sleep', label: t('sleepSection'), node: deep && !sideSession && features.effective('deepSleep') && typeof runSleep === 'function'
          ? h(DeepSleepSection, { sessionId, useProjection, runSleep, compact: !!hostSections, t }) : disabled('sleepSection') },
        { key: 'creative', label: t('creativeSwitch'), node: deep && features.effective('creativeMode') ? h(CreativeSection, {
          runCreative, runVirtual: features.effective('virtualDsh') ? runVirtual : undefined, useProjection, t }) : disabled('creativeSwitch') },
        { key: 'project', label: t('projectTab'), node: deep && features.effective('projectCards') ? h(ProjectSection, { sessionId, useProjection, reply, runProject, form, t }) : disabled('projectTab') },
        // Always present in Deep PTC, one line while empty: a first subagent fills the section instead
        // of inserting it and pushing the sections below down.
        { key: 'agents', label: t('agentsTitle'), node: deep ? h('section', { className: 'dpt-side-section dpt-side-agents', 'aria-label': t('agentsTitle'), 'data-compact': rows.length ? undefined : '' },
          h('div', { className: 'dpt-side-label' }, h('span', null, t('agentsTitle')),
            h('span', { className: 'dpt-side-hint' }, rows.length === 0 ? t('sideNone')
              : [running ? tf(t, 'jobsRunningCount', { count: running }) : '', tf(t, 'agentsCount', { count: rows.length })].filter(Boolean).join(' · '))),
          rows.length ? h('ol', { className: 'dpt-agents-list' }, ...rows.map(row =>
            h('li', { key: row.id }, h('button', { type: 'button', className: 'dpt-agent', 'data-state': row.state,
              'aria-label': `${row.label} · ${stateText(row)}`, style: { '--dpt-depth': row.depth },
              disabled: row.state === 'external', title: t('agentOpen'), onClick: () => openSubagent(row) },
              h('span', { className: 'dpt-agent-dot', 'aria-hidden': 'true' }),
              h('span', { className: 'dpt-agent-name', title: row.label }, row.label),
              row.duration !== undefined ? h('span', { className: 'dpt-agent-duration' }, formatDuration(row.duration, t)) : null)))) : null) : null },
        { key: 'jobs', label: t('jobsTitle'), node: deep ? (typeof useJobs === 'function' && typeof watchJobs === 'function'
          ? h(LiveBackgroundJobs, { key: `jobs:${sessionId}`, sessionId, useJobs, watchJobs, t })
          : h(BackgroundJobs, { key: `jobs:${sessionId}`, jobs: sessions?.jobsBySession?.[sessionId], t })) : null },
        { key: 'outputs', label: t('outputsTitle'), node: deep ? h(OutputsSection, { sessionId, outputs: activity?.outputs, t }) : null },
        { key: 'ssh', label: t('sshTitle'), node: h(SshSection, { form, ssh: deep ? activity?.ssh : undefined, t }) },
        { key: 'tools', label: t('toolsSection'), node: deep && typeof reset === 'function' ? h(ToolStateControls, { sessionId, useProjection, reset, t }) : null },
        ].filter(section => {
          if (!hostSections) return true;
          const owners = { agents: ['subagents'], jobs: ['background-jobs'], outputs: ['outputs', 'output-files', 'artifacts'], ssh: ['ssh'] };
          return !owners[section.key]?.some(id => hostSections.has(id));
        }) })));
  }

  // The order of the side panel's sections, chosen by dragging their handles; kept per browser.
  const SECTION_ORDER_KEY = `${PLUGIN}:panel-order`;

  const SECTION_KEYS = ['environment', 'sleep', 'creative', 'project', 'agents', 'jobs', 'outputs', 'ssh', 'tools'];

  function normalizeOrder(value) {
    const known = Array.isArray(value) ? value.filter((key, index) => SECTION_KEYS.includes(key) && value.indexOf(key) === index) : [];
    return [...known, ...SECTION_KEYS.filter(key => !known.includes(key))];
  }

  const SECTION_ORDER = {
    value: undefined, subs: new Set(),
    get() {
      if (this.value === undefined) {
        try {
          const saved = JSON.parse(readStored(SECTION_ORDER_KEY) ?? '[]');
          this.value = normalizeOrder(saved);
          if (Array.isArray(saved) && saved.some(key => !SECTION_KEYS.includes(key))) {
            writeStored(SECTION_ORDER_KEY, JSON.stringify(this.value));
          }
        } catch { this.value = [...SECTION_KEYS]; }
      }
      return this.value;
    },
    set(next) { this.value = normalizeOrder(next); writeStored(SECTION_ORDER_KEY, JSON.stringify(this.value)); for (const listener of this.subs) listener(); },
    subscribe(listener) { this.subs.add(listener); return () => this.subs.delete(listener); },
  };

  // Move one section before another (or to the end), keeping hidden sections where they were.
  function moveSection(order, key, before) {
    const rest = order.filter(item => item !== key);
    const index = before === undefined ? rest.length : rest.indexOf(before);
    const at = index < 0 ? rest.length : index;
    return [...rest.slice(0, at), key, ...rest.slice(at)];
  }

  const GripIcon = () => h('svg', { width: 10, height: 14, viewBox: '0 0 10 14', 'aria-hidden': 'true' },
    ...[2, 7, 12].flatMap(y => [h('circle', { key: `a${y}`, cx: 3, cy: y, r: 1.1, fill: 'currentColor' }), h('circle', { key: `b${y}`, cx: 7, cy: y, r: 1.1, fill: 'currentColor' })]));

  function SortableSections({ sections, t }) {
    const order = React.useSyncExternalStore(listener => SECTION_ORDER.subscribe(listener), () => SECTION_ORDER.get(), () => SECTION_ORDER.get());
    const [dragging, setDragging] = React.useState();
    const [drop, setDrop] = React.useState();
    const visible = sections.filter(section => section.node).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    const after = key => visible[visible.findIndex(section => section.key === key) + 1]?.key;
    const shift = (key, step) => {
      const index = visible.findIndex(section => section.key === key);
      if (visible[index + step] === undefined) return;
      // Up: before the previous section. Down: before the section after the next one (or last).
      SECTION_ORDER.set(moveSection(order, key, step < 0 ? visible[index - 1].key : visible[index + 2]?.key));
    };
    // Pointer dragging: the handle captures the pointer, the section under it becomes the drop
    // target, and its upper or lower half decides whether the dragged one lands before or after it.
    const locate = event => {
      const found = typeof document !== 'undefined' ? document.elementFromPoint?.(event.clientX, event.clientY)?.closest?.('.dpt-sortable') : undefined;
      const key = found?.getAttribute?.('data-key');
      if (!key) return undefined;
      const box = found.getBoundingClientRect?.();
      const lower = box ? event.clientY > box.top + box.height / 2 : false;
      return { key, side: lower ? 'after' : 'before' };
    };
    const finish = () => { setDragging(undefined); setDrop(undefined); };
    return h(React.Fragment, null, ...visible.map((section, index) => h('div', { key: section.key, className: 'dpt-sortable', 'data-key': section.key,
      'data-dragging': dragging === section.key ? '' : undefined,
      'data-drop': drop?.key === section.key && dragging !== section.key ? drop.side : undefined },
      h('button', { type: 'button', className: 'dpt-grip', 'aria-label': tf(t, 'panelMove', { name: section.label }), title: t('panelMoveHint'),
        onPointerDown: event => {
          if (event.button !== undefined && event.button !== 0) return;
          event.preventDefault?.();
          try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch { /* the drag still follows the pointer */ }
          setDragging(section.key);
        },
        onPointerMove: event => {
          if (dragging !== section.key) return;
          const next = locate(event);
          if (next?.key !== drop?.key || next?.side !== drop?.side) setDrop(next);
        },
        onPointerUp: event => {
          if (dragging !== section.key) return;
          const target = locate(event) ?? drop;
          if (target && target.key !== section.key) {
            SECTION_ORDER.set(moveSection(order, section.key, target.side === 'after' ? after(target.key) : target.key));
          }
          finish();
        },
        onPointerCancel: finish,
        onKeyDown: event => {
          if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); shift(section.key, -1); }
          else if (event.key === 'ArrowDown' && index < visible.length - 1) { event.preventDefault(); shift(section.key, 1); }
        } }, h(GripIcon)),
      section.node)));
  }

  return { subagentRows, DeepPtcPanel, openSubagent };
}
