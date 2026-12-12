// Where the Deep PTC panel appears: its preferences (width, collapsed, capsule placement, location),
// the capsule in the composer dock or toolbar, the panel docked beside the conversation or floating,
// the right sidebar tab, and the resize handle. side-panel.js draws what is inside.
export function createPanelHost({ React, h, ReactDOM, HOST, PLUGIN, Boundary, SESSIONS, appearancePlugin, envLabel, useSettingsForm, projectionValue, BETTER_TAB, BETTER, TAB_KIND, readStored, writeStored, subagentRows, DeepPtcPanel }) {
  const PANEL_WIDTH = 280;

  const PANEL_MIN_WIDTH = 240;

  const PANEL_MAX_WIDTH = 640;

  const PANEL_MIN_ROOM = 820;

  // A docked panel never squeezes the conversation below this width.
  const CHAT_MIN_WIDTH = 540;

  const PANEL_COLLAPSED_KEY = `${PLUGIN}:side-panel-collapsed`;

  const PANEL_WIDTH_KEY = `${PLUGIN}:side-panel-width`;

  const CAPSULE_KEY = `${PLUGIN}:capsule-placement`;

  const PLACEMENTS = ['auto', 'dock', 'toolbar', 'hidden'];

  // Where the panel itself opens: beside the conversation, or as a right-sidebar page (the host's own
  // sidebar, or dsh-better-sidebar's when that plugin is installed).
  const LOCATION_KEY = `${PLUGIN}:panel-location`;

  const LOCATIONS = ['beside', 'sidebar'];

  const readPanelWidth = () => {
    const value = Number(readStored(PANEL_WIDTH_KEY));
    return Number.isFinite(value) && value > 0 ? Math.round(value) : PANEL_WIDTH;
  };

  const readPlacement = () => { const value = readStored(CAPSULE_KEY); return PLACEMENTS.includes(value) ? value : 'auto'; };

  const readLocation = () => { const value = readStored(LOCATION_KEY); return LOCATIONS.includes(value) ? value : 'beside'; };

  // Viewer preferences (collapsed, width, capsule placement) and each conversation's open state, shared
  // by the panel host in the composer dock, the capsule wherever it sits, and the right-sidebar tab.
  const PANEL = {
    collapsed: readStored(PANEL_COLLAPSED_KEY) === '1',
    width: readPanelWidth(),
    placement: readPlacement(),
    location: readLocation(),
    // Each mounted conversation's panel props (a ref), so a sidebar page can draw the same panel.
    native: new Map(), hosts: new Map(),
    peek: new Map(), wide: new Map(), version: 0, subs: new Set(),
    subscribe(listener) { this.subs.add(listener); return () => this.subs.delete(listener); },
    emit() { this.version++; for (const listener of [...this.subs]) { try { listener(); } catch (error) { console.warn(`[${PLUGIN}]`, error); } } },
    isOpen(id) { return (this.wide.get(id) === true && !this.collapsed) || this.peek.get(id) === true; },
    // A layout change (docked, floating, covered) closes a floating peek, as before.
    setWide(id, wide) {
      if (this.wide.get(id) === wide) return;
      if (wide === undefined) this.wide.delete(id); else this.wide.set(id, wide);
      this.peek.delete(id);
      this.emit();
    },
    setCollapsed(value) { this.collapsed = value; writeStored(PANEL_COLLAPSED_KEY, value ? '1' : '0'); },
    toggle(id) {
      if (this.wide.get(id)) this.setCollapsed(!this.collapsed);
      else this.peek.set(id, this.peek.get(id) !== true);
      this.emit();
    },
    open(id) {
      if (id === undefined) return;
      if (this.wide.get(id)) this.setCollapsed(false); else this.peek.set(id, true);
      this.emit();
    },
    setWidth(width, persist) {
      const next = Math.round(width);
      if (Number.isFinite(next) && next > 0 && next !== this.width) { this.width = next; this.emit(); }
      if (persist) writeStored(PANEL_WIDTH_KEY, String(this.width));
    },
    setPlacement(value) {
      if (!PLACEMENTS.includes(value) || value === this.placement) return;
      this.placement = value;
      writeStored(CAPSULE_KEY, value);
      this.emit();
    },
    setLocation(value) {
      if (!LOCATIONS.includes(value) || value === this.location) return;
      this.location = value;
      writeStored(LOCATION_KEY, value);
      this.emit();
    },
    // The capsule: in the sidebar location it opens the sidebar page; beside the conversation (or when
    // no sidebar can open) it shows or hides the panel there.
    activate(id) {
      if (this.location === 'sidebar' && openInSidebar(id)) return;
      const section = this.native.get(id);
      if (section) {
        section.current?.scrollIntoView?.({ block: 'nearest' });
        section.current?.focus?.({ preventScroll: true });
        return;
      }
      this.toggle(id);
    },
    // Another window changed a preference.
    sync(event) {
      if (event.key !== null && ![PANEL_COLLAPSED_KEY, PANEL_WIDTH_KEY, CAPSULE_KEY, LOCATION_KEY].includes(event.key)) return;
      this.collapsed = readStored(PANEL_COLLAPSED_KEY) === '1';
      this.width = readPanelWidth();
      this.placement = readPlacement();
      this.location = readLocation();
      this.emit();
    },
  };

  // Open the Deep PTC page in the right sidebar: dsh-better-sidebar's page when it is loaded, the
  // host's own tab otherwise. False when neither can open, so the caller falls back to the panel.
  function openInSidebar(sessionId) {
    try {
      if (typeof BETTER.service?.openTab === 'function') {
        BETTER.service.openTab({ type: BETTER_TAB }, sessionId === undefined ? undefined : { sessionId });
        return true;
      }
      const sidebar = HOST.ctx?.get?.('sidebarRight');
      if (typeof sidebar?.openTab === 'function') { sidebar.openTab(TAB_KIND, { revealIfOpened: true }); return true; }
    } catch (error) { console.warn(`[${PLUGIN}] sidebar page did not open:`, error); }
    return false;
  }

  const getPanelVersion = () => PANEL.version;

  const subscribePanel = listener => PANEL.subscribe(listener);

  function usePanel() {
    React.useSyncExternalStore(subscribePanel, getPanelVersion, getPanelVersion);
    return PANEL;
  }

  // dsh-claude-style folds the composer into one row, which leaves no room for a row of our own below it.
  const compactComposer = () => typeof document !== 'undefined'
    && (document.body?.hasAttribute?.('data-dsh-claude-style') === true || appearancePlugin() === 'dsh-claude-style');

  function subscribeCompact(listener) {
    if (typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) return () => {};
    const observer = new MutationObserver(listener);
    try {
      observer.observe(document.body, { attributes: true, attributeFilter: ['data-dsh-claude-style'] });
      if (document.head) observer.observe(document.head, { childList: true });
    } catch { /* detection stays as first read */ }
    return () => observer.disconnect();
  }

  const useCompactComposer = () => React.useSyncExternalStore(subscribeCompact, compactComposer, compactComposer);

  const resolvePlacement = compact => PANEL.placement === 'auto' ? (compact ? 'toolbar' : 'dock') : PANEL.placement;

  // Floating widgets pinned to the window's bottom-right corner (the dsh-whale-widget whale) cover the
  // bottom of the panel; the panel body reserves that height so its last controls scroll clear of it.
  const CORNER_FLOATERS = '.dshwv-root .dshwv-img';

  function cornerInset(box) {
    if (typeof document === 'undefined') return 0;
    let inset = 0;
    for (const node of document.querySelectorAll?.(CORNER_FLOATERS) ?? []) {
      const rect = node.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const overlaps = rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top;
      if (overlaps) inset = Math.max(inset, box.bottom - rect.top);
    }
    // Never more than half the panel: the panel stays usable under a widget scaled up very large.
    return Math.round(Math.min(inset, (box.bottom - box.top) / 2));
  }

  // Measure the conversation itself, so the panel follows native sidebar resizing and is hidden
  // when that conversation is covered by a fullscreen sidebar.
  function useSidePanelLayout(sessionId, marker) {
    const [layout, setLayout] = React.useState();
    React.useEffect(() => {
      if (typeof document === 'undefined' || typeof ReactDOM?.createPortal !== 'function') return undefined;
      let frame;
      let previous;
      const watched = new Set();
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined;
      function measure() {
        frame = undefined;
        const region = marker.current?.closest?.('[data-conversation-region="chat"]')
          ?? [...document.querySelectorAll('[data-conversation-region="chat"]')]
            .find(node => node.getAttribute('data-conversation-session') === sessionId);
        const rect = region?.getBoundingClientRect();
        const room = region?.parentElement?.getBoundingClientRect() ?? rect;
        const fullscreen = [...document.querySelectorAll('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]')]
          .some(node => node.getClientRects().length > 0);
        if (!rect || rect.width <= 0 || rect.height <= 0 || fullscreen || region.closest('[hidden],[aria-hidden="true"]')) {
          if (previous !== undefined) { previous = undefined; setLayout(undefined); }
          return;
        }
        const targets = [region, region.parentElement].filter(Boolean);
        for (const node of watched) {
          if (!targets.includes(node)) { resize?.unobserve(node); watched.delete(node); }
        }
        for (const node of targets) {
          if (node && !watched.has(node)) { resize?.observe(node); watched.add(node); }
        }
        const wide = room.width >= PANEL_MIN_ROOM;
        const composer = region.querySelector('[data-composer-seat]')?.getBoundingClientRect();
        const fit = Math.max(0, room.width - 24);
        const maxWidth = Math.min(fit, Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, wide ? room.width - CHAT_MIN_WIDTH : fit)));
        const minWidth = Math.min(PANEL_MIN_WIDTH, maxWidth);
        const next = { region, wide, minWidth, maxWidth, top: Math.round(rect.top), right: Math.round(window.innerWidth - room.right),
          height: Math.round(wide ? rect.height : Math.max(0, Math.min(rect.height, (composer?.top ?? rect.bottom) - rect.top - 8))),
          width: Math.min(maxWidth, Math.max(minWidth, PANEL.width)) };
        const right = window.innerWidth - next.right;
        next.inset = cornerInset({ left: right - next.width, right, top: next.top, bottom: next.top + next.height });
        const same = previous?.region === region
          && ['wide', 'top', 'right', 'height', 'width', 'minWidth', 'maxWidth', 'inset'].every(key => previous[key] === next[key]);
        if (!same) { previous = next; setLayout(next); }
      }
      function schedule() {
        if (frame === undefined) frame = requestAnimationFrame(measure);
      }
      const changes = typeof MutationObserver === 'function' ? new MutationObserver(records => {
        if (!previous?.region?.isConnected || records.some(record => record.type === 'attributes'
          && (record.target.contains(previous?.region) || record.target.matches?.('[data-sidebar-right-panel],.dshwv-root')))) schedule();
      }) : undefined;
      changes?.observe(document.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-sidebar-right-panel', 'data-sidebar-right-open'] });
      window.addEventListener('resize', schedule);
      // A new preferred width (dragging the edge, another window) is measured like a resize.
      const unsubscribe = PANEL.subscribe(() => { if (previous?.width !== Math.min(previous?.maxWidth ?? Infinity, Math.max(previous?.minWidth ?? 0, PANEL.width))) schedule(); });
      measure();
      return () => {
        unsubscribe();
        resize?.disconnect(); changes?.disconnect();
        window.removeEventListener('resize', schedule);
        if (frame !== undefined) cancelAnimationFrame(frame);
      };
    }, [sessionId, marker]);
    return layout;
  }

  // The capsule's one-line summary: environment, subagents, tool notices.
  function useCapsuleSummary({ sessionId, useSessions, useProjection, form, t }) {
    const sessions = typeof useSessions === 'function' ? useSessions(state => state) : undefined;
    const tools = projectionValue(useProjection, 'deepPtcTools');
    const settings = useSettingsForm(form);
    // The session store changes constantly while the agent streams; a summary a fraction of a second
    // old is indistinguishable on screen and saves a full catalog walk on every update.
    const rowsCache = React.useRef({ at: 0, rows: [] });
    const now = Date.now();
    if (now - rowsCache.current.at >= 400) rowsCache.current = { at: now, rows: subagentRows(sessions, sessionId, now) };
    const rows = rowsCache.current.rows;
    const running = rows.some(row => row.state === 'running');
    const failures = tools && typeof tools === 'object' ? (tools.report?.tools ?? []).length : 0;
    const environment = settings.status === 'ready' && settings.value ? envLabel(settings.value.environment ?? 'auto', t) : undefined;
    const label = [environment, rows.length ? `${t('agentsTitle')} ${rows.length}` : null, failures ? `${t('toolFailures')} ${failures}` : null]
      .filter(Boolean).join(' · ') || t('sideTitle');
    return { label, running };
  }

  // The capsule toggles this conversation's side panel, below the composer or in its toolbar.
  function CapsuleButton(props) {
    const { sessionId, compact, t } = props;
    usePanel();
    const { label, running } = useCapsuleSummary(props);
    return h('button', { type: 'button', className: 'dpt-capsule', 'data-compact': compact ? '' : undefined,
      'data-state': running ? 'running' : 'idle', 'aria-expanded': PANEL.location === 'sidebar' ? undefined : props.open ?? PANEL.isOpen(sessionId),
      title: compact ? `${t('capsuleOpen')} · ${label}` : t('capsuleOpen'), onClick: () => PANEL.activate(sessionId) },
      h('span', { className: 'dpt-agent-dot', 'aria-hidden': 'true' }), h('span', null, label));
  }

  // The panel's left edge. Dragging sets the preferred width (kept per viewer); arrow keys step it,
  // Home and End jump to the bounds, a double click restores the default.
  function ResizeHandle({ layout, t }) {
    const [active, setActive] = React.useState(false);
    const stop = React.useRef();
    React.useEffect(() => () => stop.current?.(), []);
    const clamp = value => Math.min(layout.maxWidth, Math.max(layout.minWidth, value));
    function onPointerDown(event) {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      const target = event.currentTarget;
      const startX = event.clientX;
      const startWidth = layout.width;
      const move = next => PANEL.setWidth(clamp(startWidth + startX - next.clientX), false);
      const end = () => {
        target.removeEventListener?.('pointermove', move);
        target.removeEventListener?.('pointerup', end);
        target.removeEventListener?.('pointercancel', end);
        document.body?.removeAttribute?.('data-dpt-resizing');
        stop.current = undefined;
        setActive(false);
        PANEL.setWidth(PANEL.width, true);
      };
      try { target.setPointerCapture?.(event.pointerId); } catch { /* the move events still reach the handle */ }
      target.addEventListener?.('pointermove', move);
      target.addEventListener?.('pointerup', end);
      target.addEventListener?.('pointercancel', end);
      document.body?.setAttribute?.('data-dpt-resizing', '');
      stop.current = end;
      setActive(true);
    }
    function onKeyDown(event) {
      const step = event.shiftKey ? 64 : 16;
      const next = event.key === 'ArrowLeft' ? layout.width + step : event.key === 'ArrowRight' ? layout.width - step
        : event.key === 'Home' ? layout.minWidth : event.key === 'End' ? layout.maxWidth : undefined;
      if (next === undefined) return;
      event.preventDefault();
      PANEL.setWidth(clamp(next), true);
    }
    return h('div', { className: 'dpt-resize', role: 'separator', 'aria-orientation': 'vertical', tabIndex: 0,
      'aria-label': t('panelResize'), title: t('panelResize'), 'data-active': active ? '' : undefined,
      'aria-valuenow': layout.width, 'aria-valuemin': layout.minWidth, 'aria-valuemax': layout.maxWidth,
      onPointerDown, onKeyDown, onDoubleClick: () => PANEL.setWidth(clamp(PANEL_WIDTH), true) });
  }

  // Follow the actual panel roster. An empty official activity still owns its section.
  function useHostSections() {
    const slots = HOST.ctx?.slots;
    const activities = HOST.ctx?.get?.('sessionPanelActivities')?.registeredActivities;
    const name = 'conversation.session.panel.section';
    // RC returns a fresh array of winning registrations on every read. React
    // needs a stable snapshot until the set of section ids actually changes.
    const ids = React.useSyncExternalStore(fn => {
      const offSlots = slots.subscribe?.(name, fn);
      const offActivities = activities?.subscribe?.(fn);
      return () => { offSlots?.(); offActivities?.(); };
    }, () => JSON.stringify([
      ...(slots.entriesOfSlot?.(name) ?? []).map(row => row.options.id),
      ...(activities?.getSnapshot() ?? []).map(row => row.id),
    ]));
    return React.useMemo(() => new Set(JSON.parse(ids)), [ids]);
  }

  function SessionPanelSection(props) {
    const { sessionId, useProjection } = props;
    const deep = projectionValue(useProjection, 'agentPreset') === 'deep-ptc';
    const hostSections = useHostSections();
    const ref = React.useRef(null);
    React.useEffect(() => {
      if (!deep) return;
      PANEL.native.set(sessionId, ref);
      PANEL.emit();
      return () => {
        if (PANEL.native.get(sessionId) === ref) { PANEL.native.delete(sessionId); PANEL.emit(); }
      };
    }, [deep, sessionId]);
    return deep ? h('div', { className: 'dpt-native-panel', ref, tabIndex: -1 },
      h(DeepPtcPanel, { ...props, key: sessionId, hostSections })) : null;
  }

  // Keep the composer capsule and the standalone fallback when no native panel is mounted.
  function PanelHost(props) {
    const { sessionId, useSessions, t } = props;
    const marker = React.useRef(null);
    const layout = useSidePanelLayout(sessionId, marker);
    usePanel();
    const placement = resolvePlacement(useCompactComposer());
    const wide = layout ? layout.wide : undefined;
    React.useEffect(() => PANEL.setWide(sessionId, wide), [sessionId, wide]);
    React.useEffect(() => () => PANEL.setWide(sessionId, undefined), [sessionId]);
    const latest = React.useRef(props);
    latest.current = props;
    React.useEffect(() => {
      PANEL.hosts.set(sessionId, latest);
      PANEL.emit();
      return () => { if (PANEL.hosts.get(sessionId) === latest) { PANEL.hosts.delete(sessionId); PANEL.emit(); } };
    }, [sessionId]);
    // In the sidebar location the panel never docks here; a peek remains the fallback when no sidebar opens.
    const native = PANEL.native.has(sessionId);
    const docked = !native && PANEL.location !== 'sidebar' && !!layout?.wide && !PANEL.collapsed;
    const open = !native && (docked || PANEL.peek.get(sessionId) === true);
    React.useEffect(() => {
      const region = layout?.region;
      if (!region) return undefined;
      region.toggleAttribute('data-dpt-panel-open', docked);
      region.style.setProperty('--dpt-panel-width', `${layout.width}px`);
      return () => { region.removeAttribute('data-dpt-panel-open'); region.style.removeProperty('--dpt-panel-width'); };
    }, [layout?.region, layout?.width, docked]);
    const sessions = typeof useSessions === 'function' ? useSessions(state => state) : undefined;
    const runningRef = React.useRef({ at: 0, rows: [] });
    const runningNow = Date.now();
    if (runningNow - runningRef.current.at >= 400) runningRef.current = { at: runningNow, rows: subagentRows(sessions, sessionId, runningNow) };
    const running = runningRef.current.rows.some(row => row.state === 'running');
    React.useEffect(() => {
      SESSIONS.setWorking(sessionId, running);
      return () => SESSIONS.setWorking(sessionId, false);
    }, [sessionId, running]);
    React.useEffect(() => {
      const seat = marker.current?.closest?.('[data-composer-seat]');
      return seat ? alignToDevicePixels(seat) : undefined;
    }, []);
    const panel = open && layout ? ReactDOM.createPortal(h('aside', { className: 'dpt-sidecar',
      'data-plugin': PLUGIN,
      'data-floating': docked ? undefined : '', 'aria-label': t('sideTitle'),
      style: { top: layout.top, right: layout.right, height: layout.height, width: layout.width,
        '--dpt-inset-bottom': layout.inset ? `${layout.inset}px` : undefined } },
      h(ResizeHandle, { layout, t }),
      h('header', { className: 'dpt-sidecar-head' }, h('h3', null, t('sideTitle')),
        h('button', { type: 'button', className: 'dpt-icon-btn', onClick: () => PANEL.toggle(sessionId), 'aria-label': t('panelClose') }, '×')),
      h(DeepPtcPanel, props)), document.body) : null;
    return h(React.Fragment, null,
      h('div', { ref: marker, className: 'dpt-capsule-row', 'data-placement': placement },
        placement === 'dock' ? h(CapsuleButton, { ...props, open: native || open }) : null,
        panel),
      open && !layout && typeof ReactDOM?.createPortal !== 'function' ? h(DeepPtcPanel, { ...props, inline: true }) : null);
  }

  // At 125 % scaling the sticky composer can come to rest on half a device pixel, and its text then
  // flickers between two rows while scrolling (#45). The composer's height decides where it rests, so it
  // is padded to whole device pixels. Nothing is padded at whole-number scaling.
  function alignToDevicePixels(seat) {
    if (typeof ResizeObserver !== 'function') return undefined;
    let pad = 0;
    const align = () => {
      const ratio = globalThis.devicePixelRatio || 1;
      const height = seat.getBoundingClientRect().height - pad;
      const device = height * ratio;
      const missing = Math.ceil(device - 0.01) - device;
      const next = Number.isInteger(ratio) || missing < 0.02 ? 0 : missing / ratio;
      if (Math.abs(next - pad) < 0.01) return;
      pad = next;
      seat.style.paddingBottom = pad ? `${pad}px` : '';
    };
    const observer = new ResizeObserver(align);
    observer.observe(seat, { box: 'border-box' });
    globalThis.addEventListener?.('resize', align);
    align();
    return () => { observer.disconnect(); globalThis.removeEventListener?.('resize', align); seat.style.paddingBottom = ''; };
  }

  function DockHost(props) {
    // Registered for every session; only Deep PTC sessions draw the capsule.
    if (projectionValue(props.useProjection, 'agentPreset') !== 'deep-ptc') return null;
    return h(Boundary, null, h(PanelHost, props));
  }

  // The compact capsule in the composer toolbar, beside the host's own controls (conversation.input.right).
  function ToolbarHost(props) {
    usePanel();
    const placement = resolvePlacement(useCompactComposer());
    if (projectionValue(props.useProjection, 'agentPreset') !== 'deep-ptc' || placement !== 'toolbar') return null;
    return h(Boundary, null, h(CapsuleButton, { ...props, compact: true }));
  }

  // The whole panel as a sidebar page. It reuses the props of the conversation's own panel host (its
  // live hooks), and without one (another mode, or not mounted) shows what applies to new sessions.
  function SidebarPanel({ sessionId, form, t, ...rest }) {
    usePanel();
    const id = sessionId ?? SESSIONS.current()?.id;
    const host = id === undefined ? undefined : PANEL.hosts.get(id)?.current;
    return h('div', { className: 'dpt-sidebar-panel' },
      h(DeepPtcPanel, { ...rest, ...host, sessionId: id, form: host?.form ?? form, t }));
  }

  const PLACEMENT_NOTES = { dock: 'panelMoved', toolbar: 'panelMovedToolbar', hidden: 'panelMovedHidden' };

  function TabHost(props) {
    const { sessionId, t } = props;
    usePanel();
    if (PANEL.location === 'sidebar') return h(SidebarPanel, props);
    const placement = resolvePlacement(useCompactComposer());
    const id = sessionId ?? SESSIONS.current()?.id;
    return h('div', { className: 'dpt-side-section' },
      h('p', { className: 'dpt-side-note' }, t(PLACEMENT_NOTES[placement])),
      h('button', { type: 'button', className: 'dpt-btn dpt-btn-block', disabled: id === undefined, onClick: () => PANEL.open(id) }, t('panelOpen')));
  }

  function TabTitle({ t }) {
    return h('span', { className: 'dpt-tab-title' }, t('sideTitle'));
  }

  return { PLACEMENTS, LOCATIONS, PANEL, usePanel, useCompactComposer, resolvePlacement, DockHost, ToolbarHost, SessionPanelSection, SidebarPanel, TabHost, TabTitle };
}
