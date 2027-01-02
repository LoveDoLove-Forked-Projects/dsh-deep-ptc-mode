window.__ModuleLoader__.load({ id: 'dsh-deep-ptc-mode', factory: require => {
  const React = require('react');
  const h = React.createElement;
  let ReactDOM;
  try { ReactDOM = require('react-dom'); } catch { /* hosts without portals keep the inline panel */ }
  const NS = 'deep-ptc-settings';
  const inject = ['slots', 'locale', 'configForms'];
  // @client i18n
  const dictionaries = createDictionaries();
  // @client cast-panel
  const CastPanel = createCastPanel({ React, ReactDOM, h, projectionValue });

  // Placeholders are filled here, so the text is right whether or not the host locale interpolates.
  const fill = (text, values) => String(text).replace(/\{(\w+)\}/gu, (whole, key) => values[key] === undefined ? whole : String(values[key]));
  const tf = (t, key, values) => fill(t(key, values), values);
  const commandMessageKeys = new Map([
    ['No active conversation. / 当前没有活动对话。', 'commandNoSession'],
    ['This command is available in Deep PTC sessions only. / 该功能仅在深度 PTC 会话中可用。', 'commandWrongMode'],
    ['Invalid skill card command. / 无效的 Skill 卡片操作。', 'commandInvalidSkill'],
  ]);
  // Command texts may start with a stable code, `[dpt:<code>] human text` (lib/model-view.mjs). The
  // client acts on the code, never on the wording.
  const COMMAND_CODE = /^\[dpt:([a-z][a-z0-9-]*(?::[a-z0-9-]+)*)\] ?/u;
  const commandCodeKeys = new Map([
    ['no-session', 'commandNoSession'],
    ['wrong-mode', 'commandWrongMode'],
    ['task-control:invalid', 'taskControlErr_invalid'],
    ['task-control:wrong-session', 'taskControlErr_wrongSession'],
    ['task-control:no-surface', 'taskControlErr_noSurface'],
    ['task-control:unavailable', 'taskControlErr_unavailable'],
    ['task-control:in-progress', 'taskControlErr_inProgress'],
    ['task-control:not-paused', 'taskControlErr_notPaused'],
    ['task-control:stale', 'taskControlErr_stale'],
    ['task-control:not-applied', 'taskControlErr_notApplied'],
  ]);
  function commandCode(text) { return COMMAND_CODE.exec(typeof text === 'string' ? text : '')?.[1]; }
  function stripCode(text) { return typeof text === 'string' ? text.replace(COMMAND_CODE, '') : ''; }
  function commandText(text, t) {
    const key = commandCodeKeys.get(commandCode(text)) ?? commandMessageKeys.get(stripCode(text));
    return key ? t(key) : stripCode(text);
  }
  // The host context apply() received; modules read it when they act, through this holder.
  const HOST = { ctx: undefined };

  // @client card-delivery
  const { useCardPresence, useCardReceipts } = createCardDelivery({ React });

  // ---------------------------------------------------------------------------------------------
  // Stylesheet. The cards render only in Deep PTC sessions. The visual effects (the refined look and
  // its motion) apply only while the conversation on screen is a Deep PTC session and effects are on:
  // every effect rule is scoped by body[data-dpt-ui]. Effect rules target the host's own stable
  // attributes (data-composer-card, data-message-bubble); the send button is the one element tagged.
  // Looping animations change opacity or transform only, so the compositor runs them without repaints.
  // ---------------------------------------------------------------------------------------------
  const PLUGIN = 'dsh-deep-ptc-mode';
  const ON = 'body[data-dpt-ui]';
  const DARK = 'body[data-ds-dark-theme]:not([data-ds-dark-theme="false"])';
  const ON_DARK = 'body[data-dpt-ui][data-ds-dark-theme]:not([data-ds-dark-theme="false"])';
  const COMPOSER = '[data-composer-card]';
  const BUBBLE = ':is([data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]) [data-message-bubble]';
  // A boundary keeps a failing bridge or panel from taking the conversation with it.
  class Boundary extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { console.warn(`[${PLUGIN}] conversation extras disabled:`, error); }
    render() { return this.state.failed ? null : this.props.children; }
  }

  // @client styles
  const { CARD_CSS, THEME_CSS } = createStyles({ ON, DARK, ON_DARK, COMPOSER, BUBBLE });

  function injectCss() {
    if (typeof document === 'undefined') return () => {};
    const id = `${PLUGIN}/style.css`;
    document.querySelector(`style[data-plugin-css=${JSON.stringify(id)}]`)?.remove();
    const tag = document.createElement('style');
    tag.dataset.plugin = PLUGIN;
    tag.dataset.pluginCss = id;
    tag.textContent = CARD_CSS + THEME_CSS;
    document.head.appendChild(tag);
    return () => tag.remove();
  }

  // ---------------------------------------------------------------------------------------------
  // Which session is on screen. Each conversation header mounts a hidden bridge; the visible one
  // in the main conversation decides whether the effects are on and whether the agent works. An
  // IntersectionObserver on each bridge's container reports when a conversation is shown or hidden
  // without remounting (split views, a fullscreen sidebar).
  // ---------------------------------------------------------------------------------------------
  const SESSIONS = {
    map: new Map(), subs: new Set(),
    // Sessions whose subagents are running, reported by the capsule (Deep PTC sessions only).
    working: new Map(),
    visibility: undefined,
    watch(element) {
      if (!element || typeof IntersectionObserver !== 'function') return () => {};
      this.visibility ??= new IntersectionObserver(() => this.emit());
      this.visibility.observe(element);
      return () => this.visibility?.unobserve(element);
    },
    setWorking(id, value) { if (this.working.get(id) === value) return; if (value) this.working.set(id, true); else this.working.delete(id); this.emit(); },
    set(id, value) { this.map.set(id, value); this.emit(); },
    del(id) { this.map.delete(id); this.emit(); },
    emit() { for (const listener of this.subs) { try { listener(); } catch (error) { console.warn(`[${PLUGIN}]`, error); } } },
    current() {
      let pick, fallback;
      for (const value of this.map.values()) {
        const shown = value.el?.parentElement?.getClientRects?.().length > 0;
        if (!shown) { fallback ??= value; continue; }
        const main = value.el.closest?.('[data-slot="main.conversation"]');
        if (main || pick === undefined) pick = value;
      }
      return pick ?? fallback;
    },
  };

  // @client effects
  const { appearancePlugin, getEffects, getEffectsChoice, subscribeEffects, toggleEffects, watchActiveSession, diagnostics } = createEffects({ PLUGIN, COMPOSER, BUBBLE, SESSIONS });

  // @client skill-card
  const { SkillDock, SkillCommandRow, SKILL_COMMAND_NAME, runSkillCommand, skillSummary } = createSkillCard({ React, h, tf, commandText, SkillSwitch, projectionValue, useCardReceipts });

  function SkillSwitch({ on, disabled, label, onChange }) {
    return h('button', { type: 'button', role: 'switch', className: 'dpt-switch', 'aria-checked': on, 'aria-label': label, title: label, disabled,
      onClick: () => { if (!disabled) onChange(!on); } }, h('span', { className: 'dpt-switch-thumb', 'aria-hidden': 'true' }));
  }

  function DirectNote({ useProjection, t }) {
    const cards = projectionValue(useProjection, 'deepPtcCards');
    return cards?.delegated ? h('p', { className: 'dpt-direct', role: 'note' }, t('delegatedDirect')) : null;
  }

  function AssignmentCard({ node, t }) {
    return h('section', { className: 'dpt-cc', 'aria-label': t('delegatedAssignment') },
      h('header', { className: 'dpt-cc-head' }, h('div', { className: 'dpt-cc-titles' },
        h('span', { className: 'dpt-cc-sub' }, t('delegatedAssignment')), h('span', { className: 'dpt-cc-title' }, node.data.title))),
      h('ul', { className: 'dpt-tb-items dpt-cc-body' }, ...node.data.items.map((item, index) => h('li', { key: index, className: 'dpt-cc-text' }, item))));
  }

  function ProjectSync({ sessionId, useProjection, form, refresh }) {
    const deep = projectionValue(useProjection, 'agentPreset') === 'deep-ptc';
    const enabled = useFormValue(form, 'projectCards') !== false;
    React.useEffect(() => { if (deep && enabled) void refresh().catch(() => {}); }, [sessionId, deep, enabled]);
    return null;
  }

  // ---------------------------------------------------------------------------------------------
  // Conversation cards. They are plugin state, not host cards: the model leaves one through the
  // plugin's own tool, the projection stores it in the session log, and the button runs a host
  // command. They render at the end of the latest turn, in the page flow.
  // ---------------------------------------------------------------------------------------------
  const CARD_COMMAND_NAME = 'deep-ptc-card-act';

  function CardCommandRow({ node, t }) {
    const outcome = node?.outcome;
    if (outcome?.kind === 'error') return h('div', { className: 'dpt-command-error', role: 'status' }, commandText(outcome.text, t));
    return h('span', { hidden: true, 'data-dpt-hidden-command': CARD_COMMAND_NAME });
  }

  // The host's session API, injected on its own so a host without it still renders every card.
  const REMOTE_SESSION = { current: undefined };
  async function sendReply(_child, sessionId, text) {
    try {
      const prompt = REMOTE_SESSION.current?.remote?.session?.prompt;
      if (typeof prompt !== 'function') return false;
      const requestId = globalThis.crypto?.randomUUID?.() ?? `dpt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const result = await prompt({ requestId, sessionId, mode: 'steer', content: [{ type: 'text', text }] });
      return result?.ok !== false;
    } catch (error) {
      console.warn(`[${PLUGIN}] could not send a message to the model`, error);
      return false;
    }
  }

  function runVirtualCommand(child, sessionId, payload) {
    const execute = child.remote?.commands?.execute;
    if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
    return execute(sessionId, '/deep-ptc-virtual-dsh ' + JSON.stringify(payload), []);
  }

  // `via` names the surface the user acted on (the chat or the waiting bar): the ledger records it.
  async function runCardCommand(child, sessionId, payload, via = 'chat') {
    const execute = child.remote?.commands?.execute;
    if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
    const result = await execute(payload.commandOwner ?? sessionId, `/${CARD_COMMAND_NAME} ` + JSON.stringify({ ...payload, sessionId, via, codedReceipt: true }), []);
    const outcome = result?.value?.result ?? result?.value;
    if (result?.ok && outcome?.kind !== 'error') cardDrafts.clear(cardDrafts.ledgerKey(sessionId, payload));
    return result;
  }

  // @client notices
  const { installNotices, installWaiting } = createNotices();

  // @client notice-open
  const { installOpenBridge } = createNoticeOpen();

  // @client sound-settings
  const { SoundSettings } = createSoundSettings({ React, h, tf, useFormValue });

  // @client features
  const { FEATURE_OF_KIND, featureTree, useFeatures } = createFeatures({ React });

  // The host command's outcome, reduced to an error text or nothing.
  function commandError(result, t) {
    if (result?.ok === false) return result.error?.message ?? 'failed';
    const outcome = result?.value?.result ?? result?.value;
    return outcome?.kind === 'error' ? commandText(outcome.text, t) : undefined;
  }

  // @client card-drafts
  const cardDrafts = createCardDrafts({ React });
  // @client task-cards
  const { TaskConfirmCard, TaskAdjustCard, SleepConfirmCard, ItemGroups } = createTaskCards({ React, h, tf, commandError, cardDrafts });

  // @client discussion
  const { Editor, QuestionDiscussion, ActiveTask } = createDiscussion({ React, h, ItemGroups });
  // @shared interaction/card-lifecycle
  // @client conversation-cards
  const { ConversationCards, DecisionCard, waitingVersions, useLedgerIndex, CardVersion } = createConversationCards({ QuestionDiscussion, lifecycle: createCardLifecycle(), React, h, tf, commandError, Boundary, useCardReceipts,
    useFeatures, FEATURE_OF_KIND, TaskConfirmCard, TaskAdjustCard, SleepConfirmCard, cardDrafts });

  // @client waiting-dock
  const { WaitingDock } = createWaitingDock({ React, h, tf, commandError, projectionValue, useFeatures, waitingVersions, useLedgerIndex, CardVersion, cardDrafts });

  // ---------------------------------------------------------------------------------------------
  // Settings switches for the two card features, and the 特点卡片 (project cards) view.
  // ---------------------------------------------------------------------------------------------
  function formValue(form, key) {
    try { return form?.getSnapshot?.()?.value?.[key]; } catch { return undefined; }
  }
  function useFormValue(form, key) {
    const subscribe = React.useCallback(listener => form?.subscribe?.(listener) ?? noSubscribe(), [form]);
    const read = React.useCallback(() => formValue(form, key), [form, key]);
    return React.useSyncExternalStore(subscribe, read, read);
  }

  // @client project-cards
  const { PROJECT_COMMAND_NAME, runProjectCommand, ProjectView, ProjectInline } = createProjectCards({ React, h, tf, DecisionCard, commandError, commandCode, stripCode, projectionValue, useFormValue, useCardReceipts, cardDrafts, openTab: openConversationTab, TaskSection: props => h(TaskProjectSection, props) });

  // @client group-members
  // @client group-store
  // @client group-cards
  // @client group-header
  // @client group-system
  // @client team-view
  // @client group-ui
  const { GROUP_COMMAND, CLI_IDS: GROUP_CLI_IDS, MEMBER_TAB_KEY: GROUP_TAB_KEY, GROUP_STORE, DeepGroupHeaderButton, GroupChatView, TeamProgressView, GroupApprovalDock } = createGroupUi({ React, h, ReactDOM, tf, projectionValue, useFeatures, openTab: openConversationTab, drafts: cardDrafts });

  // @client task-panel
  const { TASK_CONTROL_COMMAND_NAME, TaskDock, TaskControlBanner, TaskProjectSection, LegacyBriefInline } = createTaskPanel({ Editor, React, h, tf, projectionValue, useFeatures, ItemGroups, commandError, waitingVersions });
  function runTaskControlCommand(child, sessionId, payload) {
    const execute = child.remote?.commands?.execute;
    if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
    return execute(sessionId, `/${TASK_CONTROL_COMMAND_NAME} ` + JSON.stringify({ ...payload, sessionId, via: payload?.via ?? 'panel' }), []);
  }
  // The task brief's command (2.8.1 and earlier) leaves rows in older logs; they stay hidden.
  const BRIEF_COMMAND_NAME = 'deep-ptc-brief';

  // The execution environment for Deep PTC sessions created from now on. It writes the same host
  // settings form as the plugin settings page; a session keeps the environment it was created with.
  const ENV_SHORT = { auto: 'envAuto', wsl: 'WSL', powershell: 'PowerShell', zsh: 'Zsh', bash: 'Bash' };
  const NO_FORM = { status: 'unavailable' };
  const noSubscribe = () => () => {};
  const noSnapshot = () => NO_FORM;
  const allowedEnvironments = platform => platform === 'win32' ? ['auto', 'wsl', 'powershell', 'bash'] : ['auto', 'zsh', 'bash'];
  const effectiveEnvironment = (environment, platform) => environment !== 'auto' ? environment
    : platform === 'win32' ? 'powershell' : platform === 'darwin' ? 'zsh' : 'bash';
  const envLabel = (value, t) => value === 'auto' ? t('envAuto') : ENV_SHORT[value] ?? value;
  // @client panel-sections
  const { ToolStateControls, EnvironmentSection, BackgroundJobs, LiveBackgroundJobs, OutputsSection, SshSection, CreativeSection, ProjectSection, DeepSleepSection } = createPanelSections({ React, h, tf, commandCode, stripCode, commandText, HOST, PLUGIN, SkillSwitch, commandError, useFormValue, allowedEnvironments, effectiveEnvironment, envLabel, shellLabel, useSettingsForm, projectionValue, openConversationTab });

  function shellLabel(label, t) {
    if (label === 'PowerShell 7 Preview') return t('shellPreview');
    if (label === 'PowerShell 7 (Microsoft Store)') return t('shellStore');
    const system = /^(bash|zsh) \(system\)$/u.exec(label);
    return system ? tf(t, 'shellSystem', { name: system[1] }) : label;
  }

  // @client preset-labels
  const { installPresetLabels } = createPresetLabels({ React, h, tf });

  function useSettingsForm(form) {
    const subscribe = React.useCallback(listener => form ? form.subscribe(listener) : () => {}, [form]);
    const read = React.useCallback(() => form ? form.getSnapshot() : NO_FORM, [form]);
    return React.useSyncExternalStore(form ? subscribe : noSubscribe, form ? read : noSnapshot, form ? read : noSnapshot);
  }

  function projectionValue(useProjection, key) {
    try { return typeof useProjection === 'function' ? useProjection(key) : undefined; } catch { return undefined; }
  }

  // Switch this conversation to one of its view tabs (对话 / 轨迹 / 统计 / 特点卡片) by its label.
  // The host renders the tabs as role="tab" buttons; clicking one goes through its own selection.
  // Plugin views can instead sit in the host's "more views" menu beside the tab row (a portaled
  // role="menu" of role="menuitem" buttons): open it, pick the item, and close it again on a miss.
  // Resolves whether a view was selected.
  async function openConversationTab(sessionId, matches) {
    if (typeof document === 'undefined') return false;
    const root = SESSIONS.map.get(sessionId)?.el?.closest?.('[data-slot="main.conversation"]') ?? document;
    const tabs = [...root.querySelectorAll('[data-conversation-tabs] [role="tab"]')];
    const tab = tabs.find(matches);
    if (tab) { tab.click(); return true; }
    const more = root.querySelector('[data-conversation-tabs]')?.parentElement?.querySelector?.('button[aria-haspopup="menu"]');
    if (!more) return false;
    if (more.getAttribute('aria-expanded') !== 'true') more.click();
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 30));
      const item = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(node => matches(node, -1));
      if (item) { item.click(); return true; }
    }
    if (more.getAttribute('aria-expanded') === 'true') more.click();
    return false;
  }

  const BETTER_TAB = 'deep-ptc:panel';
  // dsh-better-sidebar's service, while that plugin is loaded.
  const BETTER = { service: undefined };
  // The right sidebar's tab type for the panel.
  const TAB_KIND = 'deep-ptc';
  const readStored = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const writeStored = (key, value) => { try { localStorage.setItem(key, value); } catch { /* kept in memory */ } };
  // @client side-panel
  const { subagentRows, DeepPtcPanel, openSubagent } = createSidePanel({ React, h, tf, HOST, PLUGIN, useFeatures, ToolStateControls, EnvironmentSection, BackgroundJobs, LiveBackgroundJobs, OutputsSection, SshSection, CreativeSection, ProjectSection, DeepSleepSection, TaskControlBanner, projectionValue, readStored, writeStored });
  // @client model-console
  const { ModelPanel, ModelHeader, legacy } = createModelConsole({ React,h,tf,ReactDOM,HOST,projectionValue,useFeatures,openSubagent,openConversationTab,commandError,DeepGroupHeaderButton,GROUP_STORE });
  // @client panel-host
  const { PLACEMENTS, LOCATIONS, PANEL, usePanel, useCompactComposer, resolvePlacement, DockHost, ToolbarHost, SessionPanelSection, SidebarPanel, TabHost, TabTitle } = createPanelHost({ React, h, ReactDOM, HOST, PLUGIN, Boundary, SESSIONS, appearancePlugin, envLabel, useSettingsForm, projectionValue, BETTER_TAB, BETTER, TAB_KIND, readStored, writeStored, subagentRows, DeepPtcPanel });

  // @client settings-page
  const { Card, SettingsPage, SettingsIcon } = createSettingsPage({ React, h, tf, appearancePlugin, getEffects, getEffectsChoice, subscribeEffects, toggleEffects, diagnostics, SkillSwitch, skillSummary, SoundSettings, useFormValue, useFeatures, allowedEnvironments, shellLabel, PLACEMENTS, LOCATIONS, BETTER, PANEL, usePanel, useCompactComposer, resolvePlacement });

  // When this conversation's model starts the virtual DSH, the user gets to see it: it opens in the right
  // sidebar once, when it runs, if the conversation is on screen.
  const OPENED_KEY = `${PLUGIN}:virtual-opened`;
  function openVirtual(status, sessionId, element) {
    const open = status?.open;
    if (status?.state !== 'running' || !status.url || open?.session !== sessionId || Date.now() - open.at > 15 * 60_000) return;
    if (!(element?.parentElement?.getClientRects?.().length > 0)) return;
    try {
      if (globalThis.sessionStorage?.getItem(OPENED_KEY) === String(open.at)) return;
      globalThis.sessionStorage?.setItem(OPENED_KEY, String(open.at));
      HOST.ctx?.get?.('sidebarRight')?.openTab('browser', { params: { url: status.url } });
    } catch (error) { console.warn(`[${PLUGIN}] virtual DSH did not open:`, error); }
  }

  function SessionBridge(props) {
    const { sessionId } = props;
    const marker = React.useRef(null);
    const preset = projectionValue(props.useProjection, 'agentPreset');
    // A stalled projection must not disable the delivery deadline.
    useCardPresence(!preset || preset === 'deep-ptc' ? sessionId : undefined);
    const statuses = typeof props.useSessionStatus === 'function' ? props.useSessionStatus(state => state) : undefined;
    const busy = statuses?.get?.(sessionId)?.running === true;
    React.useEffect(() => { SESSIONS.set(sessionId, { id: sessionId, preset, busy, el: marker.current }); }, [sessionId, preset, busy]);
    React.useEffect(() => () => SESSIONS.del(sessionId), [sessionId]);
    React.useEffect(() => SESSIONS.watch(marker.current?.parentElement), []);
    const virtual = projectionValue(props.useProjection, 'deepPtcVirtual')?.status;
    React.useEffect(() => { openVirtual(virtual, sessionId, marker.current); }, [virtual, sessionId]);
    return h('span', { ref: marker, hidden: true, 'aria-hidden': 'true', 'data-dpt-bridge': sessionId });
  }

  // Per-conversation props for the panel and its composer capsule.
  function sessionTools(child) {
    return sessionId => {
      const jobs = child.get?.('jobs');
      const props = {
        reply: text => sendReply(child, sessionId, text),
        runProject: payload => runProjectCommand(child, sessionId, payload),
        runVirtual: payload => runVirtualCommand(child, sessionId, payload),
        reset: () => {
          const execute = child.remote?.commands?.execute;
          if (typeof execute !== 'function') return Promise.resolve({ ok: true, value: undefined });
          return execute(sessionId, '/deep-ptc-reset-tools', []);
        },
        runSleep: payload => {
          const execute = child.remote?.commands?.execute;
          if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
          return execute(sessionId, '/deep-ptc-sleep ' + JSON.stringify(payload), []);
        },
        runCreative: payload => {
          const execute = child.remote?.commands?.execute;
          if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
          return execute(sessionId, '/deep-ptc-creative ' + JSON.stringify(payload), []);
        },
        runTaskControl: payload => runTaskControlCommand(child, sessionId, payload),
      };
      if (jobs?.state && typeof jobs.watchRows === 'function') {
        props.hooks = { jobs: jobs.state };
        props.watchJobs = id => jobs.watchRows(id);
      }
      return props;
    };
  }

  function apply(ctx) {
    HOST.ctx = ctx;
    const t = ctx.locale.bind('deep-ptc');
    const subscribeLocale = listener => ctx.locale.subscribe?.(listener) ?? noSubscribe();
    const readLocale = () => ctx.locale.getSnapshot?.()?.revision ?? 0;
    const useLocaleRevision = () => React.useSyncExternalStore(subscribeLocale, readLocale, readLocale);
    function LocalizedSlot({ component, ...props }) {
      useLocaleRevision();
      return h(component, { ...props, t: props.t ?? t });
    }
    // A slot the plugin can do without: when the host cannot register it, the host's default stays.
    const optional = (slots, spec, render) => {
      try { slots.inject(spec.name, () => slots.register(spec, render)); } catch { /* the host's default stays */ }
    };
    // A command row kept out of the chat: a failed command still shows its error in place.
    const quietCommand = key => props => h(LocalizedSlot, { ...props, component: ({ node, t: tt }) => node?.outcome?.kind === 'error'
      ? h('div', { className: 'dpt-command-error', role: 'status' }, commandText(node.outcome.text, tt))
      : h('span', { hidden: true, 'data-dpt-hidden-command': key }) });
    ctx.effect(() => ctx.locale.register('deep-ptc', dictionaries));
    installPresetLabels(ctx.slots, t, useLocaleRevision);
    try {
      ctx.inject?.(['remote', 'remote.session'], child => {
        REMOTE_SESSION.current = child;
        child.effect(() => () => { if (REMOTE_SESSION.current === child) REMOTE_SESSION.current = undefined; }, `${PLUGIN}: session messages`);
      });
    } catch { /* reply buttons report that the message could not be sent */ }
    try {
      ctx.inject?.(['remote'], child => installNotices(child, {
        setting: key => formValue(ctx.configForms.get(NS), key), deep: id => SESSIONS.map.get(id)?.preset === 'deep-ptc' }));
    } catch { /* cards keep working without sounds */ }
    try {
      ctx.inject?.(['sessions', 'uiSession'], child => installWaiting(child));
    } catch { /* the session list keeps its running spinner */ }
    try {
      ctx.inject?.(['uiWorkspace'], child => installOpenBridge(child, {
        setting: key => formValue(ctx.configForms.get(NS), key), workspace: () => child.uiWorkspace ?? HOST.ctx?.get?.('uiWorkspace') }));
    } catch { /* a host without workspace navigation keeps the notice as a focus-only action */ }
    ctx.effect(() => injectCss(), `${PLUGIN}: style`);
    ctx.effect(() => watchActiveSession(), `${PLUGIN}: active session`);
    ctx.effect(() => {
      if (typeof window?.addEventListener !== 'function') return () => {};
      const sync = event => PANEL.sync(event);
      window.addEventListener('storage', sync);
      return () => window.removeEventListener('storage', sync);
    }, `${PLUGIN}: panel preferences`);
    const form = ctx.configForms.get(NS);
    ctx.effect(() => ctx.configForms.whileServed([NS], () => {
      const disposers = [
        // The plugin manager row keeps its settings card.
        ctx.slots.inject('plugins.item', () => ctx.slots.register({
          name: 'plugins.item', id: 'deep-ptc', order: 41,
          label: () => t('title'), locale: 'deep-ptc',
        }, props => h(LocalizedSlot, { ...props, form, component: Card }))),
        // Deep PTC's own settings page, under its own id: no other entry is shadowed.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'deep-ptc', order: 24,
          label: () => t('title'), locale: 'deep-ptc',
        }, props => h(LocalizedSlot, { ...props, form, component: SettingsPage }))),
      ];
      try {
        disposers.push(ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'deep-ptc',
        }, SettingsIcon)));
      } catch { /* the nav keeps its default icon */ }
      return () => disposers.reverse().forEach(dispose => dispose?.());
    }));
    // Without these renderers the host shows its generic command rows.
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: SKILL_COMMAND_NAME, locale: 'deep-ptc' },
      props => h(LocalizedSlot, { ...props, component: SkillCommandRow }));
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: CARD_COMMAND_NAME, locale: 'deep-ptc' },
      props => h(LocalizedSlot, { ...props, component: CardCommandRow }));
    try {
      ctx.inject?.(['uiConversation', 'remote', 'remote.commands'], child => {
        const prefix = 'plugin:dsh-deep-ptc-mode/';
        function inline(kind, match, component, inject, dataOf = () => ({})) {
          // One kind registers on its own: a failure here used to take every later card kind with it,
          // silently, because the whole batch shared one try/catch.
          try {
            child.uiConversation.events.register({
              kind, target: 'chat', match,
              start: (_context, match) => match, update: context => context.state,
              buildViewNode(context) {
                const first = context.start ?? context.matches[0];
                if (!first) return null;
                return { key: context.key, kind, id: context.id, target: 'chat', anchorSeq: first.event.seq,
                  location: first.location, visibility: 'visible', groupTree: 'turn', data: { anchor: context.id, ...dataOf(first.event, context.matches) } };
              },
            });
            child.slots.inject('conversation.chat.node', () => child.slots.register({
              name: 'conversation.chat.node', key: kind, locale: 'deep-ptc', inject,
            }, props => h(LocalizedSlot, { ...props, anchor: props.node.data.anchor, component, form })));
          } catch (error) {
            console.warn('[deep-ptc] the ' + kind + ' card did not register', error);
          }
        }
        const start = id => ({ id: String(id), role: 'start' });
        inline('deep-ptc-cards', { [prefix + 'cards']: event => {
          const r = event.data;
          if (r?.op === 'phase' && r.next) return start(r.next.rev);
          return r?.op === 'show' ? start(r.group ?? r.rev) : r?.v === 1 ? start(event.seq) : null;
        } }, ConversationCards, sessionId => ({
          sessionId, runTaskControl: payload => runTaskControlCommand(child, sessionId, payload), run: (id, action, extra) => runCardCommand(child, sessionId, { id, action, ...extra }),
        }));
        inline('deep-ptc-active-task', { [prefix + 'task']: event =>
          event.data?.op === 'confirm' && event.data.via === 'auto' ? start(event.seq) : null }, ActiveTask);
        const assignment = event => {
          const message = event.data?.message ?? event.data;
          if (message?.source?.kind !== 'agent-message' || !Array.isArray(message.content)) return;
          const block = message.content.find(row => row.type === 'text' && row.text?.startsWith('[Deep PTC task assignment]\n'));
          if (!block) return;
          const [, title, ...lines] = block.text.split('\n');
          const items = lines.filter(line => line.startsWith('- ')).map(line => line.slice(2));
          if (title && items.length) return { title, items };
        };
        inline('deep-ptc-assignment', { 'user/message': event => assignment(event) ? start(event.seq) : null },
          AssignmentCard, undefined, assignment);
        // A task brief from 2.8.1 or earlier: a read-only marker where it was; the task view shows its items.
        inline('deep-ptc-task-brief', { [prefix + 'brief']: event => event.data?.rev ? start(event.data.anchor ?? event.data.rev) : null },
          LegacyBriefInline, undefined);
        inline('deep-ptc-project-proposals', {
          [prefix + 'project']: event => event.data?.inlineNew !== false && event.data?.proposals?.length ? start(event.seq) : null,
          [prefix + 'project-proposal']: event => start(event.data?.anchor ?? event.seq),
        }, ProjectInline, sessionId => ({ sessionId, run: payload => runProjectCommand(child, sessionId, payload), reply: text => sendReply(child, sessionId, text) }));
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'deep-ptc-group-approval', order: 3, locale: 'deep-ptc',
          inject: sessionId => ({ sessionId }),
        }, props => h(Boundary,null,h(LocalizedSlot,{ ...props,form,component:GroupApprovalDock }))));
        // Cards that wait for the user, answerable here even when the chat did not draw them (#69).
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'deep-ptc-waiting', order: 4, locale: 'deep-ptc',
          inject: sessionId => ({ sessionId, runTaskControl: payload => runTaskControlCommand(child, sessionId, payload), run: (id, action, extra) => runCardCommand(child, sessionId, { id, action, ...extra }, 'dock') }),
        }, props => h(LocalizedSlot, { ...props, form, component: WaitingDock })));
        // The confirmed task sits in the composer dock beside the host's plan (todo order 0).
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'deep-ptc-task', order: 5, locale: 'deep-ptc',
          inject: sessionId => ({ sessionId, runTaskControl: payload => runTaskControlCommand(child, sessionId, payload) }),
        }, props => h(LocalizedSlot, { ...props, form, component: TaskDock })));
        // A compaction asks which loaded skills stay; the question sits in the dock while the turn waits.
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'deep-ptc-skills', order: 7, locale: 'deep-ptc',
          inject: sessionId => ({ sessionId, setSkill: (name, enabled) => runSkillCommand(child, sessionId, { action: 'set', name, enabled }),
            setAll: enabled => runSkillCommand(child, sessionId, { action: 'all', enabled }),
            decide: id => runSkillCommand(child, sessionId, { action: 'decide', id }) }),
        }, props => h(LocalizedSlot, { ...props, component: SkillDock })));
        // In a subagent's conversation: what the user writes here also reaches the parent.
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'deep-ptc-direct', order: 6, locale: 'deep-ptc',
        }, props => h(LocalizedSlot, { ...props, component: DirectNote })));
        child.slots.inject('conversation.session.header.actions', () => child.slots.register({
          name: 'conversation.session.header.actions', id: 'deep-ptc-project-sync',
          inject: sessionId => ({ sessionId, refresh: () => runProjectCommand(child, sessionId, { op: 'refresh' }) }),
        }, props => h(ProjectSync, { ...props, form })));
      });
    } catch { /* the conversation keeps working without the card */ }
    // The Virtual DSH card asks for its status through a command: keep those rows out of the chat.
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: 'deep-ptc-virtual-dsh', locale: 'deep-ptc' },
      () => h('span', { hidden: true, 'data-dpt-hidden-command': 'deep-ptc-virtual-dsh' }));
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: BRIEF_COMMAND_NAME, locale: 'deep-ptc' }, quietCommand(BRIEF_COMMAND_NAME));
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: PROJECT_COMMAND_NAME, locale: 'deep-ptc' }, quietCommand(PROJECT_COMMAND_NAME));
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: TASK_CONTROL_COMMAND_NAME, locale: 'deep-ptc' }, quietCommand(TASK_CONTROL_COMMAND_NAME));
    for (const key of ['deep-ptc-creative', 'deep-ptc-sleep']) {
      optional(ctx.slots, { name: 'conversation.chat.commandview', key, locale: 'deep-ptc' }, quietCommand(key));
    }
    optional(ctx.slots, { name: 'conversation.chat.commandview', key: GROUP_COMMAND, locale: 'deep-ptc' }, quietCommand(GROUP_COMMAND));
    // The header focuses the model console, with the same content in a compact overlay.
    optional(ctx.slots, { name: 'conversation.session.header.actions', id: 'deep-ptc-group', order: 30, locale: 'deep-ptc' },
      props => h(Boundary, null, h(LocalizedSlot, { ...props, form, component: ModelHeader })));
    try {
      // Only an explicit legacy session opt-in can mount one of the old chat tabs.
      ctx.inject?.(['remote', 'remote.commands'], child => {
        child.effect(() => {
          const tabDisposers = new Map();
          const syncGroupTabs = () => {
            const current = SESSIONS.current();
            const deepOn = current?.preset === 'deep-ptc' && formValue(form, 'deepGroup') !== false;
            const awake = deepOn && legacy.has(current.id) ? GROUP_STORE.awakeOf(current.id) : [];
            GROUP_CLI_IDS.forEach((member, idx) => {
              const wanted = awake.includes(member);
              const existing = tabDisposers.get(member);
              if (wanted && existing === undefined) {
                const dispose = child.slots.inject('conversation.view', () => child.slots.register({
                  name: 'conversation.view',
                  id: `deep-ptc-group-${member}`,
                  order: 52 + idx,
                  locale: 'deep-ptc',
                  label: () => t(GROUP_TAB_KEY[member]),
                }, props => h(Boundary, null, h(LocalizedSlot, { ...props, member, component: GroupChatView,
                  taskDock: options => h('div', { className: 'dpt-group-decisions' }, h(WaitingDock, { ...options, form,
                    runTaskControl: payload => runTaskControlCommand(child, options.sessionId, payload),
                    run: (id, action, extra) => runCardCommand(child, options.sessionId, { id, action, ...extra }, 'dock') })) }))));
                tabDisposers.set(member, dispose);
              } else if (!wanted && existing !== undefined) {
                tabDisposers.delete(member);
                existing?.();
              }
            });
          };
          // Team progress is there whenever Deep Group is on, with or without an awake CLI.
          let teamTab;
          const syncTeamTab = () => {
            const current = SESSIONS.current();
            const wanted = current?.preset === 'deep-ptc' && formValue(form, 'deepGroup') !== false;
            if (wanted && teamTab === undefined) {
              teamTab = child.slots.inject('conversation.view', () => child.slots.register({
                name: 'conversation.view', id: 'deep-ptc-team', order: 51, locale: 'deep-ptc', label: () => t('teamTab'),
              }, props => h(Boundary, null, h(LocalizedSlot, { ...props, component: TeamProgressView }))));
            } else if (!wanted && teamTab !== undefined) { const stop = teamTab; teamTab = undefined; stop?.(); }
          };
          const syncAll = () => { syncGroupTabs(); syncTeamTab(); };
          syncAll();
          SESSIONS.subs.add(syncAll);
          GROUP_STORE.awakeSubs.add(syncGroupTabs);
          const unsubscribe = form?.subscribe?.(syncAll);
          return () => {
            SESSIONS.subs.delete(syncAll);
            teamTab?.();
            teamTab = undefined;
            GROUP_STORE.awakeSubs.delete(syncGroupTabs);
            unsubscribe?.();
            for (const dispose of tabDisposers.values()) dispose?.();
            tabDisposers.clear();
          };
        }, `${PLUGIN}: Deep Group chat tabs`);
      });
    } catch { /* conversations keep their other views */ }
    try {
      // The 特点卡片 view joins 对话 / 轨迹 / 统计 only while a Deep PTC conversation is on screen and
      // project cards are on; other conversations still read the cards in their prompt.
      ctx.inject?.(['remote', 'remote.commands'], child => {
        child.effect(() => {
          let dispose;
          const sync = () => {
            const wanted = SESSIONS.current()?.preset === 'deep-ptc' && formValue(form, 'projectCards') !== false;
            if (wanted && dispose === undefined) {
              dispose = child.slots.inject('conversation.view', () => child.slots.register({
                name: 'conversation.view', id: 'deep-ptc-project', order: 50, locale: 'deep-ptc', label: () => t('projectTab'),
                inject: sessionId => ({ sessionId, run: payload => runProjectCommand(child, sessionId, payload), reply: text => sendReply(child, sessionId, text) }),
              }, props => h(LocalizedSlot, { ...props, component: ProjectView })));
            } else if (!wanted && dispose !== undefined) { const stop = dispose; dispose = undefined; stop?.(); }
          };
          sync();
          SESSIONS.subs.add(sync);
          const unsubscribe = form?.subscribe?.(sync);
          return () => { SESSIONS.subs.delete(sync); unsubscribe?.(); dispose?.(); dispose = undefined; };
        }, `${PLUGIN}: project cards view`);
      });
    } catch { /* conversations keep their other views */ }
    // Each conversation header reports which session is on screen and whether it works.
    optional(ctx.slots, { name: 'conversation.session.header.actions', id: 'deep-ptc-session', order: 31 },
      props => h(Boundary, null, h(SessionBridge, props)));
    ctx.inject?.(['sidebarRight'], child => {
      const mounted = child.sidebarRight?.mounted;
      const slots = child.slots;
      if (!mounted || !slots?.entries || !slots.subscribe) return;
      optional(slots, { name: 'conversation.session.panel.section', id: 'deep-ptc-cast', order: 4,
        locale: 'deep-ptc', label: () => t('castTitle') },
        props => h(Boundary, null, h(LocalizedSlot, { ...props, mounted, slots, component: CastPanel })));
    });
    try {
      ctx.inject?.(['remote', 'remote.commands'], child => {
        // RC's Session panel supplies its own session hooks, including in the narrow overlay.
        child.effect(() => {
          const run = (id, input) => child.remote.commands.execute(id, '/deep-ptc-group ' + JSON.stringify({ ...input, sessionId:id }), []);
          HOST.runModels = run;
          return () => { if (HOST.runModels === run) delete HOST.runModels; };
        });
        optional(child.slots, { name:'conversation.session.panel.section', id:'deep-ptc-models', order:3,
          locale:'deep-ptc', label:()=>t('groupTitle') },
          props => h(Boundary,null,h(LocalizedSlot,{ ...props, form, component:ModelPanel })));
        optional(child.slots, { name: 'conversation.session.panel.section', id: 'deep-ptc', order: 5,
          locale: 'deep-ptc', label: () => t('sideTitle'), inject: sessionTools(child) },
          props => h(Boundary, null, h(LocalizedSlot, { ...props, form, component: SessionPanelSection })));
        // The capsule renders in the composer's own dock, in the page flow.
        optional(child.slots, { name: 'conversation.composer.dock', id: 'deep-ptc-side', order: 89, locale: 'deep-ptc', inject: sessionTools(child) },
          props => h(LocalizedSlot, { ...props, form, component: DockHost }));
        // The compact capsule joins the host's tool row, so a one-row composer keeps one row.
        optional(child.slots, { name: 'conversation.input.right', id: 'deep-ptc-capsule', order: 80, locale: 'deep-ptc' },
          props => h(LocalizedSlot, { ...props, form, component: ToolbarHost }));
      });
    } catch { /* the composer stays usable when this slot cannot register */ }
    try {
      // The tab holds a button that opens the panel. It is listed on the sidebar's new-tab guide only
      // while the capsule is hidden, as the way back to the panel; saved tabs open in any placement.
      ctx.inject?.(['remote', 'remote.commands', 'sidebarRightTabs'], child => {
        child.effect(() => {
          let hidden;
          let dispose;
          const register = () => {
            const next = !BETTER.service && (PANEL.placement === 'hidden' || PANEL.location === 'sidebar');
            if (next === hidden) return;
            hidden = next;
            dispose?.();
            dispose = child.sidebarRightTabs.register({
              id: PLUGIN, kind: TAB_KIND, title: () => t('sideTitle'),
              guide: hidden ? [{ id: TAB_KIND, order: 60, title: () => t('sideTitle'), description: () => t('sideGuide') }] : [],
            });
          };
          register();
          const unsubscribe = PANEL.subscribe(register);
          return () => { unsubscribe(); dispose?.(); };
        }, `${PLUGIN}: sidebar tab type`);
        child.slots.inject('sidebar.right.pane.tab', () => child.slots.register({
          name: 'sidebar.right.pane.tab', key: PLUGIN, locale: 'deep-ptc', inject: sessionTools(child),
        }, props => h(LocalizedSlot, { ...props, form, component: TabHost })));
        child.slots.inject('sidebar.right.pane.tab.title', () => child.slots.register({
          name: 'sidebar.right.pane.tab.title', key: PLUGIN,
        }, props => h(LocalizedSlot, { ...props, component: TabTitle })));
      });
    } catch { /* without a right sidebar the capsule opens the panel in place */ }
    try {
      // With dsh-better-sidebar the panel is one of its pages (right sidebar or bottom workbench).
      ctx.inject?.(['betterSidebar'], child => {
        child.effect(() => {
          const service = child.betterSidebar ?? child.get?.('betterSidebar');
          if (typeof service?.registerTab !== 'function') return () => {};
          const dispose = service.registerTab({
            id: BETTER_TAB, title: () => t('sideTitle'), description: () => t('sideGuide'), order: 60, single: true,
            component: ({ scope }) => h(Boundary, null, h(LocalizedSlot, { component: SidebarPanel, sessionId: scope?.sessionId, form })),
          });
          BETTER.service = service;
          PANEL.emit();
          return () => {
            if (BETTER.service === service) { BETTER.service = undefined; PANEL.emit(); }
            dispose?.();
          };
        }, `${PLUGIN}: better sidebar tab type`);
      });
    } catch { /* the host's own sidebar tab stays */ }
  }
  return { apply, inject };
} });
