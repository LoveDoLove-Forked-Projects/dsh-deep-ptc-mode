import { groupCliNames } from './group-members.js';
import { createGroupStore } from './group-store.js';
import { createCardDrafts } from './card-drafts.js';
import { createGroupCards } from './group-cards.js';
import { createGroupHeader } from './group-header.js';
import { createTeamView } from './team-view.js';

// Deep Group web UI:
//   - DeepGroupHeaderButton: manage detected CLIs and review cross-agent cards.
//   - GroupChatView: chat with an awakened CLI, including live replies and inline cards.

export function createGroupUi({ React, h, ReactDOM, tf, projectionValue, useFeatures, openTab, drafts = createCardDrafts({ React }) }) {
  const GROUP_COMMAND = 'deep-ptc-group';
  const cliNames = groupCliNames();
  const CLI_IDS = Object.keys(cliNames);
  const DEFAULT_PERMISSION_ID = { codex: 'auto-review', claude: 'auto', antigravity: 'auto', opencode: 'plan' };

  const MEMBER_TAB_KEY = { codex: 'groupTabCodex', claude: 'groupTabClaude', antigravity: 'groupTabAntigravity', opencode: 'groupTabOpenCode' };
  const MEMBER_NAME = { dsh: 'Deep PTC (DSH)', ...cliNames, user: 'You', all: 'All' };

  const PERMISSION_LABEL_KEYS = {
    build: 'groupPerm_build',
    'auto-review': 'groupPerm_autoReview',
    auto: 'groupPerm_autoReview',
    'workspace-write': 'groupPerm_workspaceWrite',
    'read-only': 'groupPerm_readOnly',
    'read-only-silent': 'groupPerm_readOnlySilent',
    never: 'groupPerm_never',
    'sandbox-auto': 'groupPerm_sandboxAuto',
    'accept-edits': 'groupPerm_acceptEdits',
    acceptEdits: 'groupPerm_acceptEdits',
    plan: 'groupPerm_plan',
    dontAsk: 'groupPerm_dontAsk',
    'danger-full-access': 'groupPerm_fullAccess',
    bypassPermissions: 'groupPerm_fullAccess',
  };

  const PERMISSION_DESC_KEYS = {
    build: 'groupPermDesc_build',
    'auto-review': 'groupPermDesc_autoReview',
    auto: 'groupPermDesc_autoReview',
    'workspace-write': 'groupPermDesc_workspaceWrite',
    'read-only': 'groupPermDesc_readOnly',
    never: 'groupPermDesc_never',
    'sandbox-auto': 'groupPermDesc_sandboxAuto',
    'accept-edits': 'groupPermDesc_acceptEdits',
    acceptEdits: 'groupPermDesc_acceptEdits',
    plan: 'groupPermDesc_plan',
    dontAsk: 'groupPermDesc_dontAsk',
    'danger-full-access': 'groupPermDesc_fullAccess',
    bypassPermissions: 'groupPermDesc_fullAccess',
  };

  const { STORE, useGroupState, useMemberCatalog, postAction, fetchClis, fetchState } = createGroupStore({
    React, projectionValue, CLI_IDS,
  });
  const { GroupCardItem, memberName } = createGroupCards({
    React, h, tf, MEMBER_NAME, postAction, drafts,
  });
  const { DeepGroupHeaderButton } = createGroupHeader({
    React, h, ReactDOM, tf, projectionValue, useFeatures, openTab, CLI_IDS, MEMBER_NAME, MEMBER_TAB_KEY,
    memberName, GroupCardItem, useGroupState, fetchClis, fetchState, postAction,
  });

  const ShieldIcon = ({ size = 14 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M8 1.6 2.8 3.7v4.1c0 3.3 2.2 5.8 5.2 6.7 3-0.9 5.2-3.4 5.2-6.7V3.7L8 1.6Z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
    h('path', { d: 'm5.7 8.1 1.6 1.6 3.1-3.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }));

  const ModelSparkIcon = ({ size = 14 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M8 1.8 9.6 6.4 14.2 8 9.6 9.6 8 14.2 6.4 9.6 1.8 8 6.4 6.4 8 1.8Z', stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round' }));

  const FolderMiniIcon = ({ size = 12 }) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M2 4.3c0-.7.6-1.3 1.3-1.3h3l1.4 1.5h5c.7 0 1.3.6 1.3 1.3v5.9c0 .7-.6 1.3-1.3 1.3H3.3c-.7 0-1.3-.6-1.3-1.3V4.3Z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }));

  const ChevronDownIcon = ({ size = 12 }) => h('svg', { className: 'dpt-dg-picker-chev', width: size, height: size, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'm3.3 5.2 3.7 3.7 3.7-3.7', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round' }));

  function workspaceFolderName(workspacePath) {
    if (typeof workspacePath !== 'string' || !workspacePath.trim()) return '';
    const trimmed = workspacePath.trim().replace(/[\\/]+$/u, '');
    const parts = trimmed.split(/[\\/]/u).filter(Boolean);
    return parts.at(-1) || trimmed;
  }

  function permissionLabelOf(option, t, member) {
    if (!option) return t('groupPerm_autoReview');
    if (member === 'opencode' && option.id === 'plan') return t('groupPerm_openCodePlan');
    const key = PERMISSION_LABEL_KEYS[option.id];
    return key ? t(key) : (option.name || option.id);
  }

  function permissionDescOf(option, t, member) {
    if (!option) return '';
    if (member === 'opencode' && option.id === 'plan') return t('groupPermDesc_openCodePlan');
    const key = PERMISSION_DESC_KEYS[option.id];
    return key ? t(key) : (option.description || '');
  }

  function resolveUiSettings(member, memberState, catalog, t) {
    const models = Array.isArray(catalog?.models) ? catalog.models : [];
    const strict = member === 'opencode';
    const unavailable = strict && (!models.length || !catalog?.permissions?.length || catalog.available === false);
    const defPerm = (typeof catalog?.defaultPermission === 'string' && catalog.defaultPermission)
      ? catalog.defaultPermission
      : (DEFAULT_PERMISSION_ID[member] ?? 'auto');
    const permissions = catalog?.permissionBlocked || unavailable
      ? [{ id: '', name: t('groupPermUnavailable') }]
      : Array.isArray(catalog?.permissions) && catalog.permissions.length
      ? catalog.permissions
      : [{ id: defPerm }];

    // Never silently move a saved OpenCode session to a different provider or from Plan to Build.
    const savedModel = models.find(item => item.id === memberState.model);
    const missingModel = strict && !!memberState.model && !savedModel;
    const modelEntry = missingModel ? undefined : savedModel ?? models.find(item => item.id === catalog?.defaultModel) ?? models[0];
    const model = modelEntry?.id || memberState.model || catalog?.defaultModel || '';
    const efforts = modelEntry?.efforts ?? [];
    const effortEntry = efforts.find(item => item.id === memberState.effort)
      ?? efforts.find(item => item.id === modelEntry?.defaultEffort)
      ?? efforts.find(item => item.id === catalog?.defaultEffort)
      ?? efforts[0];
    const effort = effortEntry?.id || (modelEntry ? '' : memberState.effort || catalog?.defaultEffort || '');
    const savedPermission = permissions.find(item => item.id === memberState.permission);
    const missingPermission = strict && !!memberState.permission && !savedPermission;
    const permissionEntry = missingPermission ? { id: memberState.permission }
      : savedPermission ?? permissions.find(item => item.id === defPerm) ?? permissions[0];
    const permission = permissionEntry.id;

    return {
      unavailable, missingModel, missingPermission,
      models,
      model,
      modelEntry,
      modelLabel: modelEntry?.name || model || '',
      efforts,
      effort,
      effortEntry,
      effortLabel: effortEntry?.name || effort || '',
      permissions,
      defaultPermission: defPerm,
      permission,
      permissionEntry,
      permissionLabel: catalog?.permissionBlocked && !missingPermission ? t('groupPermUnavailable') : permissionLabelOf(permissionEntry, t, member),
    };
  }

  // Dedicated chat view for an awakened CLI.
  function GroupChatView({ member, sessionId, useProjection, t, taskDock }) {
    const { state } = useGroupState(sessionId, useProjection);
    return h(MemberConversation, { key: JSON.stringify([sessionId, member, state.contextEpoch ?? 0, state.members?.[member]?.generation]),
      state, member, sessionId, useProjection, t, taskDock });
  }

  function MemberConversation({ state, member, sessionId, useProjection, t, taskDock }) {
    const thread = [member, state.contextEpoch ?? 0, state.members?.[member]?.generation ?? 0];
    const [draft, setDraft] = drafts.useField(drafts.key(sessionId, 'group-message', ...thread), 'text', '');
    const [sending, setSending] = React.useState(false);
    const [approvedVersion, continueTask] = React.useState(null);
    const [configuring, setConfiguring] = React.useState(false);
    const [partial, setPartial] = React.useState(null);
    const [error, setError] = React.useState('');
    const composeKey = drafts.key(sessionId, 'group-compose', ...thread);
    const posting = drafts.usePending(composeKey);
    const [cardFormOpen, setCardFormOpen] = drafts.useField(composeKey, 'open', false);
    const [cardKind, setCardKind] = drafts.useField(composeKey, 'kind', 'reminder');
    const [cardTo, setCardTo] = drafts.useField(composeKey, 'to', 'dsh');
    const [cardTitle, setCardTitle] = drafts.useField(composeKey, 'title', '');
    const [cardSummary, setCardSummary] = drafts.useField(composeKey, 'summary', '');
    const [openMenu, setOpenMenu] = React.useState(''); // '' | 'perm' | 'model'
    const [menuStyle, setMenuStyle] = React.useState(undefined);
    const listRef = React.useRef(null);
    const permBtnRef = React.useRef(null);
    const modelBtnRef = React.useRef(null);
    const menuRef = React.useRef(null);

    const wsInfo = state.workspaceInfo;
    const localBlocked = wsInfo?.localAvailable === false;
    const isPaused = state.execution?.state === 'paused' || state.execution?.state === 'unavailable';
    const memberState = state.members?.[member] ?? { id: member, awake: false, status: 'sleeping' };
    const { catalog, loadingCatalog, reloadCatalog } = useMemberCatalog(sessionId, member, state.workspace, wsInfo, memberState.model);
    const pending = partial && partial.catalog === catalog && partial.model === memberState.model && partial.permission === memberState.permission
      ? partial.patch : null;
    const uiSettings = resolveUiSettings(member, pending ? { ...memberState, ...pending } : memberState, catalog, t);
    const settingsDisabled = configuring || loadingCatalog || uiSettings.unavailable || catalog?.permissionBlocked === true;
    const missing = [uiSettings.missingModel && uiSettings.model, uiSettings.missingPermission && uiSettings.permissionLabel].filter(Boolean);
    const mcp = member === 'codex' ? memberState.mcpStatus : undefined;
    const mcpLabel = { starting: 'groupMcpStarting', ready: 'groupMcpSynced', failed: 'groupMcpFailed',
      denied: 'groupMcpDenied', callFailed: 'groupMcpCallFailed' }[mcp];
    const messages = Array.isArray(state.threads?.[member]) ? state.threads[member] : [];
    const cardsById = new Map((state.cards ?? []).map(c => [c.id, c]));
    const stream = state.streams?.[member];
    const running = memberState.status === 'running' || memberState.processRunning === true || Boolean(stream) || sending;
    const steering = member === 'codex' && Boolean(stream?.id);
    const activeVersion = state.team?.task?.status === 'confirmed' && state.team?.execution?.state === 'ready' ? state.team.task.version : null;
    React.useEffect(() => { continueTask(null); }, [sessionId, member, activeVersion]);
    const canSend = !localBlocked && !sending && !isPaused && (steering || (!running && !settingsDisabled && !missing.length));
    const workspacePath = typeof state.workspace === 'string' ? state.workspace : '';
    const workspaceName = workspaceFolderName(workspacePath);

    React.useEffect(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [messages.length, stream?.text?.length]);

    React.useEffect(() => {
      if (!openMenu) return undefined;
      const updatePos = () => {
        if (typeof window === 'undefined') return;
        const btn = openMenu === 'perm' ? permBtnRef.current : modelBtnRef.current;
        const rect = btn?.getBoundingClientRect?.();
        if (!rect) return;
        const width = Math.min(window.innerWidth - 24, openMenu === 'perm' ? 320 : 340);
        const bottom = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
        const rawLeft = openMenu === 'perm' ? rect.left : rect.right - width;
        const left = Math.max(12, Math.min(window.innerWidth - width - 12, Math.round(rawLeft)));
        setMenuStyle({ position: 'fixed', bottom: `${bottom}px`, left: `${left}px`, width: `${width}px` });
      };
      updatePos();
      if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
      const onDocClick = event => {
        const target = event.target;
        if (permBtnRef.current?.contains?.(target) || modelBtnRef.current?.contains?.(target) || menuRef.current?.contains?.(target)) return;
        setOpenMenu('');
      };
      const onKey = event => { if (event.key === 'Escape') setOpenMenu(''); };
      window.addEventListener('resize', updatePos);
      document.addEventListener('mousedown', onDocClick);
      document.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('resize', updatePos);
        document.removeEventListener('mousedown', onDocClick);
        document.removeEventListener('keydown', onKey);
      };
    }, [openMenu]);

    async function applyConfig(patch, closeAfter = true) {
      if (settingsDisabled) return;
      setError('');
      // If both choices expired, collect both explicit replacements before saving either.
      const needsModel = uiSettings.missingModel && !patch.model;
      if (needsModel || (uiSettings.missingPermission && !patch.permission)) {
        setPartial({ catalog, model: memberState.model, permission: memberState.permission, patch: { ...pending, ...patch } });
        setOpenMenu(needsModel ? 'model' : 'perm');
        return;
      }
      setConfiguring(true);
      try {
        await postAction(sessionId, {
          op: 'configure',
          member,
          model: patch.model ?? uiSettings.model,
          effort: patch.effort ?? uiSettings.effort,
          permission: patch.permission ?? uiSettings.permission,
        });
        setPartial(null);
        if (closeAfter) setOpenMenu('');
      } catch (err) {
        setError(String(err?.message ?? err));
      } finally {
        setConfiguring(false);
      }
    }

    async function send() {
      const text = draft.trim();
      if (!text || !canSend) return;
      setError('');
      setSending(true);
      continueTask(null);
      setDraft('');
      try {
        await postAction(sessionId, steering ? {
          op: 'steer', member, text, streamId: stream.id,
        } : {
          op: 'send',
          member,
          text,
          ...(activeVersion && approvedVersion === activeVersion ? { taskVersion: activeVersion } : {}),
          model: uiSettings.model,
          effort: uiSettings.effort,
          permission: uiSettings.permission,
        });
      } catch (err) {
        setDraft(current => current ? draft + '\n' + current : draft);
        setError(String(err?.message ?? err));
      } finally {
        setSending(false);
      }
    }

    async function stop() {
      try { await postAction(sessionId, { op: 'interrupt', member }); }
      catch (err) { setError(String(err?.message ?? err)); }
    }

    async function clear() {
      setError('');
      try { await postAction(sessionId, { op: 'clear', member }); }
      catch (err) { setError(String(err?.message ?? err)); }
    }

    async function sleep() {
      setError('');
      try {
        await postAction(sessionId, { op: 'sleep', member });
        await openTab(sessionId, (_tab, idx) => idx === 0);
      } catch (err) { setError(String(err?.message ?? err)); }
    }

    async function submitCard(event) {
      event.preventDefault();
      if (!cardTitle.trim() || !drafts.begin(composeKey)) return;
      setError('');
      try {
        if (cardKind === 'task_delegation') {
          await postAction(sessionId, {
            op: 'delegate',
            from: member,
            to: cardTo,
            title: cardTitle.trim(),
            goals: [cardSummary.trim() || cardTitle.trim()],
            summary: cardSummary.trim(),
          });
        } else {
          await postAction(sessionId, {
            op: 'send_card',
            from: member,
            to: cardTo,
            kind: cardKind,
            title: cardTitle.trim(),
            summary: cardSummary.trim(),
          });
        }
        drafts.clear(composeKey);
      } catch (err) {
        setError(String(err?.message ?? err));
      } finally { drafts.release(composeKey); }
    }

    const peerTargets = ['dsh', ...CLI_IDS.filter(id => id !== member && state.members?.[id]?.awake), 'all'];
    const displayModelLabel = uiSettings.modelLabel || (loadingCatalog ? t('groupModelLoading') : t('groupModelFallback'));
    const portalOrInline = node => (node && typeof document !== 'undefined' && typeof ReactDOM?.createPortal === 'function')
      ? ReactDOM.createPortal(node, document.body)
      : node;

    const permMenu = openMenu === 'perm' ? h('div', {
      ref: menuRef,
      className: 'dpt-dg-menu',
      'data-plugin': 'dsh-deep-ptc-mode',
      role: 'menu',
      'aria-label': t('groupPermMenuTitle'),
      'data-dpt-group-perm-menu': member,
      style: menuStyle,
    },
    h('div', { className: 'dpt-dg-menu-head' },
      h('span', null, t('groupPermMenuTitle')),
      h('button', { type: 'button', className: 'dpt-link', disabled: loadingCatalog || configuring, onClick: () => { void reloadCatalog(); } },
        loadingCatalog ? t('groupRefreshing') : t('projectRefresh'))),
    h('div', { className: 'dpt-dg-menu-list' },
      ...uiSettings.permissions.map(opt => {
        const checked = opt.id === uiSettings.permission;
        const label = permissionLabelOf(opt, t, member);
        const desc = permissionDescOf(opt, t, member);
        return h('button', {
          key: opt.id,
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': checked,
          className: 'dpt-dg-menu-opt',
          'data-danger': opt.dangerous ? '' : undefined,
          disabled: settingsDisabled,
          onClick: () => { void applyConfig({ permission: opt.id }, true); },
        },
        h('span', { className: 'dpt-dg-menu-opt-body' },
          h('span', { className: 'dpt-dg-menu-opt-title' },
            h('span', null, label),
            opt.id === uiSettings.defaultPermission ? h('span', { className: 'dpt-dg-pill' }, t('groupPermDefaultTag')) : null),
          desc ? h('span', { className: 'dpt-dg-menu-opt-desc' }, desc) : null),
        h('span', { className: 'dpt-dg-menu-check' }, checked ? '✓' : ''));
      }))) : null;

    const modelMenu = openMenu === 'model' ? h('div', {
      ref: menuRef,
      className: 'dpt-dg-menu',
      'data-plugin': 'dsh-deep-ptc-mode',
      role: 'menu',
      'aria-label': t('groupModelMenuTitle'),
      'data-dpt-group-model-menu': member,
      style: menuStyle,
    },
    h('div', { className: 'dpt-dg-menu-head' },
      h('span', null, t('groupModelMenuTitle')),
      h('button', { type: 'button', className: 'dpt-link', disabled: loadingCatalog || configuring, onClick: () => { void reloadCatalog(); } },
        loadingCatalog ? t('groupRefreshing') : t('projectRefresh'))),
    h('div', { className: 'dpt-dg-menu-sec' }, t('groupModelSection')),
    uiSettings.models.length > 0
      ? h('div', { className: 'dpt-dg-menu-list' },
        ...uiSettings.models.map(item => {
          const checked = item.id === uiSettings.model;
          const nextEffort = Array.isArray(item.efforts) && item.efforts.length > 0
            ? (item.efforts.some(e => e.id === uiSettings.effort) ? uiSettings.effort : (item.defaultEffort || item.efforts[0].id))
            : '';
          return h('button', {
            key: item.id,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': checked,
            className: 'dpt-dg-menu-opt',
            disabled: settingsDisabled,
            onClick: () => {
              const hasEfforts = Array.isArray(item.efforts) && item.efforts.length > 0;
              void applyConfig({ model: item.id, effort: nextEffort }, !hasEfforts && item.effortsKnown !== false);
            },
          },
          h('span', { className: 'dpt-dg-menu-opt-body' },
            h('span', { className: 'dpt-dg-menu-opt-title' }, item.name),
            item.description ? h('span', { className: 'dpt-dg-menu-opt-desc' }, item.description) : null),
          h('span', { className: 'dpt-dg-menu-check' }, checked ? '✓' : ''));
        }))
      : h('div', { className: 'dpt-dg-menu-note' }, loadingCatalog ? t('groupModelLoading') : (catalog?.error || t('groupModelEmpty'))),
    h('div', { className: 'dpt-dg-effort-box' },
      h('div', { className: 'dpt-dg-menu-sec' }, t('groupEffortSection')),
      uiSettings.efforts.length > 0
        ? h('div', { className: 'dpt-dg-effort-grid' },
          ...uiSettings.efforts.map(eff => {
            const checked = eff.id === uiSettings.effort;
            return h('button', {
              key: eff.id,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': checked,
              className: 'dpt-dg-effort-pill',
              title: eff.description || eff.name,
              disabled: settingsDisabled,
              onClick: () => { void applyConfig({ model: uiSettings.model, effort: eff.id }, true); },
            }, eff.name);
          }))
        : h('div', { className: 'dpt-dg-menu-note' }, t(loadingCatalog ? 'groupModelLoading' : 'groupNoEffort')))) : null;

    return h('div', { className: 'dpt-dg-chat', 'data-dpt-group-chat': member },
      h('header', { className: 'dpt-dg-chat-head' },
        h('div', { className: 'dpt-dg-chat-ident' },
          h('span', { className: 'dpt-agent-dot', 'data-state': running ? 'running' : memberState.status === 'error' ? 'failed' : 'completed' }),
          h('strong', null, MEMBER_NAME[member] ?? member),
          mcpLabel ? h('span', { className: 'dpt-dg-pill', role: 'status', 'data-dpt-mcp': mcp }, t(mcpLabel)) : null,
          workspaceName
            ? h('span', {
              className: 'dpt-dg-ws-pill',
              'data-dpt-group-workspace': workspacePath,
              title: tf(t, 'groupWorkspaceBoundHint', { path: workspacePath }),
            }, h(FolderMiniIcon, null), h('span', null, tf(t, 'groupWorkspaceBadge', { name: workspaceName })))
            : null,
          memberState.nativeSessionId
            ? h('span', { className: 'dpt-dg-session-tag', title: memberState.nativeSessionId }, `#${memberState.nativeSessionId.slice(0, 8)}`)
            : null),
        h('div', { className: 'dpt-dg-chat-tools' },
          h('button', { type: 'button', className: 'dpt-btn', onClick: () => setCardFormOpen(v => !v) }, t('groupComposeCard')),
          h('button', { type: 'button', className: 'dpt-btn', disabled: running, onClick: () => { void clear(); } }, t('groupClear')),
          h('button', { type: 'button', className: 'dpt-btn', onClick: () => { void sleep(); } }, t('groupSleep')))),

      h(Leadership, { key: member + sessionId, team: state?.team, member, sessionId, t }),
      taskDock?.({ sessionId, useProjection, t }),
      !running && (mcp === 'failed' || mcp === 'denied' || mcp === 'callFailed')
        ? h('div', { className: 'dpt-dg-banner', role: 'status' },
          t(mcp === 'failed' ? 'groupMcpReconnect' : mcp === 'denied' ? 'groupMcpDeniedHint' : 'groupMcpCallHint')) : null,
      localBlocked ? h('div', { className: 'dpt-dg-banner', role: 'status', 'data-dpt-group-remote-banner': '' },
        wsInfo.kind === 'remote' ? tf(t, 'groupRemoteBlocked', { host: wsInfo.host || 'remote' }) : (wsInfo.reason || t('groupWorkspaceUnknown'))) : null,
      isPaused ? h('div', { className: 'dpt-dg-banner', role: 'status', 'data-dpt-group-paused-banner': '' },
        [state.execution?.reason ? `${t('groupPausedNotice')} (${state.execution.reason})` : t('groupPausedNotice'),
          memberState.processRunning ? t('groupProcessStillRunning') : ''].filter(Boolean).join(' · ')) : null,

      cardFormOpen ? h('form', { className: 'dpt-dg-card-composer', onSubmit: submitCard },
        h('div', { className: 'dpt-dg-card-composer-row' },
          h('select', { className: 'dpt-sound-select', value: cardKind, onChange: e => setCardKind(e.target.value) },
            h('option', { value: 'reminder' }, t('groupKindReminder')),
            h('option', { value: 'bug_report' }, t('groupKindBug')),
            h('option', { value: 'handoff' }, t('groupKindHandoff')),
            h('option', { value: 'task_delegation' }, t('groupKindDelegation'))),
          h('select', { className: 'dpt-sound-select', value: cardTo, onChange: e => setCardTo(e.target.value) },
            ...peerTargets.filter(id => !(cardKind === 'task_delegation' && id === 'all')).map(id =>
              h('option', { key: id, value: id }, memberName(id, t))))),
        h('input', { className: 'dpt-dg-input', value: cardTitle, required: true, placeholder: t('groupCardTitlePlaceholder'), onChange: e => setCardTitle(e.target.value) }),
        h('textarea', { className: 'dpt-dg-textarea', rows: 2, value: cardSummary, placeholder: t('groupCardBodyPlaceholder'), onChange: e => setCardSummary(e.target.value) }),
        h('div', { className: 'dpt-dg-actions' },
          h('button', { type: 'submit', className: 'dpt-btn dpt-btn-primary', disabled:posting }, t('projectSend')),
          h('button', { type: 'button', className: 'dpt-btn', disabled:posting, onClick: () => drafts.clear(composeKey) }, t('projectCancel')))) : null,

      h('div', { ref: listRef, className: 'dpt-dg-messages' },
        h('div', { className: 'dpt-dg-thread' },
          messages.length === 0 && !stream
            ? h('div', { className: 'dpt-dg-empty' },
              h('strong', null, tf(t, 'groupEmptyTitle', { name: MEMBER_NAME[member] ?? member })),
              h('p', null, t('groupEmptyHint')))
            : null,
          ...messages.map(msg => {
            if (msg.role === 'card') {
              const card = cardsById.get(msg.cardId);
              if (!card) return null;
              return h('div', { key: msg.id, className: 'dpt-dg-msg-card' },
                h(GroupCardItem, { card, sessionId, onBusyError: setError, t }));
            }
            return h('div', { key: msg.id, className: 'dpt-dg-msg', 'data-role': msg.role },
              h('div', { className: 'dpt-dg-msg-meta' },
                h('span', null, msg.role === 'user' ? t('projectYou') : (MEMBER_NAME[member] ?? member)),
                Array.isArray(msg.tools) && msg.tools.length
                  ? h('span', { className: 'dpt-dg-tools-used' }, msg.tools.slice(-4).join(' · '))
                  : null),
              h('div', { className: 'dpt-dg-msg-body' }, msg.text));
          }),
          stream ? h('div', { className: 'dpt-dg-msg', 'data-role': 'assistant', 'data-streaming': '' },
            h('div', { className: 'dpt-dg-msg-meta' },
              h('span', null, MEMBER_NAME[member] ?? member),
              h('span', { className: 'dpt-dg-streaming-tag' }, t('agentRunning')),
              Array.isArray(stream.tools) && stream.tools.length
                ? h('span', { className: 'dpt-dg-tools-used' }, stream.tools.slice(-4).join(' · '))
                : null),
            h('div', { className: 'dpt-dg-msg-body' }, stream.text || '…')) : null)),

      error || memberState.lastError
        ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error || memberState.lastError)
        : null,
      !localBlocked && !loadingCatalog && (uiSettings.unavailable || missing.length)
        ? h('div', { className: 'dpt-dg-banner', role: 'status' }, uiSettings.unavailable
          ? t('mcFailed') : tf(t, 'groupSelectionMissing', { choices: missing.join(' · ') })) : null,

      h('div', { className: 'dpt-dg-composer-wrap' },
        h(ApprovalTray, { key:sessionId,sessionId,team:state.team,t }),
        activeVersion && !steering ? h('label', { className: 'dpt-lead-row' },
          h('input', { type: 'checkbox', checked: approvedVersion === activeVersion,
            onChange: e => continueTask(e.target.checked ? activeVersion : null) }),
          t('teamContinueTask') + ' v' + activeVersion) : null,
        h('div', { className: 'dpt-dg-composer' },
          h('textarea', {
            className: 'dpt-dg-composer-input',
            rows: 2,
            value: draft,
            placeholder: tf(t, 'groupInputPlaceholder', { name: MEMBER_NAME[member] ?? member }),
            onChange: e => setDraft(e.target.value),
            onKeyDown: e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void send();
              }
            },
          }),
          h('div', { className: 'dpt-dg-composer-bar' },
            h('div', { className: 'dpt-dg-bar-left' },
              h('div', { className: 'dpt-dg-picker-wrap' },
                h('button', {
                  ref: permBtnRef,
                  type: 'button',
                  className: 'dpt-dg-picker-btn',
                  'data-dpt-group-perm': member,
                  'data-danger': uiSettings.permissionEntry?.dangerous ? '' : undefined,
                  'aria-haspopup': 'menu',
                  'aria-expanded': openMenu === 'perm',
                  'aria-label': tf(t, 'groupPermTriggerAria', { perm: uiSettings.permissionLabel }),
                  title: permissionDescOf(uiSettings.permissionEntry, t, member) || uiSettings.permissionLabel,
                  onClick: () => setOpenMenu(cur => cur === 'perm' ? '' : 'perm'),
                },
                h(ShieldIcon, null),
                h('span', { className: 'dpt-dg-picker-label' }, uiSettings.permissionLabel),
                h(ChevronDownIcon, null)),
                portalOrInline(permMenu))),
            h('div', { className: 'dpt-dg-bar-right' },
              h('div', { className: 'dpt-dg-picker-wrap' },
                h('button', {
                  ref: modelBtnRef,
                  type: 'button',
                  className: 'dpt-dg-picker-btn',
                  'data-dpt-group-model': member,
                  'aria-haspopup': 'menu',
                  'aria-expanded': openMenu === 'model',
                  'aria-label': tf(t, 'groupModelTriggerAria', { model: uiSettings.effortLabel ? `${displayModelLabel} · ${uiSettings.effortLabel}` : displayModelLabel }),
                  title: uiSettings.effortLabel ? `${displayModelLabel} · ${uiSettings.effortLabel}` : displayModelLabel,
                  onClick: () => {
                    const next = openMenu === 'model' ? '' : 'model';
                    setOpenMenu(next);
                    if (next === 'model' && !catalog && !loadingCatalog) {
                      reloadCatalog();
                    }
                  },
                },
                h(ModelSparkIcon, null),
                h('span', { className: 'dpt-dg-picker-label' }, displayModelLabel),
                uiSettings.effortLabel ? h('span', { className: 'dpt-dg-effort-chip' }, uiSettings.effortLabel) : null,
                h(ChevronDownIcon, null)),
                portalOrInline(modelMenu)),
              running && h('button', { type: 'button', className: 'dpt-btn dpt-btn-danger dpt-dg-send-btn', onClick: () => { void stop(); } }, t('cardStopDefault')),
              (!running || steering) && h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary dpt-dg-send-btn', disabled: !canSend || !draft.trim(), onClick: () => { void send(); } }, t(steering ? 'groupSteer' : 'projectSend')))))));
  }

  const { TeamProgressView, Leadership, ApprovalTray } = createTeamView({ React, h, tf, useGroupState, MEMBER_NAME, drafts,
    acceptTeam:(sessionId,team)=>STORE.acceptTeam(sessionId,team) });

  function GroupApprovalDock({ sessionId, useProjection, form, t }) {
    const preset=projectionValue(useProjection,'agentPreset');
    const task=projectionValue(useProjection,'deepPtcTask');
    const features=useFeatures(form);
    const active=preset==='deep-ptc' && !task?.side && !task?.delegated && features.effective('deepGroup');
    const {state}=useGroupState(active ? sessionId : undefined,useProjection);
    return active && state.team ? h(ApprovalTray,{key:sessionId,sessionId,team:state.team,t}) : null;
  }

  return {
    TeamProgressView,
    GroupApprovalDock,
    GROUP_COMMAND,
    CLI_IDS,
    MEMBER_TAB_KEY,
    GROUP_STORE: STORE,
    DeepGroupHeaderButton,
    GroupChatView,
  };
}
