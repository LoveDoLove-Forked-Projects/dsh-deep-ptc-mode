import { groupCliNames } from './group-members.js';

// Settings → Deep PTC: the plugin manager card and four modules (basic, skills,
// cards, Deep Group) with their sections: environment card, notices, appearance, capsule and panel placement,
// diagnostics, the skill list and the card switches.
export function createSettingsPage({ React, h, tf, appearancePlugin, getEffects, getEffectsChoice, subscribeEffects, toggleEffects, diagnostics, SkillSwitch, skillSummary, SoundSettings, useFormValue, useFeatures, allowedEnvironments, shellLabel, PLACEMENTS, LOCATIONS, BETTER, PANEL, usePanel, useCompactComposer, resolvePlacement }) {
  function Card({ view, form, t }) {
    const subscribe = React.useCallback(listener => form.subscribe(listener), [form]);
    const read = React.useCallback(() => form.getSnapshot(), [form]);
    const state = React.useSyncExternalStore(subscribe, read, read);
    const [environment, setEnvironment] = React.useState('auto');
    const [distribution, setDistribution] = React.useState('');
    const [shellExecutable, setShellExecutable] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [failed, setFailed] = React.useState(false);
    const draftRevision = React.useRef();
    const dirty = React.useRef(false);
    React.useEffect(() => {
      if (!state.value || dirty.current) return;
      setEnvironment(state.value.environment);
      setDistribution(state.value.wslDistribution ?? '');
      setShellExecutable(state.value.shellExecutable ?? '');
      draftRevision.current = state.revision;
    }, [state.value, state.revision]);
    if (view === 'summary') return t('summary');
    if (state.status !== 'ready') return h('p', null, t('loading'));
    const platform = state.value.hostPlatform;
    const allowed = allowedEnvironments(platform);
    const windowsBash = platform === 'win32' && environment === 'bash';
    const disabled = !state.writable || saving;
    const changed = () => {
      if (!dirty.current) draftRevision.current = state.revision;
      dirty.current = true;
      setMessage('');
    };
    async function save(event) {
      event.preventDefault();
      setSaving(true); setMessage(''); setFailed(false);
      try {
        const ok = await form.mutate([
          { op: 'set', path: ['environment'], value: environment },
          { op: 'set', path: ['wslDistribution'], value: distribution.trim() },
          { op: 'set', path: ['shellExecutable'], value: windowsBash ? shellExecutable.trim() : shellExecutable },
        ], draftRevision.current);
        if (!ok) throw new Error('Configuration was rejected');
        dirty.current = false;
        const latest = form.getSnapshot();
        draftRevision.current = latest.revision;
        setEnvironment(latest.value?.environment ?? environment);
        setDistribution(latest.value?.wslDistribution ?? distribution.trim());
        setShellExecutable(latest.value?.shellExecutable ?? shellExecutable);
        setMessage('saved');
      } catch {
        draftRevision.current = form.getSnapshot().revision;
        setFailed(true); setMessage('failed');
      } finally { setSaving(false); }
    }
    const effective = environment === 'auto'
      ? (state.value.hostPlatform === 'win32' ? 'powershell' : state.value.hostPlatform === 'darwin' ? 'zsh' : 'bash')
      : environment;
    const choices = (Array.isArray(state.value.shellChoices) ? state.value.shellChoices : [])
      .filter(item => item && item.family === effective && typeof item.id === 'string');
    const showShell = effective !== 'wsl' && choices.length > 0;
    const control = { width: '100%', padding: '8px 10px', borderRadius: '6px',
      color: 'inherit', background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' };
    return h('form', { onSubmit: save, style: { display: 'grid', gap: '12px', maxWidth: '600px' } },
      h('label', { htmlFor: 'deep-ptc-environment' }, t('environment')),
      h('select', { id: 'deep-ptc-environment', value: environment, disabled, style: control,
        onChange: event => {
          changed();
          const next = event.target.value;
          if (platform === 'win32' && (environment === 'bash' || next === 'bash')) setShellExecutable('');
          setEnvironment(next);
        } },
      ...['auto', 'wsl', 'powershell', 'zsh', 'bash'].map(value =>
        h('option', { key: value, value, disabled: !allowed.includes(value) }, t(platform === 'win32' && value === 'bash' ? 'windowsBash' : value)))),
      environment === 'wsl' ? h(React.Fragment, null,
        h('label', { htmlFor: 'deep-ptc-distribution' }, t('distribution')),
        h('input', { id: 'deep-ptc-distribution', value: distribution, disabled, style: control,
          onChange: event => { changed(); setDistribution(event.target.value); } }),
        h('p', null, t('distributionHint')), h('p', null, t('wslHint'))) : null,
      windowsBash ? h(React.Fragment, null,
        h('label', { htmlFor: 'deep-ptc-shell' }, t('bashPath')),
        h('input', { id: 'deep-ptc-shell', value: shellExecutable, disabled, style: control, required: true,
          onChange: event => { changed(); setShellExecutable(event.target.value); } }),
        h('p', null, t('bashPathHint'))) : showShell ? h(React.Fragment, null,
        h('label', { htmlFor: 'deep-ptc-shell' }, t('shell')),
        h('select', { id: 'deep-ptc-shell', value: shellExecutable, disabled, style: control,
          onChange: event => { changed(); setShellExecutable(event.target.value); } },
        h('option', { value: '' }, t('shellAuto')),
        ...choices.map(item => h('option', { key: item.id, value: item.id }, shellLabel(item.label, t)))),
        h('p', null, t('shellHint'))) : null,
      h('p', null, t('sessions')),
      !state.writable ? h('p', { role: 'status' }, t('readOnly')) : null,
      message ? h('p', { role: failed ? 'alert' : 'status' }, t(message)) : null,
      h('button', { type: 'submit', disabled: disabled || (windowsBash && !shellExecutable.trim()),
        style: { justifySelf: 'start', padding: '7px 16px' } }, t(saving ? 'saving' : 'save')),
    );
  }

  function VisualEffectsSection({ t }) {
    const enabled = React.useSyncExternalStore(subscribeEffects, getEffects, getEffects);
    const choice = React.useSyncExternalStore(subscribeEffects, getEffectsChoice, getEffectsChoice);
    const appearance = choice === undefined ? appearancePlugin() : undefined;
    const label = t('visualEffects');
    return h('section', { className: 'dpt-side-section dpt-side-effects', 'aria-label': label },
      h('div', { className: 'dpt-side-label' }, h('span', null, label),
        h(SkillSwitch, { on: enabled, label, onChange: toggleEffects })),
      h('p', { className: 'dpt-side-note' }, appearance ? tf(t, 'visualEffectsAuto', { name: appearance }) : t('visualEffectsHint')));
  }

  // One switch row shared by the basic and cards modules. It owns its write and its error line, so a
  // rejected save never hides the rest of the panel.
  function ToggleRow({ form, t, setting, labelKey, hintKey, on: shown, locked = false, defaultOn = true }) {
    const stored = useFormValue(form, setting);
    const on = shown ?? stored ?? defaultOn;
    const [failed, setFailed] = React.useState(false);
    const writable = form?.getSnapshot?.()?.writable !== false && form !== undefined;
    async function set(value) {
      if (!writable) return;
      setFailed(false);
      try {
        const ok = await form.mutate([{ op: 'set', path: [setting], value }], form.getSnapshot().revision);
        if (!ok) setFailed(true);
      } catch { setFailed(true); }
    }
    return h('div', { className: 'dpt-side-section' },
      h('div', { className: 'dpt-side-label' }, h('span', null, t(labelKey)),
        h(SkillSwitch, { on, label: t(labelKey), disabled: !writable || locked, onChange: value => { void set(value); } })),
      h('p', { className: 'dpt-side-note' }, t(hintKey)),
      failed ? h('p', { className: 'dpt-side-note', role: 'alert' }, t('failed')) : null);
  }

  // The popup choice only exists on the desktop host, which is also where notifyHost is native.
  function NotifyPopupRow({ form, t }) {
    const native = useFormValue(form, 'notifyHost') === 'native';
    const popup = useFormValue(form, 'notifyPopup') ?? 'always';
    const [failed, setFailed] = React.useState(false);
    const writable = form?.getSnapshot?.()?.writable !== false && form !== undefined;
    if (!native) return null;
    async function set(value) {
      if (!writable) return;
      setFailed(false);
      try {
        const ok = await form.mutate([{ op: 'set', path: ['notifyPopup'], value }], form.getSnapshot().revision);
        if (!ok) setFailed(true);
      } catch { setFailed(true); }
    }
    return h('div', { className: 'dpt-side-section' },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('noticePopup'))),
      h('div', { className: 'dpt-seg', role: 'radiogroup', 'aria-label': t('noticePopup') }, ...['always', 'away', 'off'].map(value =>
        h('button', { key: value, type: 'button', role: 'radio', className: 'dpt-seg-btn', 'aria-checked': popup === value, disabled: !writable,
          onClick: () => { void set(value); } }, t('noticePopup_' + value)))),
      h('p', { className: 'dpt-side-note' }, t('noticePopupHint')),
      failed ? h('p', { className: 'dpt-side-note', role: 'alert' }, t('failed')) : null);
  }

  // The feature tree (features.js). A feature whose parent is off is greyed and has no effect, but keeps
  // the user's own choice, which returns when the parent is turned back on.
  const FEATURE_LABELS = {
    conversationCards: ['cardsSwitch', 'cardsSwitchHint'], questionCards: ['questionSwitch', 'questionSwitchHint'],
    smartTasks: ['smartTasks', 'smartTasksHint'], taskSystem: ['taskSwitch', 'taskSwitchHint'], deepSleep: ['sleepSwitch', 'sleepSwitchHint'],
    projectProposals: ['proposalSwitch', 'proposalSwitchHint'], mobileCards: ['mobileSwitch', 'mobileSwitchHint'],
    noticeAnswers: ['noticeAnswerSwitch', 'noticeAnswerSwitchHint'], projectCards: ['projectSwitch', 'projectSwitchHint'],
    creativeMode: ['creativeModeSwitch', 'creativeModeSwitchHint'], virtualDsh: ['virtualSwitch', 'virtualSwitchHint'],
    deepGroup: ['deepGroupSwitch', 'deepGroupSwitchHint'],
    sounds: ['soundsSwitch', 'soundsSwitchHint'], notifySound: ['noticeSound', 'noticeSoundHint'], notifyDone: ['noticeDone', 'noticeDoneHint'],
  };
  function FeatureRow({ form, t, name, depth = 0 }) {
    const features = useFeatures(form);
    const [labelKey, hintKey] = FEATURE_LABELS[name];
    const blocked = features.blockedBy(name);
    return h('div', { className: 'dpt-feature', 'data-depth': depth || undefined, 'data-blocked': blocked ? '' : undefined },
      h(ToggleRow, { form, t, setting: name, labelKey, hintKey, on: features.own(name), locked: blocked !== undefined }),
      blocked ? h('p', { className: 'dpt-side-note dpt-feature-blocked' }, tf(t, 'featureBlocked', { parent: t(FEATURE_LABELS[blocked][0]) })) : null);
  }
  const rows = (form, t, list) => list.map(([name, depth]) => h(FeatureRow, { key: name, form, t, name, depth }));

  function CardsSettingsSection({ form, t }) {
    return h(React.Fragment, null, ...rows(form, t, [['conversationCards', 0], ['questionCards', 1], ['taskSystem', 2], ['smartTasks', 3], ['deepSleep', 3],
      ['projectProposals', 1], ['mobileCards', 1], ['noticeAnswers', 1], ['projectCards', 0]]));
  }

  const PLACEMENT_LABELS = { auto: 'placementAuto', dock: 'placementDock', toolbar: 'placementToolbar', hidden: 'placementHidden' };

  function CapsulePlacementSection({ t }) {
    usePanel();
    const compact = useCompactComposer();
    const label = t('capsulePlacement');
    const note = PANEL.placement === 'auto'
      ? `${tf(t, 'placementAutoNow', { place: t(PLACEMENT_LABELS[resolvePlacement(compact)]) })}${t('placementHint')}`
      : t('placementHint');
    return h('section', { className: 'dpt-side-section', 'aria-label': label },
      h('div', { className: 'dpt-side-label' }, h('span', null, label)),
      h('div', { className: 'dpt-seg', role: 'radiogroup', 'aria-label': label },
        ...PLACEMENTS.map(option => h('button', { key: option, type: 'button', role: 'radio', className: 'dpt-seg-btn',
          'aria-checked': option === PANEL.placement, onClick: () => PANEL.setPlacement(option) }, t(PLACEMENT_LABELS[option])))),
      h('p', { className: 'dpt-side-note' }, note));
  }

  const LOCATION_LABELS = { beside: 'locationBeside', sidebar: 'locationSidebar' };

  function PanelLocationSection({ t }) {
    usePanel();
    const label = t('panelLocation');
    return h('section', { className: 'dpt-side-section', 'aria-label': label },
      h('div', { className: 'dpt-side-label' }, h('span', null, label)),
      h('div', { className: 'dpt-seg', role: 'radiogroup', 'aria-label': label },
        ...LOCATIONS.map(option => h('button', { key: option, type: 'button', role: 'radio', className: 'dpt-seg-btn',
          'aria-checked': option === PANEL.location, onClick: () => PANEL.setLocation(option) }, t(LOCATION_LABELS[option])))),
      h('p', { className: 'dpt-side-note' }, `${t('locationHint')}${BETTER.service ? t('locationBetter') : ''}`));
  }

  function DiagnosticsSection({ t }) {
    const [text, setText] = React.useState('');
    const [copied, setCopied] = React.useState(false);
    async function copy() {
      const value = diagnostics();
      setText(value);
      try { await navigator.clipboard?.writeText(value); setCopied(true); } catch { setCopied(false); }
    }
    return h('section', { 'aria-label': t('diagTitle') },
      h('h3', null, t('diagTitle')),
      h('div', { className: 'dpt-settings-row' }, h('p', { className: 'dpt-side-note' }, t('diagHint')),
        h('button', { type: 'button', className: 'dpt-btn', onClick: () => { void copy(); } }, copied ? t('diagCopied') : t('diagCopy'))),
      text ? h('pre', { className: 'dpt-diag' }, text) : null);
  }

  // The Deep PTC settings page: the environment form, the effects switch and diagnostics.
  // Skill manager: every skill the plugin and DSH can load, with one "model visible" switch each.
  // The list comes from the plugin's own route, so it also works before any conversation exists.
  const SKILLS_API = '/deep-ptc/skills';

  function skillSourceLabel(source, t) {
    const value = String(source ?? '');
    if (value === 'plugin') return t('skillSourcePlugin');
    if (value === 'bundled') return t('skillSourceBundled');
    if (value.startsWith('project')) return t('skillSourceProject');
    if (value.startsWith('user')) return t('skillSourceUser');
    return t('skillSourceOther');
  }

  function SkillsSettingsSection({ form, t }) {
    const features = useFeatures(form);
    const [rows, setRows] = React.useState(null);
    const [origin, setOrigin] = React.useState('builtin');
    const [failed, setFailed] = React.useState(false);
    const [busy, setBusy] = React.useState('');
    const [query, setQuery] = React.useState('');
    React.useEffect(() => {
      let live = true;
      if (typeof fetch !== 'function') { setFailed(true); setRows([]); return undefined; }
      fetch(SKILLS_API + '/list').then(response => {
        if (!response.ok) throw new Error('list failed');
        return response.json();
      }).then(value => {
        if (!live) return;
        setRows(Array.isArray(value?.skills) ? value.skills : []);
        setOrigin(typeof value?.origin === 'string' ? value.origin : 'builtin');
      }).catch(() => { if (live) { setFailed(true); setRows([]); } });
      return () => { live = false; };
    }, []);
    async function toggle(row) {
      if (row.locked) return;
      setBusy(row.name);
      setFailed(false);
      try {
        const response = await fetch(SKILLS_API + '/set', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: row.name, hidden: row.hidden !== true }) });
        if (!response.ok) throw new Error('save failed');
        setRows(current => (current ?? []).map(candidate => candidate.name === row.name
          ? { ...candidate, hidden: !row.hidden } : candidate));
      } catch { setFailed(true); }
      finally { setBusy(''); }
    }
    if (rows === null) return h('p', { className: 'dpt-side-note' }, failed ? t('skillsFailed') : t('skillsLoading'));
    const needle = query.trim().toLowerCase();
    const shown = rows.map(row => row.feature ? { ...row, locked: true, hidden: !features.effective(row.feature) } : row)
      .filter(row => needle === '' || row.name.toLowerCase().includes(needle)
      || String(row.description ?? '').toLowerCase().includes(needle)
      || skillSummary(row, t).toLowerCase().includes(needle));
    return h(React.Fragment, null,
      h('p', { className: 'dpt-side-note' }, t('skillsHint'), origin === 'builtin' ? ' ' + t('skillsOriginBuiltin') : ''),
      rows.length > 6 ? h('input', { className: 'dpt-skill-filter', type: 'search', value: query, placeholder: t('skillsFilter'),
        onChange: event => setQuery(event.target.value) }) : null,
      shown.length === 0 ? h('p', { className: 'dpt-side-note' }, rows.length === 0 ? t('skillsEmpty') : t('skillsNoMatch')) : null,
      shown.length === 0 ? null : h('ul', { className: 'dpt-skill-list' }, ...shown.map(row => h('li', { key: row.name, className: 'dpt-skill-row' },
        h('div', { className: 'dpt-skill-main' },
          h('div', { className: 'dpt-skill-name' }, h('code', null, row.name),
            h('span', { className: 'dpt-skill-source' }, skillSourceLabel(row.source, t)),
            row.locked ? h('span', { className: 'dpt-skill-required' },
              tf(t, row.hidden ? 'featureSkillOff' : 'featureSkillRequired', { feature: t(FEATURE_LABELS[row.feature][0]) })) : null,
            row.modelInvocable === false ? h('span', { className: 'dpt-skill-source' }, t('skillsUserOnly')) : null),
          row.description ? h('p', { className: 'dpt-skill-desc' }, skillSummary(row, t)) : null),
        h(SkillSwitch, { on: row.hidden !== true, label: row.name, disabled: row.locked || busy === row.name, onChange: () => { void toggle(row); } })))),
      failed ? h('p', { className: 'dpt-side-note', role: 'alert' }, t('skillsFailed')) : null,
      h('p', { className: 'dpt-side-note' }, t('skillsHiddenNote')));
  }

  // The settings page in three modules. Only the active panel is visible; the others stay mounted so
  // an unsaved environment draft and the skill filter survive a switch.
  const SETTINGS_TABS = ['basic', 'skills', 'cards', 'group'];

  const SETTINGS_TAB_LABEL = { basic: 'settingsTabBasic', skills: 'settingsTabSkills', cards: 'settingsTabCards', group: 'settingsTabGroup' };

  function SettingsTabs({ tab, onChange, t }) {
    const refs = React.useRef([]);
    const move = (event, index) => {
      const last = SETTINGS_TABS.length - 1;
      const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
        : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
      if (next < 0) return;
      event.preventDefault();
      onChange(SETTINGS_TABS[next]);
      refs.current[next]?.focus?.();
    };
    return h('div', { className: 'dpt-seg dpt-settings-tabs', role: 'tablist', 'aria-label': t('settingsTabs') },
      ...SETTINGS_TABS.map((id, index) => h('button', {
        key: id, ref: node => { refs.current[index] = node; }, type: 'button', role: 'tab', className: 'dpt-seg-btn',
        id: 'deep-ptc-settings-tab-' + id, 'aria-selected': tab === id,
        'aria-controls': 'deep-ptc-settings-panel-' + id, tabIndex: tab === id ? 0 : -1,
        onClick: () => onChange(id), onKeyDown: event => move(event, index),
      }, t(SETTINGS_TAB_LABEL[id]))));
  }

  function SettingsPanel({ id, tab, children }) {
    return h('div', { className: 'dpt-settings-panel', role: 'tabpanel',
      id: 'deep-ptc-settings-panel-' + id, 'aria-labelledby': 'deep-ptc-settings-tab-' + id,
      hidden: tab !== id }, children);
  }

  // Deep Group custom CLI paths: the persisted, highest-priority override for arbitrary install locations.
  // Owns its own draft and save so a rejected write never hides the rest of the settings page.
  const cliNames = groupCliNames();
  const cliPaths = (stored = {}) => Object.fromEntries(Object.keys(cliNames).map(id => [id, stored[id] ?? '']));
  function GroupCliPathsSection({ form, t }) {
    const subscribe = React.useCallback(listener => form.subscribe(listener), [form]);
    const read = React.useCallback(() => form.getSnapshot(), [form]);
    const state = React.useSyncExternalStore(subscribe, read, read);
    const [draft, setDraft] = React.useState(cliPaths);
    const [saving, setSaving] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [failed, setFailed] = React.useState(false);
    const dirty = React.useRef(false);
    const revision = React.useRef();
    React.useEffect(() => {
      if (!state.value || dirty.current) return;
      setDraft(cliPaths(state.value.groupCliPaths ?? {}));
      revision.current = state.revision;
    }, [state.value, state.revision]);
    if (state.status !== 'ready') return null;
    const disabled = !state.writable || saving;
    const control = { width: '100%', padding: '8px 10px', borderRadius: '6px', color: 'inherit',
      background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' };
    async function save(event) {
      event.preventDefault();
      setSaving(true); setMessage(''); setFailed(false);
      try {
        const value = Object.fromEntries(Object.entries(draft).map(([id, path]) => [id, path.trim()]));
        const ok = await form.mutate([{ op: 'set', path: ['groupCliPaths'], value }], revision.current);
        if (!ok) throw new Error('Configuration was rejected');
        dirty.current = false;
        revision.current = form.getSnapshot().revision;
        setMessage('saved');
      } catch {
        revision.current = form.getSnapshot().revision;
        setFailed(true); setMessage('failed');
      } finally { setSaving(false); }
    }
    const field = (id, label) => h(React.Fragment, { key: id },
      h('label', { htmlFor: 'dpt-group-path-' + id }, label),
      h('input', { id: 'dpt-group-path-' + id, value: draft[id], disabled, style: control, placeholder: t('groupCliPathPlaceholder'),
        onChange: event => { dirty.current = true; setMessage(''); setDraft(current => ({ ...current, [id]: event.target.value })); } }));
    return h('section', { 'aria-label': t('groupCliPathsTitle') },
      h('h3', null, t('groupCliPathsTitle')),
      h('p', { className: 'dpt-side-note' }, t('groupCliPathsHint')),
      h('form', { onSubmit: save, style: { display: 'grid', gap: '8px', maxWidth: '600px' } },
        ...Object.entries(cliNames).map(([id, label]) => field(id, label)),
        !state.writable ? h('p', { role: 'status' }, t('readOnly')) : null,
        message ? h('p', { role: failed ? 'alert' : 'status' }, t(message === 'saved' ? 'groupCliPathsSaved' : 'groupCliPathsFailed')) : null,
        h('button', { type: 'submit', disabled, style: { justifySelf: 'start', padding: '7px 16px' } }, t(saving ? 'saving' : 'groupCliPathsSave'))));
  }

  function Ratings({ form, t }) {
    const subscribe = React.useCallback(fn => form.subscribe(fn), [form]);
    const read = React.useCallback(() => form.getSnapshot(), [form]);
    const state = React.useSyncExternalStore(subscribe, read, read);
    const [draft, edit] = React.useState(null);
    const [extra, setExtra] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [message, report] = React.useState('');
    if (state.status !== 'ready') return null;
    const value = draft?.rows ?? state.value.groupRatings ?? [];
    const members = { dsh: 'DSH', ...cliNames };
    const external = value.map(r => r.member).filter(id => /^x-[a-z0-9][a-z0-9-]{1,30}$/.test(id));
    const locked = busy || !state.writable;
    const change = rows => { report(''); edit({ rows, revision: draft?.revision ?? state.revision }); };
    const update = (member, patch) => change([...value.filter(r => r.member !== member),
      { member, score: 0, cost: 'unknown', skills: [], note: '', ...value.find(r => r.member === member), ...patch }]);
    const rating = (label, n, set, optional) => h('select', { 'aria-label': label, value: n || 0, disabled: locked,
      onChange: e => set(Number(e.target.value)) }, optional ? h('option', { value: 0 }, t('teamUnrated')) : null,
      ...[1,2,3,4,5].map(i => h('option', { key: i, value: i }, i + ' / 5')));
    async function save() {
      if (!draft || busy) return;
      setBusy(true);
      try {
        for (const row of value) {
          const names = row.skills.map(s => s.name.trim());
          if (names.some(n => !n) || new Set(names).size !== names.length) { report('teamInvalidSkill'); return; }
        }
        const ok = await form.mutate([{ op: 'set', path: ['groupRatings'], value }], draft.revision);
        if (!ok) throw new Error();
        edit(null); report('teamSaved');
      } catch { report('teamSaveFailed'); } finally { setBusy(false); }
    }
    return h('section', { className: 'dpt-ratings' },
      h('h3', null, t('teamRatings')), h('p', { className: 'dpt-side-note' }, t('teamRatingsHint')),
      ...[...Object.keys(members), ...external].map(member => {
        const row = value.find(r => r.member === member) ?? { skills: [] };
        const skills = row.skills ?? [];
        const name = members[member] ?? member;
        const setSkill = (index, next) => update(member, { skills: skills.map((s, i) => i === index ? { ...s, ...next } : s) });
        return h('fieldset', { key: member, disabled: locked },
          h('legend', null, name),
          h('div', null, rating(name + ' ' + t('teamScore'), row.score, score => update(member, { score }), true),
            h('select', { value: row.cost ?? 'unknown', 'aria-label': name + ' ' + t('teamCost'),
              onChange: e => update(member, { cost: e.target.value }) },
              ...['unknown','low','medium','high'].map(k => h('option', { key: k, value: k }, t('teamCost_' + k)))),
            h('input', { value: row.note ?? '', maxLength: 240, placeholder: t('teamNote'), 'aria-label': name + ' ' + t('teamNote'),
              onChange: e => update(member, { note: e.target.value }) })),
          ...skills.map((s, i) => h('div', { key: i },
            h('input', { value: s.name, maxLength: 32, 'aria-label': t('teamDomain'), placeholder: t('teamDomain'),
              onChange: e => setSkill(i, { name: e.target.value }) }),
            rating(name + ' ' + s.name, s.score, score => setSkill(i, { score }), false),
            h('button', { type: 'button', 'aria-label': t('teamRemove'), onClick: () => update(member, { skills: skills.filter((_, j) => i !== j) }) }, '×'))),
          h('button', { type: 'button', disabled: skills.length >= 10, onClick: () => update(member, { skills: [...skills, { name: '', score: 3 }] }) }, t('teamAddSkill')),
          external.includes(member) ? h('button', { type: 'button', onClick: () => change(value.filter(r => r.member !== member)) }, t('teamRemove')) : null);
      }),
      h('div', null, h('input', { value: extra, placeholder: t('teamExternalId'), 'aria-label': t('teamExternalId'), disabled: locked, onChange: e => setExtra(e.target.value) }),
        h('button', { type: 'button', disabled: locked || value.length >= 80 || !/^x-[a-z0-9][a-z0-9-]{1,30}$/.test(extra) || external.includes(extra),
          onClick: () => { update(extra, {}); setExtra(''); } }, t('teamAddExternal'))),
      h('div', null, h('button', { type: 'button', disabled: locked || !draft, onClick: save }, t('teamSaveRatings')),
        draft ? h('button', { type: 'button', disabled: busy, onClick: () => { edit(null); report(''); } }, t('teamReload')) : null,
        message ? h('span', { role: 'status' }, t(message)) : null));
  }

  function BasicSettings({ form, t }) {
    return h(React.Fragment, null,
      h('section', { 'aria-label': t('environment') },
        form ? h(Card, { form, t }) : h('p', { className: 'dpt-side-note' }, t('readOnly'))),
      h('section', { 'aria-label': t('modesSection') }, h('h3', null, t('modesSection')),
        ...rows(form, t, [['creativeMode', 0], ['virtualDsh', 1], ['deepGroup', 0]])),
      h('section', { 'aria-label': t('soundSection') }, h('h3', null, t('soundSection')),
        ...rows(form, t, [['sounds', 0], ['notifySound', 1], ['notifyDone', 1]]),
        h(NotifyPopupRow, { form, t }),
        h(SoundSettings, { form, t })),
      h('section', { 'aria-label': t('appearance') }, h('h3', null, t('appearance')),
        h(VisualEffectsSection, { t }), h(PanelLocationSection, { t }), h(CapsulePlacementSection, { t })),
      h(DiagnosticsSection, { t }));
  }

  function SettingsPage({ form, t }) {
    const [tab, setTab] = React.useState('basic');
    return h('div', { className: 'dpt-settings' },
      h(SettingsTabs, { tab, onChange: setTab, t }),
      h(SettingsPanel, { id: 'basic', tab }, h(BasicSettings, { form, t })),
      h(SettingsPanel, { id: 'skills', tab },
        h(ToggleRow, { form, t, setting: 'autoKeepSkills', defaultOn: false, labelKey: 'autoKeepSkills', hintKey: 'autoKeepSkillsHint' }),
        h(SkillsSettingsSection, { form, t })),
      h(SettingsPanel, { id: 'cards', tab }, h(CardsSettingsSection, { form, t })),
      h(SettingsPanel, { id: 'group', tab }, form ? h(React.Fragment, null,
        h(ToggleRow, { form, t, setting: 'nativeText', defaultOn: false, labelKey: 'nativeText', hintKey: 'nativeTextHint' }),
        h(Ratings, { form, t }),
        h(GroupCliPathsSection, { form, t })) : h('p', null, t('readOnly'))));
  }

  const SettingsIcon = ({ size = 16 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M2.5 4.5h6M2.5 8h11M2.5 11.5h8', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
    h('circle', { cx: 11.5, cy: 4.5, r: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }));

  return { Card, SettingsPage, SettingsIcon };
}
