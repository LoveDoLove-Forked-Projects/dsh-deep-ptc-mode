import z from '@deepseek-ai/schemastery';
import { installSubagentInteraction } from './interaction/subagent-interaction.mjs';
import { installAttention } from './notify/attention.mjs';
import { installCardWait } from './interaction/card-wait.mjs';
import { installCardRoutes } from './cards/card-routes.mjs';
import { apply as applyInterventions } from './interaction/intervention.mjs';
import { installMobileMirror } from './notify/mobile-mirror.mjs';
import { installMobileView } from './notify/mobile-view.mjs';
import { installNotices, nativeNotices } from './notify/notify.mjs';
import { createNoticeOpener } from './notify/notice-open.mjs';
import { installNoticeRoutes } from './notify/notice-routes.mjs';
import { createSoundStore } from './notify/sound-store.mjs';
import { installSoundRoutes } from './notify/sound-routes.mjs';
import { installSkillRoutes } from './skill/skill-routes.mjs';
import { overrideRows } from './tools/tool-overrides.mjs';
import { availableEnvironments, DEFAULT_FOREGROUND_SECONDS } from './preset/model.mjs';
import { applyActivity } from './environment/session-activity.mjs';
import { readSshHosts } from './environment/ssh.mjs';
import { apply as applyCards } from './cards/cards-context.mjs';
import { apply as applyDeepSleep, sleepRuntime } from './sleep/deep-sleep.mjs';
import { apply as applyBrief, briefRuntime, briefView } from './tasks/brief-context.mjs';
import { installCardUnanswered } from './interaction/card-unanswered.mjs';
import { installCardHold } from './interaction/card-hold.mjs';
import { apply as applyVirtualDsh } from './creative/virtual-dsh.mjs';
import { apply as applyProject } from './project/project-context.mjs';
import { installProgressReminder } from './context/progress.mjs';
import { installContextModules } from './context/context-modules.mjs';
import { apply as applySkillContext } from './skill/skill-context.mjs';
import { applyRoot as applyToolStateRoot } from './tools/tool-state.mjs';
import { discoveredShells, sshClient } from './environment/host-shells.mjs';
import { publishPreset } from './preset/preset-watch.mjs';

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
  // Which surface this composition draws. 'tui' skips desktop/web-only layers: notices, sounds, the
  // DSH Go mirror, the web routes and the virtual DSH. The TUI adapter reports card receipts itself.
  surface: z.union(['desktop', 'tui']).default('desktop').volatile(),
});

// Nothing in apply() waits for another service, so this plugin never holds the Host boot (#18). Each
// part starts when its own services are ready, and only what needs it waits for it.
export function apply(ctx, config) {
  const tuiSurface = () => config.surface?.get?.() === 'tui';
  installSubagentInteraction(ctx);
  ctx.inject(['systemPrompt'], child => installProgressReminder(child, { questionCards: () => config.conversationCards.get() }));
  // Safe mode holds until our settings or the upstream declarations change, or DSH restarts.
  const health = { safeMode: false, reason: '', keepsExecution: false };
  // These layers start as soon as the host provides commands and session projections. A projection
  // registered after histories load still folds the whole log on first read, so starting late loses
  // nothing; a layer whose services fail logs and turns off only its own card.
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
  // The web/desktop surfaces below are skipped by the TUI composition (the terminal has its own).
  if (!tuiSurface()) installMobileView(ctx, { enabled: mobileCards });
  // Desktop navigation and card delivery have independent lifetimes.
  const noticeOpener = createNoticeOpener();
  const waits = installCardWait(ctx, watch);
  // Every prompt module of a Deep PTC conversation: changes are appended, compaction rearranges.
  const modules = installContextModules(ctx);
  // The skill card is a profile-level session projection, not an agent-preset row: that keeps it
  // available in existing Deep PTC sessions after an upgrade. It asks which skills stay at compaction.
  void applySkillContext(ctx, { modules, waits, unattended: session => { try { return sleepRuntime.read?.(session)?.phase === 'running'; } catch { return false; } } });
  void applyProject(ctx, { enabled: projectCards, watch, waits });
  void applyCards(ctx, { enabled: conversationCards, reviewEnabled: kind => kind === 'brief' ? config.taskBrief.get() : projectCards(), watch, waits });
  void applyBrief(ctx, { enabled: () => config.taskBrief.get(), watch, waits, modules });
  // The user wrote in the chat instead of answering a card: settle it unanswered, so the old card
  // cannot be answered and the model re-asks from the message (lib/card-unanswered.mjs).
  installCardUnanswered(ctx);
  // A card that waits continues only on the user's answer or message; a wakeup by anything else
  // (a job, a report, a goal round) is held before the model call until the user acts.
  installCardHold(ctx);
  // Deep sleep mode: the side-panel switch, its state and the unattended run it starts. Profile level,
  // like the cards: the switch works in a conversation that predates this release. Always installed:
  // the setting is volatile, so turning it on later must find the layer already there.
  void applyDeepSleep(ctx, { enabled: () => config.deepSleep.get() !== false });
  // What the user tells a subagent directly reaches the parent as an internal card.
  void applyInterventions(ctx);
  // What waits for the user, for the desktop notice and for DSH Go. Optional: cards work without either.
  const attention = tuiSurface() ? undefined : installAttention(ctx, { watch });
  if (!tuiSurface()) {
    ctx.inject(['webServer'], child => child.effect(() => installNoticeRoutes(child, noticeOpener)));
    ctx.effect(() => () => noticeOpener.stop(), 'Deep PTC: notice opener');
  }
  const sounds = tuiSurface() ? undefined : createSoundStore();
  sounds?.cleanup();
  // The settings pages read the alert sounds and the skill list through the plugin's own routes. The
  // browser carrier mounts after this plugin, so both wait for the web server instead of registering
  // during apply: read at once, the sound route found no server on the web host and answered 404.
  if (!tuiSurface()) {
    ctx.inject(['webServer'], child => child.effect(() => installSoundRoutes(child, sounds)));
    ctx.inject(['webServer'], child => child.effect(() => installSkillRoutes(child)));
  }
  // The conversation view reports a drawn card here, and a view whose projection stopped advancing
  // reads the current brief here instead of waiting for a frame that may never come (#69).
  if (!tuiSurface()) ctx.inject(['webServer'], child => child.effect(() => installCardRoutes(child, {
    received: waits.received,
    viewing: waits.viewing,
    viewBrief: sessionId => {
      const session = ctx.get?.('agents')?.get?.(sessionId)?.session;
      const api = briefRuntime.api;
      return session === undefined || api === undefined ? undefined : briefView(api.read(session));
    },
  })));
  const soundId = name => String((name === 'ask' ? config.notifyCardSound : config.notifyDoneSound)?.get() ?? 'default');
  if (!tuiSurface()) installNotices(ctx, attention, {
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
  if (!tuiSurface()) installMobileMirror(ctx, attention, { enabled: mobileCards, watch });
  // Output files and SSH connections per conversation, for the web side panel.
  if (!tuiSurface()) void applyActivity(ctx);
  // Deep creative mode's Virtual DSH button: a copy of this DSH's environment, run on request.
  if (!tuiSurface()) void applyVirtualDsh(ctx, { enabled: () => !health.safeMode, watch, waits });
  // The preset itself: published in the background, checked for safe mode, refreshed on change.
  publishPreset(ctx, config, health);
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
