// Profile-level layer for Deep Group: session projection, command, peer tool, append-only context
// part, system guidance, and webServer routes.

import { gated } from '../core/gate.mjs';
import { bindRuntime, registerProjection, sessionRecords, startLayer } from '../core/layer.mjs';
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { registerPart } from '../context/context-parts.mjs';
import { isSubagentSession } from '../interaction/subagent-interaction.mjs';
import { createGroupManager } from './group-manager.mjs';
import { installGroupRoutes } from './group-routes.mjs';
import { GROUP_COMMAND, GROUP_EVENT, GROUP_KEY, blankGroup, foldGroup, groupContextText, groupView, hasGroupActivity, parseGroup } from './group-state.mjs';
import { GROUP_GUIDANCE, groupToolDefinition } from './group-tool.mjs';

export const name = 'deep-ptc-group';
export const groupRuntime = { api: undefined };

const SECTION_NAME = 'deep-ptc:group';
const SECTION_ORDER = 10199;
const STATE_ORDER = 129;

/**
 * Install the Deep Group layer at the profile root.
 * @param options - `{ enabled(), watch, routes = true }`.
 */
export function apply(ctx, options = {}) {
  const enabled = () => { try { return options.enabled?.() !== false; } catch { return true; } };
  const covered = session => !!session && !isSubagentSession(session) && isDeepPtcSession(ctx, session);

  const core = startLayer(ctx, {
    name: 'deep-ptc-group-layer',
    inject: ['commands', 'sessionProjections', 'tools'],
    apply: child => install(child, options.records ?? sessionRecords, { ...options, enabled }),
  }, 'Deep PTC: Deep Group is off (%s)');

  const prompt = startLayer(ctx, {
    name: 'deep-ptc-group-prompt',
    inject: ['systemPrompt'],
    apply: child => {
      gated(child, enabled, options.watch, () => {
        const section = child.systemPrompt.section({
          name: SECTION_NAME,
          order: SECTION_ORDER,
          interpolate: false,
          text: ({ agent }) => {
            if (!covered(agent?.session)) return '';
            const state = groupRuntime.api?.read?.(agent.session);
            return hasGroupActivity(state) ? GROUP_GUIDANCE : '';
          },
        });
        const statePart = registerPart(child, {
          name: 'deep-ptc:group-state',
          title: 'Deep Group',
          order: STATE_ORDER,
          required: true,
          interpolate: false,
          text: ({ agent }) => {
            if (!covered(agent?.session)) return '';
            const state = groupRuntime.api?.read?.(agent.session);
            return groupContextText(state);
          },
        });
        return () => { section?.(); statePart?.(); };
      }, 'Deep PTC: Deep Group prompt');
    },
  }, 'Deep PTC: Deep Group prompt unavailable (%s)');

  if (options.routes !== false) {
    ctx.inject(['webServer'], child => {
      child.effect(() => installGroupRoutes(child, {
        enabled,
        get manager() { return groupRuntime.api?.manager; },
        sessionOf: id => { try { return ctx.get?.('agents')?.get?.(id)?.session; } catch { return undefined; } },
      }), 'Deep PTC: Deep Group routes');
    });
  }

  return Promise.all([core, prompt]);
}

export async function install(ctx, records_ = sessionRecords, options = {}) {
  const enabled = options.enabled ?? (() => true);
  const appendPluginRecord = await records_();
  const schema = { parse: parseGroup };
  const projection = await registerProjection(ctx, {
    key: GROUP_KEY,
    stateVersion: 1,
    stateSchema: schema,
    init: () => blankGroup(),
    apply: foldGroup,
    wire: { viewSchema: { parse: value => value }, view: groupView, summary: false },
  });

  const store = {
    read: session => projection.stateOf(session) ?? blankGroup(),
    append: (session, record) => appendPluginRecord(session, GROUP_EVENT, record),
  };

  const manager = createGroupManager({
    ctx,
    store,
    ...(options.detect ? { detect: options.detect } : {}),
    ...(options.runnerFactory ? { runnerFactory: options.runnerFactory } : {}),
    ...(options.startBridge ? { startBridge: options.startBridge } : {}),
    ...(options.customPaths ? { customPaths: options.customPaths } : {}),
  });

  const api = { enabled, store, manager, read: store.read };
  bindRuntime(ctx, groupRuntime, { api });
  ctx.effect(() => () => { void manager.dispose(); }, 'Deep PTC: Deep Group teardown');

  gated(ctx, enabled, options.watch, () => ctx.tools.register(groupToolDefinition(groupRuntime)), 'Deep PTC: deep_group tool');

  ctx.commands.register({
    name: GROUP_COMMAND,
    recordInput: false,
    description: 'Deep Group 操作（唤醒/休眠 CLI、发送卡片、授权委派）/ Deep Group actions',
    handler: async ({ agent, rawInput }) => {
      const session = agent?.session;
      if (!session) return { kind: 'error', text: '[dpt:no-session] No active conversation. / 当前没有活动对话。' };
      if (!isDeepPtcSession(ctx, session)) return { kind: 'error', text: '[dpt:wrong-mode] This command is available in Deep PTC sessions only. / 该功能仅在深度 PTC 会话中可用。' };
      if (!enabled()) return { kind: 'error', text: 'Deep Group is turned off in settings. / Deep Group 已在设置中关闭。' };
      let payload;
      try { payload = JSON.parse(String(rawInput ?? '{}')); } catch { return { kind: 'error', text: 'Invalid Deep Group command payload.' }; }
      try {
        if (payload.op === 'wake') {
          const state = await manager.wake(session, payload.member);
          return { kind: 'success', text: `[dpt:group] ${JSON.stringify(state)}` };
        }
        if (payload.op === 'sleep') {
          const state = await manager.sleep(session, payload.member);
          return { kind: 'success', text: `[dpt:group] ${JSON.stringify(state)}` };
        }
        if (payload.op === 'decide') {
          const state = await manager.decideDelegation(session, payload.cardId, payload.decision);
          return { kind: 'success', text: `[dpt:group] ${JSON.stringify(state)}` };
        }
        if (payload.op === 'auth') {
          const state = await manager.setAuthorization(session, payload.from, payload.to, payload.allow);
          return { kind: 'success', text: `[dpt:group] ${JSON.stringify(state)}` };
        }
        if (payload.op === 'clear') {
          const state = await manager.clearThread(session, payload.member);
          return { kind: 'success', text: `[dpt:group] ${JSON.stringify(state)}` };
        }
        return { kind: 'error', text: `Unknown Deep Group op: ${payload.op}` };
      } catch (error) {
        return { kind: 'error', text: String(error?.message ?? error) };
      }
    },
  });

  return api;
}
