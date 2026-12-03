import z from '@deepseek-ai/schemastery';
import { installSubagentInteraction } from './subagent-interaction.mjs';
import { installAttention } from './attention.mjs';
import { installCardWait } from './card-wait.mjs';
import { installCardRoutes } from './card-routes.mjs';
import { apply as applyInterventions } from './intervention.mjs';
import { installMobileMirror } from './mobile-mirror.mjs';
import { installMobileView } from './mobile-view.mjs';
import { installNotices, nativeNotices } from './notify.mjs';
import { createNoticeOpener } from './notice-open.mjs';
import { installNoticeRoutes } from './notice-routes.mjs';
import { createSoundStore } from './sound-store.mjs';
import { installSoundRoutes } from './sound-routes.mjs';
import { installSkillRoutes } from './skill-routes.mjs';
import { installBalanceRoutes } from './balance-routes.mjs';
import { createBalanceService } from './balance-host.mjs';
import { overrideRows } from './tool-overrides.mjs';
import { availableEnvironments, DEFAULT_FOREGROUND_SECONDS } from './model.mjs';
import { applyActivity } from './session-activity.mjs';
import { readSshHosts } from './ssh.mjs';
import { apply as applyCards } from './cards-context.mjs';
import { apply as applyDeepSleep } from './deep-sleep.mjs';
import { apply as applyBrief, briefRuntime, briefView } from './brief-context.mjs';
import { apply as applyVirtualDsh } from './virtual-dsh.mjs';
import { apply as applyProject } from './project-context.mjs';
import { installProgressReminder } from './progress.mjs';
import { installContextModules } from './context-modules.mjs';
import { apply as applySkillContext } from './skill-context.mjs';
import { applyRoot as applyToolStateRoot } from './tool-state.mjs';
import { discoveredShells, sshClient } from './host-shells.mjs';
import { publishPreset } from './preset-watch.mjs';

export const name = 'deep-ptc-settings';
export const inject = ['agentPresets'];
export const Config = z.object({
  environment: z.union(availableEnvironments(process.platform)).default('auto').volatile(),
  wslDistribution: z.string().pattern(/^(?!\s*-)[^\u0000-\u001f\u007f]*$/u).default('').volatile(),
  shellExecutable: z.string().default('').volatile(),
  // Changes publish a new preset generation; active conversations keep their lease.
  pluginLab: z.boolean().default(false).volatile(),
  shellChoices: z.array(z.object({
    id: z.string(), label: z.string(), path: z.string(), family: z.string(),
  })).default(discoveredShells).volatile(),
  // Read-only facts for the client panel: the OpenSSH client and the configured host aliases.
  sshClient: z.string().default(sshClient).volatile(),
  sshHosts: z.array(z.object({
    alias: z.string(), hostName: z.string().default(''), user: z.string().default(''), port: z.string().default(''),
  })).default(readSshHosts().map(host => ({ hostName: '', user: '', port: '', ...host }))).volatile(),
  foregroundSeconds: z.number().step(1).min(5).max(600).default(DEFAULT_FOREGROUND_SECONDS).volatile(),
  toolCompatibility: z.boolean().default(true).volatile(),
  toolPreferences: z.any().default([]).volatile(),
  compactToolCatalog: z.boolean().default(true).volatile(),
  hostPlatform: z.const(process.platform).default(process.platform).volatile(),
  // Session-scoped preset identity compatibility (native id first, base fallback).
  presetCompat: z.boolean().default(true).volatile(),
  presetFallback: z.string().default('ptc').volatile(),
  presetSupport: z.any().default({}).volatile(),
  // Shell tool kinds (bash, pwsh, zsh) whose Deep PTC tool row is published disabled, so another
  // plugin's tool can be the only entry for that shell (#23). Empty keeps every shell tool.
  disabledShellTools: z.array(z.string()).default([]).volatile(),
  toolOverrides: overrideRows.volatile(),
  // Conversation cards (ui_card) and project cards (PROJECT-CARDS.md). Both on by default.
  conversationCards: z.boolean().default(true).volatile(),
  projectCards: z.boolean().default(true).volatile(),
  // Task brief: the conversation's goals, constraints and acceptance criteria. On by default.
  taskBrief: z.boolean().default(true).volatile(),
  // Deep sleep mode: the side-panel switch that starts an unattended run. On by default.
  deepSleep: z.boolean().default(true).volatile(),
  // Model balance: the side panel's section that reads what is left on every configured key. On by default.
  balance: z.boolean().default(true).volatile(),
  // Cards in DSH Go: native questions for decisions, native tool cards for what is shown.
  mobileCards: z.boolean().default(true).volatile(),
  // Notices: a sound when a card waits, one when a task ends, and the card at the bottom right of the screen.
  notifySound: z.boolean().default(true).volatile(),
  notifyDone: z.boolean().default(true).volatile(),
  notifyPopup: z.union(['always', 'away', 'off']).default('always').volatile(),
  // Alert sounds: one volume for both notices, and the source each notice plays ('default' or a saved id).
  notifyVolume: z.number().min(0).max(100).default(70).volatile(),
  notifyCardSound: z.string().default('default').volatile(),
  notifyDoneSound: z.string().default('default').volatile(),
  // Read-only: whether this host draws the notices (Windows desktop app) or leaves the sounds to the web client.
  notifyHost: z.string().default(nativeNotices() ? 'native' : 'client').volatile(),
});

