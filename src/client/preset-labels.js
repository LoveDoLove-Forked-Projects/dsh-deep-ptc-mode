// The Deep PTC preset's name, description and status (safe mode, official shell) in the DSH display
// language wherever the host lists presets. The server publishes them language-neutral.
export function createPresetLabels({ React, h, tf }) {
  // Only slots that show one entry are localized here. The settings page lists every entry of
  // settings.section, so Deep PTC has its own page instead of a second Agent presets entry.
  const PRESET_LABEL_SLOTS = [
    ['conversation.hero.agentPreset', undefined, 'useAgentPresetSeat', 'options'],
    ['conversation.session.header.actions', 'agent-preset', 'useAgentPresets', 'options'],
  ];

  // The host publishes `Deep PTC · <status>` (presetDescription in lib/model.mjs), readable as is in
  // any language. This reads the status back so the picker can show it in the active language.
  const STATUS_PREFIX = 'Deep PTC · ';

  const SAFE_LABEL = '安全模式 Safe mode';

  const OFFICIAL_LABEL = '官方 Shell Official shell';

  function presetStatus(description) {
    if (typeof description !== 'string' || !description.startsWith(STATUS_PREFIX)) return undefined;
    const text = description.slice(STATUS_PREFIX.length);
    if (text.startsWith(SAFE_LABEL)) return { kind: 'safe', reason: text.slice(SAFE_LABEL.length).replace(/^:\s*/u, '') };
    if (text === OFFICIAL_LABEL) return { kind: 'official' };
    const environment = /^(WSL|PowerShell|Zsh|Bash)(?: \((.+)\))?$/u.exec(text);
    return environment ? { kind: 'environment', label: environment[1], distribution: environment[2] } : undefined;
  }

  function translatedPreset(row, t) {
    if (row?.id !== 'deep-ptc') return row;
    const status = presetStatus(row.description);
    let line;
    if (status?.kind === 'safe') line = status.reason ? tf(t, 'presetSafeReason', { reason: status.reason }) : t('presetSafeMode');
    else if (status?.kind === 'official') line = tf(t, 'presetEnvironment', { env: t('presetOfficial') });
    else if (status?.kind === 'environment') line = tf(t, 'presetEnvironment', { env: status.distribution ? `${status.label} (${status.distribution})` : status.label });
    return { ...row, name: t('presetName'), description: [t('presetDescription'), line].filter(Boolean).join(' ') };
  }

  function presetSnapshotTranslator(rowsKey, t) {
    const cache = new WeakMap();
    return snapshot => {
      if (!snapshot || typeof snapshot !== 'object') return snapshot;
      if (cache.has(snapshot)) return cache.get(snapshot);
      const rows = snapshot[rowsKey];
      const error = snapshot.error;
      const hasPreset = Array.isArray(rows) && rows.some(row => row.id === 'deep-ptc');
      const hasPresetError = error?.preset?.id === 'deep-ptc';
      const localized = hasPreset || hasPresetError ? {
        ...snapshot,
        ...(hasPreset ? { [rowsKey]: rows.map(row => translatedPreset(row, t)) } : {}),
        ...(hasPresetError ? { error: { ...error, preset: translatedPreset(error.preset, t) } } : {}),
      } : snapshot;
      cache.set(snapshot, localized);
      return localized;
    };
  }

  // Keep the native picker and its actions. A higher-priority slot entry supplies localized
  // display snapshots only for our row, while the host owns the actual selection and preset.
  function installPresetLabels(slots, t, useLocaleRevision) {
    if (typeof slots.entriesOfSlot !== 'function' || typeof slots.entries !== 'function' || typeof slots.subscribe !== 'function') return;
    for (const [name, id, hook, rows] of PRESET_LABEL_SLOTS) {
      slots.inject(name, () => {
        let original;
        let dispose;
        const sync = () => {
          const entry = slots.entries(name).find(item => item.options?.id === id && (item.options?.priority ?? 0) === 0
            && item.locale === 'settings.agentPreset' && !item.children && !item.store && typeof item.component === 'function');
          if (entry === original) return;
          original = entry;
          dispose?.();
          dispose = undefined;
          if (!entry) return;
          function LocalizedPresetSlot(props) {
            const revision = useLocaleRevision();
            const translate = React.useMemo(() => presetSnapshotTranslator(rows, t), [revision]);
            const useRoster = props[hook];
            const useLocalizedRoster = React.useCallback((select, equal) => useRoster(
              snapshot => select(translate(snapshot)), equal), [useRoster, translate]);
            return h(entry.component, typeof useRoster === 'function' ? { ...props, [hook]: useLocalizedRoster } : props);
          }
          try {
            dispose = slots.register({ ...entry.options, name, priority: -1, locale: entry.locale, inject: entry.inject }, LocalizedPresetSlot);
          } catch { /* Another plugin may already own the presentation slot. */ }
        };
        const unsubscribe = slots.subscribe(name, sync);
        sync();
        return () => { unsubscribe(); dispose?.(); };
      });
    }
  }

  return { installPresetLabels };
}
