// App Cast already owns the authorized capture, viewer subscription and controls.
// Borrow its overlay renderer only while this Session's panel can host its portal.
export function createCastPanel({ React, ReactDOM, h, projectionValue }) {
  const overlay = 'shell.overlay';
  const useSnapshot = source => React.useSyncExternalStore(
    fn => source?.subscribe?.(fn) ?? (() => {}), () => source?.getSnapshot?.());

  function CastViewer({ entry, slots, t }) {
    const source = React.useMemo(() => entry.inject?.()?.hooks?.windows, [entry]);
    const windows = useSnapshot(source);
    const target = React.useRef(null);
    const [floating, setFloating] = React.useState(false);
    const visible = Array.isArray(windows) && windows.length > 0;
    React.useLayoutEffect(() => {
      if (!visible) { setFloating(false); return; }
      if (floating || !target.current) return;
      const node = target.current;
      const Portal = ({ children }) => ReactDOM.createPortal(children, node);
      try {
        // Lower priority wins one list cell. Disposing restores the original entry.
        return slots.register({ name: overlay, id: 'app-cast', priority: -1, locale: entry.locale, inject: entry.inject },
          props => h(entry.component, { ...props, useDocumentPortal: () => Portal }));
      } catch { setFloating(true); }
    }, [entry, slots, visible, floating]);
    if (!visible) return null;
    return h('div', { className: 'dpt-cast' },
      h('div', { className: 'dpt-cast-target', ref: target }),
      h('button', { className: 'dpt-btn', type: 'button', onClick: () => setFloating(!floating) },
        t(floating ? 'castDock' : 'castFloat')));
  }

  return function CastPanel({ sessionId, useProjection, slots, mounted, t }) {
    const current = useSnapshot(mounted);
    const preset = projectionValue(useProjection, 'agentPreset');
    const entry = React.useSyncExternalStore(
      fn => slots.subscribe(overlay, fn),
      () => slots.entries(overlay).find(row => row.options?.id === 'app-cast' &&
        (row.options.priority ?? 0) === 0 && row.locale === 'appCast'));
    if (preset !== 'deep-ptc' || !sessionId || current !== sessionId ||
        !entry?.component || typeof ReactDOM?.createPortal !== 'function') return null;
    return h(CastViewer, { key: sessionId, entry, slots, t });
  };
}
