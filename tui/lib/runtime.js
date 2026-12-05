// The terminal side's runtime: read the shared Deep PTC projections for the active session, call the
// shared host commands, and report card delivery exactly as the web view does.
//
// Everything here runs in the TUI host process; the TUI plugin is the terminal face of the same
// kernel the normal package installs. Nothing is written to the session log from here.

import { cardWaitBridge } from 'dsh-deep-ptc-mode/card-wait';
import { composeView, KEYS, SECTION_LABEL } from './views.js';

const REFRESH_MS = 40;
const VIEWING_MS = 30_000;

/** The projection values the panels and dialogs read. */
const KEYSET = new Set(Object.values(KEYS));

function readValues(registry, session) {
  if (registry === undefined || session === undefined) return {};
  try {
    if (typeof registry.snapshot === 'function') {
      const snapshot = registry.snapshot(session, KEYSET);
      return snapshot?.values ?? {};
    }
  } catch { /* fall through to the per-key read */ }
  const values = {};
  for (const key of KEYSET) {
    try { values[key] = registry.stateOf?.(session, key); } catch { /* unreadable key */ }
  }
  return values;
}

/**
 * @param ctx - the TUI plugin context (host services composed beneath it).
 * @param options - toast and pump hooks: toast shows a transient line, pump starts the dialogs.
 */
export function createRuntime(ctx, options = {}) {
  let active = '';
  let view;
  let sceneOpen = false;
  let snapshot = { sessionId: '', view: undefined, version: 0 };
  let uiCtx;
  let version = 0;
  let timer;
  let viewingTimer;
  let disposed = false;
  const listeners = new Set();
  const hooks = { pump: undefined, review: undefined, change: undefined, project: undefined, card: undefined };

  const notify = () => { for (const listener of listeners) { try { listener(); } catch { /* one panel's crash */ } } };
  const registry = () => { try { return ctx.get('sessionProjections', false); } catch { return undefined; } };
  const sessionOf = id => {
    if (!id) return undefined;
    try { const agent = ctx.get('agents', false)?.get?.(id); if (agent?.session) return agent.session; } catch { /* no registry */ }
    try { return ctx.get('sessions', false)?.get?.(id); } catch { return undefined; }
  };
  const uiContext = () => uiCtx ?? ctx;
  const toast = message => { try { return uiContext().get('tuiToast', false)?.show?.(String(message)) === true; } catch { return false; } };
  const receipt = key => { try { return cardWaitBridge.received?.(active, key) === true; } catch { return false; } };
  const markViewing = () => { try { if (active) cardWaitBridge.viewing?.(active); } catch { /* no ledger */ } };

  function publish() {
    snapshot = { sessionId: active, view, version };
    notify();
  }

  function refresh() {
    if (disposed) return;
    const session = sessionOf(active);
    view = composeView(readValues(registry(), session), active);
    version += 1;
    publish();
    hooks.pump?.();
  }

  function schedule() {
    if (disposed || timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; refresh(); }, REFRESH_MS);
    timer.unref?.();
  }

  function startViewing() {
    if (viewingTimer !== undefined) clearInterval(viewingTimer);
    viewingTimer = setInterval(markViewing, VIEWING_MS);
    viewingTimer.unref?.();
  }

  ctx.on?.('session/event', session => { if (session?.id === active) schedule(); });
  ctx.on?.('session/disposed', session => { if (session?.id === active) { active = ''; view = undefined; schedule(); } });
  try {
    const feed = registry()?.onChanged?.(() => schedule());
    ctx.effect?.(() => () => feed?.());
  } catch { /* an older registry without a change feed */ }

  const api = {
    get view() { return view; },
    get active() { return active; },
    get version() { return version; },
    get sceneOpen() { return sceneOpen; },
    setSceneOpen(open) { sceneOpen = open === true; if (!sceneOpen) schedule(); },
    snapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setActive(sessionId) {
      if (disposed) return;
      const next = typeof sessionId === 'string' ? sessionId : '';
      if (next !== active) {
        active = next; view = undefined; version += 1;
        snapshot = { sessionId: active, view, version };
        markViewing(); startViewing(); notify();
      }
      schedule();
    },
    refresh,
    schedule,
    receipt,
    toast,
    openScene(id) { try { return uiContext().get('tuiScenes', false)?.open?.(id) === true; } catch { return false; } },
    setUiContext(context) { uiCtx = context; },
    async action(command, payload) {
      const agent = (() => { try { return ctx.get('agents', false)?.get?.(active); } catch { return undefined; } })();
      if (agent === undefined) { toast('Deep PTC：当前会话不可用'); return undefined; }
      const commands = (() => { try { return ctx.get('commands', false); } catch { return undefined; } })();
      if (typeof commands?.execute !== 'function') { toast('Deep PTC：命令服务不可用'); return undefined; }
      try {
        const execution = await commands.execute(agent, '/' + command + ' ' + JSON.stringify(payload), [], new AbortController().signal);
        return execution?.result;
      } catch (error) {
        toast('Deep PTC：' + (error?.message ?? String(error)));
        return undefined;
      } finally { schedule(); }
    },
    bindDialogs(handlers) { Object.assign(hooks, handlers); },
    hooks,
    sectionLabel: section => SECTION_LABEL[section] ?? section,
    dispose() {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      if (viewingTimer !== undefined) clearInterval(viewingTimer);
      listeners.clear();
    },
  };
  return api;
}