// Nothing in apply() waits for another service, so this plugin never holds the Host boot (#18). Each
// part starts when its own services are ready, and only what needs it waits for it.
export function apply(ctx, config) {
  installSubagentInteraction(ctx);
  ctx.inject(['systemPrompt'], child => installProgressReminder(child, { questionCards: () => config.conversationCards.get() }));
  // Safe mode holds until our settings or the upstream declarations change, or DSH restarts.
  const health = { safeMode: false, reason: '', keepsExecution: false };
  // These layers start as soon as the host provides commands and session projections. A projection
  // registered after histories load still folds the whole log on first read, so starting late loses
  // nothing; a layer whose services fail logs and turns off only its own card.
  // The skill card is a profile-level session projection, not an agent-preset row:
  // that keeps it available in existing Deep PTC sessions after an upgrade. Its
  // command and pre-step paths are gated to deep-ptc sessions below.
  void applySkillContext(ctx);
  // The tool state and its reset command follow the same rule, so the side card works in idle sessions too.
  void applyToolStateRoot(ctx);
  // Conversation cards: a profile-level projection, command and tool, like the skill card, so a
  // card works in any session and survives turns.
  // Settings switches take effect at once: listeners re-check them on every settings change.
  const settingListeners = new Set();
  const watch = listener => { settingListeners.add(listener); return () => settingListeners.delete(listener); };
  ctx.on('loader/volatile-update', () => { for (const listener of settingListeners) listener(); });
  const conversationCards = () => config.conversationCards.get();
  const projectCards = () => config.projectCards.get();
  const mobileCards = () => config.mobileCards?.get() !== false;
  installMobileView(ctx, { enabled: mobileCards });
  // The desktop notice's "continue" action reaches the browser through this host SSE route. Created
  // before the card wait: a connected conversation view is the only thing that can confirm a card
  // reached the screen, and only then may the wait for an answer be unbounded (#69).
  const noticeOpener = createNoticeOpener();
  const waits = installCardWait(ctx, watch, { clientCount: () => noticeOpener.clientCount() });
  const modules = installContextModules(ctx);
  void applyProject(ctx, { enabled: projectCards, watch, waits, modules });
  void applyCards(ctx, { enabled: conversationCards, reviewEnabled: kind => kind === 'brief' ? config.taskBrief.get() : projectCards(), watch, waits });
  void applyBrief(ctx, { enabled: () => config.taskBrief.get(), watch, waits, modules });
  // Deep sleep mode: the side-panel switch, its state and the unattended run it starts. Profile level,
  // like the cards: the switch works in a conversation that predates this release. Always installed:
  // the setting is volatile, so turning it on later must find the layer already there.
  void applyDeepSleep(ctx, { enabled: () => config.deepSleep.get() !== false });
  // What the user tells a subagent directly reaches the parent as an internal card.
  void applyInterventions(ctx);
  // What waits for the user, for the desktop notice and for DSH Go. Optional: cards work without either.
  const attention = installAttention(ctx, { watch });
  ctx.inject(['webServer'], child => child.effect(() => installNoticeRoutes(child, noticeOpener)));
  ctx.effect(() => () => noticeOpener.stop(), 'Deep PTC: notice opener');
  const sounds = createSoundStore();
  sounds.cleanup();
  // The settings pages read the alert sounds and the skill list through the plugin's own routes. The
  // browser carrier mounts after this plugin, so both wait for the web server instead of registering
  // during apply: read at once, the sound route found no server on the web host and answered 404.
  ctx.inject(['webServer'], child => child.effect(() => installSoundRoutes(child, sounds)));
  ctx.inject(['webServer'], child => child.effect(() => installSkillRoutes(child)));
  // The side panel's model balance, through the plugin's own route. The reader takes the Host's llm,
  // configuration and credential services when it is asked, so nothing here waits for them.
  const balance = createBalanceService(ctx);
  ctx.inject(['webServer'], child => child.effect(() => installBalanceRoutes(child, { enabled: () => config.balance?.get() !== false, service: balance })));
  // The conversation view reports a drawn card here, and a view whose projection stopped advancing
  // reads the current brief here instead of waiting for a frame that may never come (#69).
  ctx.inject(['webServer'], child => child.effect(() => installCardRoutes(child, {
    received: (sessionId, key) => waits.received(sessionId, key),
    viewBrief: sessionId => {
      const session = ctx.get?.('agents')?.get?.(sessionId)?.session;
      const api = briefRuntime.api;
      return session === undefined || api === undefined ? undefined : briefView(api.read(session));
    },
  })));
  const soundId = name => String((name === 'ask' ? config.notifyCardSound : config.notifyDoneSound)?.get() ?? 'default');
  installNotices(ctx, attention, {
    popup: () => config.notifyPopup?.get(),
    sound: () => config.notifySound?.get(),
    done: () => config.notifyDone?.get(),
    volume: () => config.notifyVolume?.get(),
    clip: name => {
      const id = soundId(name);
      if (id === '' || id === 'default') return undefined;
      const row = sounds.fileOf(id);
      return row === undefined ? undefined : { path: row.path, start: row.start, end: row.end };
    },
    openSession: sessionId => { noticeOpener.publish(sessionId); },
  });
  installMobileMirror(ctx, attention, { enabled: mobileCards, watch });
  // Output files and SSH connections per conversation, for the side panel.
  void applyActivity(ctx);
  // Deep creative mode's Virtual DSH button: a copy of this DSH's environment, run on request.
  void applyVirtualDsh(ctx, { enabled: () => !health.safeMode, watch, waits });
  // The preset itself: published in the background, checked for safe mode, refreshed on change.
  publishPreset(ctx, config, health);
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
