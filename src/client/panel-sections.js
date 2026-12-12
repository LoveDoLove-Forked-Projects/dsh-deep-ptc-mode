// The sections of the Deep PTC side panel: tool state, execution environment, background jobs, output
// files, SSH, deep creative mode with the virtual DSH, project cards with their scope tree, and deep
// sleep. side-panel.js arranges them.
export function createPanelSections({ React, h, tf, commandCode, stripCode, commandText, HOST, PLUGIN, SkillSwitch, commandError, useFormValue, allowedEnvironments, effectiveEnvironment, envLabel, shellLabel, useSettingsForm, projectionValue, openConversationTab }) {
  function ToolStateControls({ sessionId, useProjection, reset, t }) {
    const [busy, setBusy] = React.useState(false);
    const [message, setMessage] = React.useState(null);
    const generation = React.useRef(0);
    React.useEffect(() => { generation.current++; setBusy(false); setMessage(null); return () => { generation.current++; }; }, [sessionId]);
    let preset, state;
    try {
      if (typeof useProjection !== 'function') return null;
      preset = useProjection('agentPreset');
      state = useProjection('deepPtcTools');
    } catch { return null; }
    if (preset !== 'deep-ptc') return null;
    // The failure list needs the tool-state projection; the reset command does not.
    const failed = state && typeof state === 'object' ? state.report?.tools ?? [] : [];
    async function reload() {
      const current = generation.current;
      setBusy(true); setMessage(null);
      try {
        const outcome = await reset();
        if (current !== generation.current) return;
        if (outcome?.ok === false) throw new Error(outcome.error?.message);
        const reply = outcome?.ok === true ? outcome.value : outcome;
        if (reply === undefined) {
          setMessage({ key: 'toolResetFailed', reason: 'toolResetUnavailable' });
          return;
        }
        const result = reply?.result ?? reply;
        if (result?.kind !== 'success') throw new Error(result?.text);
        setMessage({ key: 'toolResetDone' });
      } catch (error) {
        if (current === generation.current) {
          const detail = String(error?.message ?? error ?? '').slice(0, 220);
          setMessage({ key: 'toolResetFailed', detail });
        }
      }
      finally { if (current === generation.current) setBusy(false); }
    }
    return h('section', { className: 'dpt-side-section dpt-side-tools', 'aria-label': t('toolsSection'), 'data-compact': failed.length || message ? undefined : '' },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('toolsSection')),
        h('span', { className: 'dpt-side-tail' },
          h('span', { className: 'dpt-side-hint', 'data-tone': failed.length ? 'warn' : 'ok' }, failed.length ? `${t('toolFailures')} ${failed.length}` : t('toolsOk')),
          h('button', { type: 'button', className: 'dpt-link', onClick: reload, disabled: busy, title: t('toolResetHint'), 'aria-label': t('toolReset'), 'aria-busy': busy },
            busy ? t('toolResetBusy') : t('toolResetShort')))),
      failed.length ? h('div', { className: 'dpt-tool-failures', role: 'status' },
        h('p', null, t('toolFailureHint')),
        h('ul', null, ...failed.map(row => h('li', { key: row.name }, h('code', null, row.name), ` — ${row.provider}`)))) : null,
      message ? h('p', { className: 'dpt-side-note', role: 'status', 'data-tone': message.key === 'toolResetDone' ? 'ok' : 'error' },
        [t(message.key), message.reason ? t(message.reason) : commandText(message.detail, t)].filter(Boolean).join(' ')) : null);
  }

  function EnvironmentSection({ form, t }) {
    const state = useSettingsForm(form);
    const [saving, setSaving] = React.useState(false);
    const [message, setMessage] = React.useState(null);
    const [distribution, setDistribution] = React.useState(undefined);
    const [bashPath, setBashPath] = React.useState(undefined);
    if (!form || state.status === 'unavailable') return null;
    if (state.status !== 'ready' || !state.value) return h('section', { className: 'dpt-side-section' }, h('p', { className: 'dpt-side-note' }, t('loading')));
    const value = state.value;
    const platform = value.hostPlatform;
    const environment = value.environment ?? 'auto';
    const editingBash = platform === 'win32' && (environment === 'bash' || bashPath !== undefined);
    const bashDraft = bashPath ?? value.shellExecutable ?? '';
    const effective = effectiveEnvironment(environment, platform);
    const choices = (Array.isArray(value.shellChoices) ? value.shellChoices : []).filter(item => item && typeof item.id === 'string');
    const disabled = !state.writable || saving;
    const savedDistribution = value.wslDistribution ?? '';
    const draft = distribution ?? savedDistribution;
    async function save(ops, label) {
      setSaving(true); setMessage(null);
      try {
        const ok = await form.mutate(ops, form.getSnapshot().revision);
        if (!ok) throw new Error('rejected');
        setMessage({ tone: 'ok', label });
        return true;
      } catch {
        setMessage({ tone: 'error' });
        return false;
      } finally { setSaving(false); }
    }
    function choose(next) {
      if (platform === 'win32' && next === 'bash') {
        if (environment !== 'bash') setBashPath('');
        setMessage(null);
        return;
      }
      setBashPath(undefined);
      if (next === environment) return;
      const family = effectiveEnvironment(next, platform);
      const current = choices.find(item => item.id === value.shellExecutable);
      const ops = [{ op: 'set', path: ['environment'], value: next }];
      // A shell picked for another family would not apply; fall back to the official lookup.
      if (value.shellExecutable && current?.family !== family) ops.push({ op: 'set', path: ['shellExecutable'], value: '' });
      void save(ops, next === 'auto' ? { key: 'envAuto' } : envLabel(next, t));
    }
    async function saveDistribution(event) {
      event?.preventDefault?.();
      const next = draft.trim();
      if (next === savedDistribution) { setDistribution(undefined); return; }
      if (await save([{ op: 'set', path: ['wslDistribution'], value: next }], next ? `WSL (${next})` : 'WSL')) setDistribution(undefined);
    }
    async function saveBash(event) {
      event.preventDefault();
      const next = bashDraft.trim();
      if (!next || (environment === 'bash' && next === value.shellExecutable)) return;
      if (await save([{ op: 'set', path: ['environment'], value: 'bash' },
        { op: 'set', path: ['shellExecutable'], value: next }], 'Bash')) setBashPath(undefined);
    }
    const familyChoices = choices.filter(item => item.family === effective);
    let note;
    if (message?.tone === 'error') note = t('envFailed');
    else if (message) {
      const label = message.label;
      const env = typeof label === 'string' ? label : label.key ? t(label.key) : shellLabel(label.shell, t);
      note = tf(t, 'envSaved', { env });
    } else if (!state.writable) note = t('readOnly');
    else if (environment === 'auto') note = tf(t, 'envAutoNow', { env: envLabel(effective, t) });
    return h('section', { className: 'dpt-side-section', 'aria-label': t('environment') },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('environment')), h('span', { className: 'dpt-side-hint', title: t('envThisSession') }, t('envForNew'))),
      h('div', { className: 'dpt-seg', role: 'radiogroup', 'aria-label': t('environment') },
        ...allowedEnvironments(platform).map(option => h('button', { key: option, type: 'button', role: 'radio', className: 'dpt-seg-btn',
          'aria-checked': option === (editingBash ? 'bash' : environment), disabled,
          title: t(platform === 'win32' && option === 'bash' ? 'windowsBash' : option),
          onClick: () => choose(option) }, envLabel(option, t)))),
      editingBash ? h(React.Fragment, null,
        h('form', { className: 'dpt-field', onSubmit: saveBash },
          h('input', { className: 'dpt-input', value: bashDraft, disabled, placeholder: t('bashPath'), 'aria-label': t('bashPath'),
            onChange: event => { setBashPath(event.target.value); setMessage(null); } }),
          (environment !== 'bash' || bashDraft.trim() !== value.shellExecutable)
            ? h('button', { type: 'submit', className: 'dpt-btn', disabled: disabled || !bashDraft.trim() }, t('save')) : null),
        h('p', { className: 'dpt-side-note' }, t('bashPathHint'))) : null,
      !editingBash && effective === 'wsl' ? h('form', { className: 'dpt-field', onSubmit: saveDistribution },
        h('input', { className: 'dpt-input', value: draft, disabled, placeholder: t('envDefaultDistribution'), 'aria-label': t('distribution'),
          title: t('distributionHint'), onChange: event => { setDistribution(event.target.value); setMessage(null); } }),
        draft.trim() !== savedDistribution ? h('button', { type: 'submit', className: 'dpt-btn', disabled }, t('save')) : null) : null,
      !editingBash && effective !== 'wsl' && familyChoices.length > 0 ? h('div', { className: 'dpt-field' },
        h('select', { className: 'dpt-select', value: value.shellExecutable ?? '', disabled, 'aria-label': t('shell'), title: t('shellHint'),
          onChange: event => { const item = familyChoices.find(choice => choice.id === event.target.value);
            void save([{ op: 'set', path: ['shellExecutable'], value: event.target.value }], item ? { shell: item.label } : { key: 'shellAuto' }); } },
        h('option', { value: '' }, t('shellAuto')), ...familyChoices.map(item => h('option', { key: item.id, value: item.id }, shellLabel(item.label, t))))) : null,
      note ? h('p', { className: 'dpt-side-note', role: 'status', 'data-tone': message?.tone }, note) : null);
  }

  // Most jobs are commands that settle in well under a second (half of them in a real session took
  // under 0.5 s). Listing each one made the panel jump on every command, so the list holds only jobs
  // that run long enough to matter, keeps a finished row briefly in place, and leaves the counts to
  // the section header, which never changes height.
  const JOB_SHOW_AFTER = 1500;

  const JOB_LINGER = 4000;

  const JOB_ROWS = 4;

  const JOB_MEMORY = 40;

  const LIVE_JOB = new Set(['running', 'stopping']);

  const JOB_STATUS = new Map([
    ['running', 'jobRunning'], ['stopping', 'jobStopping'], ['completed', 'jobCompleted'],
    ['killed', 'jobKilled'], ['failed', 'jobFailed'], ['ended', 'jobEnded'],
  ]);

  /**
   * What one panel view knows about this session's jobs. The desktop roster drops a job the moment it
   * settles, and its timestamps come from another clock, so the view keeps its own record:
   *   jobs   the last row of every job seen (a live job that leaves the roster becomes `ended`);
   *   ended  when this view saw a live job stop running, on the view's clock;
   *   shown  the jobs that already had a row, which keep it until they leave.
   */

  function jobMemory() {
    return { jobs: new Map(), ended: new Map(), shown: new Set() };
  }

  function rememberJobs(memory, roster, now) {
    const incoming = new Set();
    for (const job of roster ?? []) {
      incoming.add(job.id);
      const before = memory.jobs.get(job.id);
      if (!LIVE_JOB.has(job.status) && before !== undefined && LIVE_JOB.has(before.status)) memory.ended.set(job.id, now);
      memory.jobs.set(job.id, job);
    }
    for (const [id, job] of memory.jobs) {
      if (incoming.has(id) || !LIVE_JOB.has(job.status)) continue;
      memory.jobs.set(id, { ...job, status: 'ended' });
      memory.ended.set(id, now);
    }
    const settled = [...memory.jobs.values()].filter(job => !LIVE_JOB.has(job.status));
    for (const job of settled.slice(0, Math.max(0, settled.length - JOB_MEMORY))) {
      memory.ended.delete(job.id); memory.jobs.delete(job.id); memory.shown.delete(job.id);
    }
    return [...memory.jobs.values()];
  }

  /** The jobs to list, in start order so rows keep their place, and the counts for the header. */

  function jobRows(memory, now) {
    const known = [...memory.jobs.values()].filter(job => JOB_STATUS.has(job.status));
    const live = known.filter(job => LIVE_JOB.has(job.status));
    const settled = known.filter(job => !LIVE_JOB.has(job.status));
    const endedAt = job => memory.ended.get(job.id) ?? job.finishedAt ?? 0;
    const lingering = job => memory.ended.has(job.id) && now - memory.ended.get(job.id) < JOB_LINGER;
    const long = job => job.status === 'stopping' || now - job.startedAt >= JOB_SHOW_AFTER;
    const shown = [...live.filter(job => memory.shown.has(job.id) || long(job)),
      ...settled.filter(job => memory.shown.has(job.id) && lingering(job))].sort((left, right) => left.startedAt - right.startedAt);
    const recent = [...settled].sort((left, right) => endedAt(right) - endedAt(left));
    // The clock runs while a job is live or a finished row is still in place.
    const ticking = live.length > 0 || settled.some(job => memory.shown.has(job.id) && lingering(job));
    return { live, settled, failed: settled.filter(job => job.status === 'failed').length, shown, recent, ticking };
  }

  function useClock(active, interval = 500) {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
      if (!active) return undefined;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), interval);
      return () => clearInterval(timer);
    }, [active, interval]);
    return now;
  }

  function BackgroundJobs({ jobs: roster, t }) {
    const [open, setOpen] = React.useState(false);
    const memory = React.useRef(null);
    memory.current ??= jobMemory();
    rememberJobs(memory.current, roster, Date.now());
    // A first look at the current time decides whether the clock needs to run at all.
    const now = useClock(jobRows(memory.current, Date.now()).ticking);
    const { live, settled, failed, shown, recent } = jobRows(memory.current, now);
    for (const job of shown) memory.current.shown.add(job.id);
    const row = job => {
      const label = String(job.label || job.kind || job.id).split('\n')[0];
      return h('li', { key: job.id, className: 'dpt-job', 'data-state': job.status },
        h('span', { className: 'dpt-agent-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'dpt-agent-name', title: job.label || label }, label),
        h('span', { className: 'dpt-agent-duration' }, t(JOB_STATUS.get(job.status))));
    };
    const title = t('jobsTitle');
    const counts = [live.length ? tf(t, 'jobsRunningCount', { count: live.length }) : '', settled.length ? tf(t, 'jobsDoneCount', { count: settled.length }) : '']
      .filter(Boolean).join(' · ');
    const visible = shown.slice(0, JOB_ROWS);
    return h('section', { className: 'dpt-side-section dpt-side-jobs', 'aria-label': title, 'data-compact': visible.length || open ? undefined : '' },
      h('div', { className: 'dpt-side-label' }, h('span', null, title),
        h('span', { className: 'dpt-side-tail' },
          failed ? h('span', { className: 'dpt-side-hint', 'data-tone': 'warn' }, tf(t, 'jobsFailedCount', { count: failed })) : null,
          settled.length ? h('button', { type: 'button', className: 'dpt-link dpt-side-count', 'aria-expanded': open, title: t(open ? 'jobsHideRecent' : 'jobsShowRecent'),
            onClick: () => setOpen(!open) }, counts)
            : h('span', { className: 'dpt-side-hint', title: counts ? undefined : t('jobsEmpty') }, counts || t('sideNone')))),
      visible.length ? h('ul', { className: 'dpt-jobs-list' }, ...visible.map(row),
        shown.length > visible.length ? h('li', { className: 'dpt-jobs-more' }, tf(t, 'jobsMore', { count: shown.length - visible.length })) : null) : null,
      open && recent.length ? h('ul', { className: 'dpt-jobs-list dpt-jobs-recent', 'aria-label': t('jobsShowRecent') }, ...recent.slice(0, 6).map(row)) : null);
  }

  // Desktop RCs expose the jobs roster through a dedicated service. Other hosts include it in sessions.
  function LiveBackgroundJobs({ sessionId, useJobs, watchJobs, t }) {
    const jobs = useJobs(state => state.rows[sessionId]);
    React.useEffect(() => watchJobs(sessionId), [sessionId, watchJobs]);
    return h(BackgroundJobs, { jobs, t });
  }

  // Output files: newest first, at most three positions, and overflow takes one of them.
  const OUTPUT_PREVIEW_LIMIT = 3;

  const fileName = path => String(path).split(/[\\/]/u).filter(Boolean).at(-1) ?? String(path);

  function openOutputFile(sessionId, path) {
    // Use the same session-scoped resource address as the host's deliverable cards.
    const segment = value => encodeURIComponent(value).replace(/%3A/giu, ':');
    const normalized = path.replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '');
    const address = `dsh-resource://file/session/${segment(sessionId)}/${normalized.split('/').map(segment).join('/')}`;
    const sidebar = HOST.ctx?.get?.('sidebarRight');
    if (typeof sidebar?.openResourceIn === 'function') return sidebar.openResourceIn(sessionId, address);
    if (typeof sidebar?.openResource === 'function') return sidebar.openResource(address);
    throw new Error('File preview is unavailable');
  }

  function OutputsSection({ sessionId, outputs, t }) {
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => setFailed(false), [sessionId]);
    async function open(path) {
      setFailed(false);
      try { await openOutputFile(sessionId, path); } catch { setFailed(true); }
    }
    const rows = Array.isArray(outputs) ? outputs : [];
    const overflow = rows.length > OUTPUT_PREVIEW_LIMIT;
    const visible = rows.slice(0, overflow ? OUTPUT_PREVIEW_LIMIT - 1 : OUTPUT_PREVIEW_LIMIT);
    const hidden = overflow ? rows.slice(visible.length) : [];
    const row = item => h('li', { key: item.path },
      h('button', { type: 'button', className: 'dpt-file dpt-file-open', 'data-kind': item.kind, title: item.path,
        onClick: () => { void open(item.path); } },
      h('span', { className: 'dpt-file-name' }, fileName(item.path)),
      h('span', { className: 'dpt-file-meta' }, item.kind === 'presented' ? t('outputPresented') : tf(t, 'outputTurn', { turn: item.turn }))));
    const title = t('outputsTitle');
    return h('section', { className: 'dpt-side-section dpt-side-files', 'aria-label': title, 'data-compact': rows.length || failed ? undefined : '' },
      h('div', { className: 'dpt-side-label' }, h('span', null, title),
        h('span', { className: 'dpt-side-hint', title: rows.length ? undefined : t('outputsEmpty') }, rows.length ? String(rows.length) : t('sideNone'))),
      rows.length ? h('ul', { className: 'dpt-files' }, ...visible.map(row),
        hidden.length ? h('li', { className: 'dpt-files-more' },
          h('details', null, h('summary', null, tf(t, 'outputsMore', { count: hidden.length })),
            h('ul', { className: 'dpt-files' }, ...hidden.map(row)))) : null) : null,
      failed ? h('p', { className: 'dpt-side-note', role: 'status' }, t('outputOpenFailed')) : null);
  }

  // SSH: the configured host aliases and the hosts this conversation reached, most recent first.
  function SshSection({ form, ssh, t }) {
    const settings = useSettingsForm(form);
    const [copyStatus, setCopyStatus] = React.useState();
    const configured = settings.status === 'ready' && Array.isArray(settings.value?.sshHosts) ? settings.value.sshHosts : [];
    const client = settings.status === 'ready' ? settings.value?.sshClient : undefined;
    const used = Array.isArray(ssh) ? ssh : [];
    const names = new Set(used.map(row => row.host));
    const rows = [...used.map(row => ({ host: row.host, used: row, config: configured.find(item => item.alias === row.host) })),
      ...configured.filter(item => !names.has(item.alias)).map(item => ({ host: item.alias, config: item }))];
    const endpoint = config => config ? [config.user ? `${config.user}@` : '', config.hostName || '', config.port && config.port !== '22' ? `:${config.port}` : ''].join('') : '';
    async function copyHost(item, go) {
      const config = item.config;
      let text;
      if (go) {
        text = tf(t, 'sshGoDetails', { host: config?.hostName || item.host, port: config?.port || '22',
          user: config?.user || t('sshUserNeeded'), alias: item.host });
      } else {
        const value = settings.value;
        const powershell = effectiveEnvironment(value?.environment ?? 'auto', value?.hostPlatform) === 'powershell';
        const quoteEscape = powershell ? "''" : "'\\''";
        const host = "'" + item.host.replaceAll("'", quoteEscape) + "'";
        text = `ssh -o BatchMode=yes -o ConnectTimeout=10 -o ConnectionAttempts=1 -- ${host} hostname`;
      }
      try {
        await navigator.clipboard.writeText(text);
        setCopyStatus('sshCopied');
      } catch { setCopyStatus('sshCopyFailed'); }
    }
    const title = t('sshTitle');
    return h('section', { className: 'dpt-side-section dpt-side-ssh', 'aria-label': title, 'data-compact': rows.length || copyStatus ? undefined : '' },
      h('div', { className: 'dpt-side-label' }, h('span', null, title),
        h('span', { className: 'dpt-side-hint', 'data-tone': client === '' ? 'warn' : undefined, title: client === '' ? undefined : rows.length ? t('sshHint') : t('sshEmpty') },
          client === '' ? t('sshNoClient') : rows.length ? t('sshHint') : t('sshNone'))),
      rows.length ? h('ul', { className: 'dpt-files' }, ...rows.slice(0, 8).map(item => h('li', { key: item.host },
        h('div', { className: 'dpt-file dpt-host',
        'data-state': item.used ? (item.used.ok ? 'ok' : 'failed') : 'idle', title: endpoint(item.config) || item.host },
        h('span', { className: 'dpt-agent-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'dpt-file-name' }, item.host),
        h('span', { className: 'dpt-file-meta' }, item.used
          ? tf(t, item.used.ok ? 'sshUsed' : 'sshFailed', { count: item.used.count, turn: item.used.turn })
          : endpoint(item.config) || t('sshConfigured'))),
        h('div', { className: 'dpt-ssh-actions' },
          h('button', { type: 'button', className: 'dpt-link', onClick: () => { void copyHost(item, false); } }, t('sshCopy')),
          h('button', { type: 'button', className: 'dpt-link', onClick: () => { void copyHost(item, true); } }, t('sshGoCopy')))))) : null,
      copyStatus ? h('p', { className: 'dpt-side-note', role: 'status' }, t(copyStatus)) : null);
  }

  // Deep creative mode in one place: the switch, and the virtual DSH with a status card the panel
  // keeps current by itself (lib/virtual-dsh.mjs). Nothing here reaches the chat or the model.
  function CreativeSection({ runCreative, runVirtual, useProjection, t }) {
    const state = projectionValue(useProjection, 'deepPtcCreative');
    const [busy, setBusy] = React.useState(false);
    const [message, setMessage] = React.useState(null);
    // A subagent conversation gets no switch; the layer also refuses the command there.
    if (state?.subagent === true || typeof runCreative !== 'function') return null;
    const on = state?.on === true;
    async function toggle(next) {
      if (busy) return;
      setBusy(true);
      setMessage(null);
      try {
        const outcome = await runCreative({ action: next ? 'on' : 'off' });
        if (outcome?.ok === false) throw new Error(outcome.error?.message);
        const reply = outcome?.ok === true ? outcome.value : outcome;
        const result = reply?.result ?? reply;
        if (result?.kind === 'error') throw new Error(result.text);
      } catch (error) { setMessage(String(error?.message ?? error).slice(0, 180)); }
      finally { setBusy(false); }
    }
    return h('section', { className: 'dpt-side-section dpt-side-creative', 'aria-label': t('creativeSwitch'), 'data-on': on ? '' : undefined },
      h('div', { className: 'dpt-side-label' }, h('span', { title: t('creativeHint') }, t('creativeSwitch')),
        h(SkillSwitch, { on, label: t('creativeSwitch'), disabled: busy, onChange: next => { void toggle(next); } })),
      message ? h('p', { className: 'dpt-side-note', role: 'alert', 'data-tone': 'error' }, message) : null,
      on && typeof runVirtual === 'function' ? h(VirtualDshCard, { runVirtual, useProjection, t }) : null);
  }

  const VIRTUAL_BUSY = ['preparing', 'installing', 'adding package', 'starting', 'restarting', 'stopping'];

  function VirtualDshCard({ runVirtual, useProjection, t }) {
    // The server pushes every change through this projection, whoever started the virtual DSH; the
    // command answer only fills in until the first push arrives.
    const pushed = projectionValue(useProjection, 'deepPtcVirtual')?.status;
    const [answered, setStatus] = React.useState({ state: 'unknown' });
    const status = pushed && pushed.state !== 'unknown' ? pushed : answered;
    const [pending, setPending] = React.useState(false);
    const wantOpen = React.useRef(false);
    const call = React.useCallback(async payload => {
      let result;
      try { result = await runVirtual(payload); } catch (error) { setStatus({ state: 'failed', error: String(error?.message ?? error) }); return; }
      const text = (result?.value?.result ?? result?.value)?.text;
      if (commandCode(text) === 'virtual') { try { setStatus(JSON.parse(stripCode(text))); return; } catch { /* below */ } }
      setStatus({ state: 'failed', error: commandError(result, t) ?? stripCode(text) });
    }, [runVirtual, t]);
    // One status call subscribes this conversation; later changes arrive as pushes.
    React.useEffect(() => { void call({ op: 'status' }); }, [call]);
    const open = React.useCallback(() => {
      if (!status.url) return;
      try { HOST.ctx?.get?.('sidebarRight')?.openTab('browser', { params: { url: status.url } }); }
      catch (error) { console.warn(`[${PLUGIN}] virtual DSH did not open:`, error); }
    }, [status.url]);
    // A start from this card opens the sidebar once the virtual DSH is ready.
    React.useEffect(() => { if (status.state === 'running' && wantOpen.current) { wantOpen.current = false; open(); } }, [status.state, open]);
    const act = async payload => { setPending(true); try { await call(payload); } finally { setPending(false); } };
    const state = status.state ?? 'unknown';
    const running = state === 'running';
    const busy = pending || VIRTUAL_BUSY.includes(state);
    return h('div', { className: 'dpt-virtual', 'data-state': state, 'aria-label': t('virtualTitle') },
      h('div', { className: 'dpt-virtual-head' },
        h('span', { className: 'dpt-virtual-dot', 'data-state': state, 'aria-hidden': 'true' }),
        h('span', { className: 'dpt-virtual-title', title: t('virtualHint') }, t('virtualTitle'))),
      state === 'failed' && status.error ? h('p', { className: 'dpt-virtual-error', role: 'alert' }, String(status.error).slice(0, 300)) : null,
      h('div', { className: 'dpt-side-buttons' },
        running ? h('button', { type: 'button', className: 'dpt-btn', 'data-primary': '', onClick: open }, t('virtualOpen'))
          : h('button', { type: 'button', className: 'dpt-btn', disabled: busy, title: t('virtualHint'), onClick: () => { wantOpen.current = true; void act({ op: 'start' }); } }, t('virtualStart')),
        running || (busy && state !== 'stopping') ? h('button', { type: 'button', className: 'dpt-btn', disabled: pending || state === 'stopping',
          onClick: () => { wantOpen.current = false; void act({ op: 'stop' }); } }, t('virtualStop')) : null));
  }

  // Which related workspaces' project cards this conversation reads (lib/project-access.mjs mirrors
  // the same rule on the server). The own workspace is always read; nested workspaces are read unless
  // excluded, or only when ticked once "parent does not read children" is on; any other workspace is
  // read only when ticked.
  const pathKey = path => {
    const text = String(path ?? '').replace(/[\\/]+$/u, '');
    return /^[A-Za-z]:|\\/u.test(text) ? text.replace(/\//gu, '\\').toLowerCase() : text;
  };

  /** The family from the project view as a tree, plus the reading rule. Undefined when unusable. */

  function accessTree(family, access) {
    if (!family || !Array.isArray(family.nodes)) return undefined;
    const byKey = new Map(family.nodes.map(node => [pathKey(node.path), node]));
    const self = byKey.get(pathKey(family.self));
    if (!self) return undefined;
    const parentOf = node => node?.parent == null ? undefined : byKey.get(pathKey(node.parent));
    const children = new Map();
    for (const node of family.nodes) {
      const parent = node.parent == null ? '' : pathKey(node.parent);
      children.set(parent, [...children.get(parent) ?? [], node]);
    }
    for (const list of children.values()) list.sort((a, b) => String(a.title).localeCompare(String(b.title)));
    const ancestors = [];
    for (let node = parentOf(self); node && ancestors.length < 64; node = parentOf(node)) ancestors.push(node);
    const nested = node => {
      for (let cursor = parentOf(node), depth = 0; cursor && depth < 64; cursor = parentOf(cursor), depth++) if (cursor === self) return true;
      return false;
    };
    const listed = (list, node) => list.some(path => pathKey(path) === pathKey(node.path));
    const without = (list, node) => list.filter(path => pathKey(path) !== pathKey(node.path));
    const byDefault = node => nested(node) && !access.noChildren;
    const reads = node => node === self || (byDefault(node) ? !listed(access.exclude, node) : listed(access.include, node));
    return {
      self, ancestors, reads,
      top: children.get('') ?? [],
      kidsOf: node => children.get(pathKey(node.path)) ?? [],
      onPath: node => node === self || ancestors.includes(node),
      linked: family.nodes.filter(node => node !== self && reads(node)).length,
      /** The access choice after flipping one workspace. */
      toggled(node) {
        const on = !reads(node);
        if (byDefault(node)) return { ...access, exclude: on ? without(access.exclude, node) : [...without(access.exclude, node), node.path] };
        return { ...access, include: on ? [...without(access.include, node), node.path] : without(access.include, node) };
      },
    };
  }

  // A small folder tree drawn with connector lines. By default it shows only the parent, this
  // workspace and its children: the other folders beside the path fold into one row, and higher
  // folders and deeper children open on request. Few people change this, so it stays compact.
  function ProjectAccess({ project, runProject, t }) {
    const [open, setOpen] = React.useState(false);
    const [up, setUp] = React.useState(1);
    const [expanded, setExpanded] = React.useState(() => new Set());
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState();
    const access = { include: [], exclude: [], noChildren: false, ...(project?.access ?? {}) };
    const tree = accessTree(project?.family, access);
    if (tree === undefined || typeof runProject !== 'function') return h('div', { className: 'dpt-access' },
      h('button', { type: 'button', className: 'dpt-access-head', disabled: true },
        h('span', null, t('accessTitle')), h('span', { className: 'dpt-side-hint' }, t(project ? 'accessUnavailable' : 'loading'))));
    const atTop = up > tree.ancestors.length;
    const roots = atTop ? tree.top : [tree.ancestors[up - 1]];
    const canRaise = !atTop && (up < tree.ancestors.length || tree.top.length > 1);

    async function save(next) {
      setBusy(true);
      setError(undefined);
      try {
        const failed = commandError(await runProject({ op: 'access', include: next.include, exclude: next.exclude, noChildren: next.noChildren }), t);
        if (failed) setError(String(failed).slice(0, 180));
      } catch (failure) {
        setError(String(failure?.message ?? failure).slice(0, 180));
      } finally { setBusy(false); }
    }
    const flip = key => setExpanded(previous => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
    // One level of folders. Where the path to this workspace passes through, the folders beside it
    // fold into one row; elsewhere every folder shows.
    function branch(nodes, key, beside) {
      const path = nodes.find(node => tree.onPath(node));
      if (path === undefined) return nodes.map(item);
      const others = nodes.filter(node => node !== path);
      if (others.length === 0) return [item(path)];
      const shown = expanded.has(key);
      const ticked = others.filter(tree.reads).length;
      const words = [tf(t, beside ? 'accessSiblings' : 'accessOthers', { count: others.length }), ticked ? tf(t, 'accessTicked', { count: ticked }) : ''].filter(Boolean).join(' · ');
      return [item(path),
        h('li', { key: 'more:' + key, className: 'dpt-access-item' },
          h('button', { type: 'button', className: 'dpt-access-more', 'aria-expanded': shown, onClick: () => flip(key) }, (shown ? '▾ ' : '▸ ') + words),
          shown ? h('ul', { className: 'dpt-access-list' }, others.map(item)) : null)];
    }
    function item(node) {
      const kids = tree.kidsOf(node);
      const key = pathKey(node.path);
      const fixed = tree.onPath(node);
      const shown = kids.length > 0 && (fixed || expanded.has(key));
      const count = Number(node.cards) || 0;
      const self = node === tree.self;
      return h('li', { key, className: 'dpt-access-item' },
        h('div', { className: 'dpt-access-row', 'data-self': self ? '' : undefined },
          h('label', { className: 'dpt-access-label', title: self ? node.path + '\n' + t('accessAlways') : node.path },
            h('input', { type: 'checkbox', checked: tree.reads(node), disabled: self || busy, onChange: () => { void save(tree.toggled(node)); } }),
            h('span', { className: 'dpt-access-name' }, node.title),
            self ? h('span', { className: 'dpt-access-tag' }, t('accessSelf')) : null),
          kids.length > 0 && !fixed
            ? h('button', { type: 'button', className: 'dpt-access-twist', 'aria-expanded': shown, 'aria-label': t(shown ? 'accessCollapse' : 'accessExpand'), onClick: () => flip(key) }, shown ? '▾' : '▸')
            : null,
          count > 0 ? h('span', { className: 'dpt-access-count', title: tf(t, 'accessCards', { count }) }, count) : null),
        shown ? h('ul', { className: 'dpt-access-list' },
          fixed && !self ? branch(kids, 'kids:' + key, node === tree.ancestors[0]) : kids.map(item)) : null);
    }
    return h('div', { className: 'dpt-access' },
      h('button', { type: 'button', className: 'dpt-access-head', 'aria-expanded': open, title: t('accessHint'), onClick: () => setOpen(!open) },
        h('span', null, (open ? '▾ ' : '▸ ') + t('accessTitle')),
        h('span', { className: 'dpt-side-hint' }, tree.linked === 0 ? t('accessOnlySelf') : tf(t, 'accessLinked', { count: tree.linked }))),
      open ? h('div', { className: 'dpt-access-body' },
        canRaise ? h('button', { type: 'button', className: 'dpt-access-raise', onClick: () => setUp(up + 1) }, '↑ ' + t('accessRaise')) : null,
        h('ul', { className: 'dpt-access-tree', role: 'list' }, branch(roots, 'roots', tree.self.parent == null)),
        h('label', { className: 'dpt-access-option', title: t('accessNoChildrenHint') },
          h('input', { type: 'checkbox', checked: access.noChildren, disabled: busy, onChange: () => { void save({ ...access, noChildren: !access.noChildren }); } }),
          h('span', null, t('accessNoChildren'))),
        error ? h('p', { className: 'dpt-side-note', role: 'alert', 'data-tone': 'error' }, error) : null) : null);
  }

  // Project cards from the panel: open the editor (the model is not involved), or ask the model to
  // guide setup in the main conversation (first setup or further setup; it asks with question cards).
  function ProjectSection({ sessionId, useProjection, reply, runProject, form, t }) {
    const enabled = useFormValue(form, 'projectCards') !== false;
    const project = projectionValue(useProjection, 'deepPtcProject');
    const [note, setNote] = React.useState();
    if (!enabled) return null;
    const cards = Array.isArray(project?.cards) ? project.cards : [];
    const settings = cards.filter(card => card.kind === 'setting').length;
    const pending = Array.isArray(project?.proposals) ? project.proposals.length : 0;
    const status = cards.length === 0 ? t('projectPanelNone') : tf(t, 'projectPanelCount', { count: settings, records: cards.length - settings });
    const openEditor = () => {
      setNote(undefined);
      void openConversationTab(sessionId, tab => tab.textContent.trim() === t('projectTab'))
        .then(opened => { if (!opened) setNote(t('projectPanelNoTab')); });
    };
    const guide = async () => {
      setNote(undefined);
      // The server tells the model in its structured form; an older server leaves it to this text.
      const asked = typeof runProject === 'function' ? await runProject({ op: 'ask', kind: cards.length === 0 ? 'guide-first' : 'guide-more' }).catch(() => undefined) : undefined;
      const notified = commandCode((asked?.value?.result ?? asked?.value)?.text) === 'notified';
      const sent = notified || (typeof reply === 'function' ? await reply(t(cards.length === 0 ? 'projectMsgGuideFirst' : 'projectMsgGuideMore')) : false);
      if (sent === false) { setNote(t('cardReplyFailed')); return; }
      // The guidance happens in the main conversation: show it there.
      openConversationTab(sessionId, (tab, index) => index === 0);
      setNote(t('projectPanelGuideSent'));
    };
    return h('section', { className: 'dpt-side-section dpt-side-project', 'aria-label': t('projectTab') },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('projectTab')),
        h('span', { className: 'dpt-side-hint', 'data-tone': pending > 0 ? 'warn' : undefined, title: status },
          pending > 0 ? tf(t, 'projectPanelPending', { count: pending }) : cards.length === 0 ? t('sideNone') : status)),
      h('div', { className: 'dpt-side-buttons' },
        h('button', { type: 'button', className: 'dpt-btn', title: t('projectPanelEditHint'), onClick: openEditor }, t('projectPanelEdit')),
        h('button', { type: 'button', className: 'dpt-btn', title: t('projectPanelGuideHint'), onClick: () => { void guide(); } },
          t(cards.length === 0 ? 'projectPanelGuideFirst' : 'projectPanelGuideMore'))),
      note ? h('p', { className: 'dpt-side-note', role: 'status' }, note) : null,
      h(ProjectAccess, { key: sessionId, project, runProject, t }));
  }

  // One conversation's environment, subagents, jobs, outputs, SSH and tool state.
  // Deep sleep mode: the same switch and label row as Deep creative mode. Turning it on only arms the
  // mode; the model asks the batch and the user's confirmation starts the run.
  function DeepSleepSection({ sessionId, useProjection, runSleep, compact, t }) {
    const state = projectionValue(useProjection, 'deepPtcSleep');
    const [busy, setBusy] = React.useState(false);
    const [message, setMessage] = React.useState();
    const on = state?.on === true;
    const ready = typeof runSleep === 'function';
    async function toggle(next) {
      if (!ready) return;
      setBusy(true);
      setMessage(undefined);
      try {
        const outcome = await runSleep({ action: next ? 'on' : 'off' });
        if (outcome?.ok === false) throw new Error(outcome.error?.message);
        const reply = outcome?.ok === true ? outcome.value : outcome;
        const result = reply?.result ?? reply;
        if (result?.kind === 'error') throw new Error(result.text);
      } catch (error) {
        setMessage(String(error?.message ?? error).slice(0, 180));
      } finally {
        setBusy(false);
      }
    }
    // The description stays the same whatever the phase: progress belongs to the conversation's own
    // cards, not to the sidebar.
    return h('section', { className: 'dpt-side-section dpt-side-sleep', 'aria-label': t('sleepSection'), 'data-on': on ? '' : undefined },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('sleepSection')),
        h(SkillSwitch, { on, label: t('sleepSection'), disabled: busy || !ready, onChange: next => { void toggle(next); } })),
      h('p', { className: 'dpt-side-note', title: compact ? t('sleepHintOff') : undefined },
        t(compact ? (state?.phase === 'running' ? 'sleepRunning' : 'sleepNeedsConfirmation') : 'sleepHintOff')),
      message ? h('p', { className: 'dpt-side-note', role: 'alert', 'data-tone': 'error' }, message) : null);
  }

  return { ToolStateControls, EnvironmentSection, BackgroundJobs, LiveBackgroundJobs, OutputsSection, SshSection, CreativeSection, ProjectSection, DeepSleepSection };
}
