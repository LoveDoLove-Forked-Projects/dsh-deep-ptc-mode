// Deep sleep mode: the side-panel switch, its own state, and the unattended run it starts.
//
// Lifecycle:
//   off        the mode is off (default).
//   asking     the user turned it on; the model posts one batch of question cards.
//   ready      every card of the batch is answered; the model posts one confirmation card.
//   confirming the user decides on that card; only "start" begins the run.
//   running    a session goal is armed and the host's own goal-round driver keeps starting turns.
//   done       the objective is complete or blocked; the switch stays on for the next task.
//
// A user message while the run is going revokes the goal and reopens the batch (reopen), so new
// information is briefed and confirmed; a new goal is created only after the new confirmation.
// Turning the switch off revokes the goal; turning it on starts a new confirmation batch. Until a
// confirmation stands, needsConfirm blocks file and execution tools. Every decision is a small
// session record, so the state survives reloads, forks and replays.
import { isDeepPtcSession } from '../core/session-preset.mjs';
import { isSubagentSession } from '../interaction/subagent-interaction.mjs';
import { registerPart } from '../context/context-parts.mjs';
import { coded, deliver, NO_SESSION, WRONG_MODE } from '../cards/model-view.mjs';
import { cardsRuntime, sessionRecords } from '../cards/cards-context.mjs';
import { blankSleep, DEFAULT_SLEEP_ROUNDS, DEFAULT_SLEEP_ROUNDS_MAX, foldSleep, parseSleepState, records,
  SLEEP_COMMAND, SLEEP_EVENT, SLEEP_KEY } from './deep-sleep-state.mjs';
import { modeContext } from './deep-sleep-prompt.mjs';
import * as sleepQuota from '../creative/sleep-virtual-quota.mjs';
import { guarded, quietly, warnWith } from '../core/quiet.mjs';
import { bindRuntime, registerProjection, startLayer } from '../core/layer.mjs';

// Records are written in the background; a refused write (the host may throw synchronously) is logged
// and must never reach the card answer, the event dispatch or the goal event that caused it.
const recordWriter = (ctx, append) => {
  const failed = warnWith(ctx.logger, 'a deep sleep record was not written');
  return (session, record) => { void quietly(() => append(session, record), failed); };
};

export const name = 'deep-ptc-deep-sleep';
export const inject = [];

const PHASE_LABELS = {
  off: '已关闭', asking: '等待一次性提问', ready: '等待确认卡', confirming: '等待用户确认',
  running: '无人值守运行中', done: '已结束',
};

/** The runtime the tool reads and writes; set once the profile-level layer is installed. */
export const sleepRuntime = { read: () => blankSleep(), append: undefined };

/**
 * Tools that change files, run commands, delegate or schedule work: blocked while no confirmation
 * stands. Both shell families count (bash and the Windows pwsh), and apply_patch writes like edit.
 */
const UNCONFIRMED_BLOCKS = new Set(['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'project_cards', 'virtual_dsh',
  'schedule_create', 'schedule_edit', 'subagent', 'subagent_codex', 'subagent_fork', 'workflow',
  'team_task_create', 'team_task_update']);
const GATE_UNCONFIRMED = 'Deep sleep mode: nothing is confirmed yet. Do not modify files or run commands. Ask the open questions (deep_sleep action=ask) and post the confirmation card (deep_sleep action=confirm); write and execute tools stay blocked until the user answers it "start".';
const GATE_VOID = 'Deep sleep mode: the user wrote after the last confirmation, so it is void. Do not modify files or run commands. File the new information as a draft, ask the questions, and post a new confirmation card; write and execute tools stay blocked until the user answers it "start".';

const service = (ctx, name) => typeof ctx.get === 'function' ? ctx.get(name) : undefined;
const refOf = view => ({ id: view.id, revision: view.revision });

/** Shut the mode's layer off without touching the switch: a missing service must not cost the preset. */
// The layer is always installed and `enabled` reads the settings switch on every use: the setting is
// volatile, so the host never re-runs apply when it changes, and a layer skipped at start would leave
// a switch turned on later without its command until DSH restarts.
export function apply(ctx, { enabled = () => true } = {}) {
  void startLayer(ctx, { name: 'deep-ptc-sleep-layer', inject: ['sessionProjections', 'commands', 'systemPrompt'],
    apply: child => install(child, sessionRecords, { enabled }) }, 'Deep PTC: deep sleep mode is off (%s)');
}

/** Install the profile-level layer; exported so a test can run it without the plugin loader. */
export async function install(ctx, records_ = sessionRecords, { enabled = () => true } = {}) {
  const appendPluginRecord = await records_();
  const schema = { parse: parseSleepState };
  const projection = await registerProjection(ctx, {
    // Equal to PROJECTION_VERSION in deep-sleep-state.mjs (a test holds them together). Written out
    // here because an open conversation may still run a deep-sleep-state.mjs from before that name
    // existed (scripts/check-live-update.mjs). 2 dropped rows with undefined fields; 3 adds needsConfirm.
    key: SLEEP_KEY, stateVersion: 3, stateSchema: schema,
    init: () => blankSleep(), apply: foldSleep,
    wire: { viewSchema: schema, view: state => state, summary: false },
  });

  const read = session => projection.stateOf(session) ?? blankSleep();
  const append = (session, record) => appendPluginRecord(session, SLEEP_EVENT, record);
  bindRuntime(ctx, sleepRuntime, { read, append }, { read: () => blankSleep(), append: undefined });

  // The confirmation card's decision: answering it is what starts the run, so the model cannot
  // start early by calling its tool again.
  // A choice question's written "其他" answer arrives as { custom }; the revise path must forward it
  // instead of replacing the whole answer with the fixed instruction.
  const writtenNote = answer => typeof answer?.custom === 'string' ? answer.custom.trim() : '';
  const write = recordWriter(ctx, append);

  const hooks = {
    answer({ agent, session, card, answers, via }) {
      const state = read(session);
      if (card.sleep !== true || state.on !== true) return undefined;
      if (answers?.decision !== 'start') {
        write(session, records.revise(Date.now()));
        const note = writtenNote(answers?.decision);
        return {
          text: '[Deep sleep: the user is not satisfied with these settings]\n'
            + (note === '' ? '' : 'The user wrote this note (verbatim): ' + JSON.stringify(note) + '\n')
            + 'Do not start the run. Ask what to change: post a new batch with deep_sleep action=ask (only the points to revise), then a new confirmation card. The run starts only after the user confirms the revised settings.',
          summary: '深度睡眠 · 用户要求调整设定',
        };
      }
      const objective = card.sleepObjective;
      const maxRounds = Number.isSafeInteger(card.sleepRounds) ? card.sleepRounds : DEFAULT_SLEEP_ROUNDS;
      let view;
      try {
        view = createGoal(ctx, agent, { objective, maxRounds });
      } catch (error) {
        return {
          text: `[Deep sleep: the settings are confirmed, but the run could not start] ${error.message}\nTell the user, then continue as a normal conversation: describe what still needs their input.`,
          summary: '深度睡眠 · 无法启动运行',
        };
      }
      write(session, records.start({ objective, goalId: view?.id, at: Date.now(), via }));
      return {
        text: `[Deep sleep: the user confirmed the settings; the unattended run has started]\nObjective: ${JSON.stringify(objective)}\nThe host starts a new goal round whenever a turn ends without the goal completed (up to ${view?.maxGoalRounds ?? maxRounds} rounds).\nWork without stopping and without asking: decide every unasked detail yourself and record the decision with task_brief. Call deep_sleep action=complete only when the objective is verified complete, then write the closing summary.`,
        summary: '深度睡眠 · 用户已确认，开始运行',
      };
    },
    // One card of the batch was answered: the panel counts it, and the batch's own view is sent
    // only when the last card lands (lib/cards-context.mjs settleBatch).
    briefingAnswered({ session, card, store }) {
      const state = read(session);
      if (state.on !== true || state.series !== card.series) return;
      write(session, records.answered(card.id, Date.now()));
      if (card.virtualQuota !== true || store === undefined) return;
      const answered = store.read(session).versions.findLast(row => row.id === card.id && row.series === card.series);
      sleepQuota.grant(session, answered?.result?.answers?.[sleepQuota.QUOTA_QUESTION]);
    },
    dismiss({ session }) {
      const state = read(session);
      if (state.on === true && state.phase === 'confirming') write(session, records.revise(Date.now()));
    },
  };
  // Cleared only while they are ours: a layer installed after this one (a reload) keeps its own.
  bindRuntime(ctx, cardsRuntime, { sleep: hooks });

  // Until a confirmation card is answered "start" (and again after a user message voids it), keep the
  // model on read-only and communication tools; files, commands and delegation stay blocked.
  ctx.on('tools/pre-execute', (exec, next) => {
    if (!UNCONFIRMED_BLOCKS.has(exec.name)) return next();
    const session = exec.agent?.session;
    if (!session || isSubagentSession(session) || !isDeepPtcSession(ctx, session)) return next();
    let state;
    try { state = read(session); } catch { return next(); }
    if (state.on !== true || state.needsConfirm !== true) return next();
    return { kind: 'deny', reason: state.reason ? GATE_VOID : GATE_UNCONFIRMED };
  });

  ctx.commands.register({
    name: SLEEP_COMMAND, recordInput: false,
    description: '深度睡眠模式的开关与状态 / Toggle deep sleep mode and read its state',
    handler: request => runCommand(ctx, request, read, append, enabled),
  });

  // The model sees the mode, its phase and its rules as a runtime part while it is on.
  registerPart(ctx, {
    name: 'deep-ptc:deep-sleep', title: 'Deep sleep mode', order: 124, interpolate: false,
    text: ({ agent }) => {
      if (!agent || isSubagentSession(agent.session) || !isDeepPtcSession(ctx, agent.session)) return '';
      try { return modeContext(read(agent.session)); } catch { return ''; }
    },
  });

  installReactions(ctx, read, append);
}

/** Goal helpers. The goal service is mounted by dsh-base; without it an unattended run cannot continue. */
function goalService(ctx) {
  const goals = service(ctx, 'goals');
  if (goals === undefined || typeof goals.get !== 'function') {
    throw new Error('This DSH has no goal service, so an unattended run cannot continue across turns. Update DSH, or finish the work in this turn.');
  }
  return goals;
}

/**
 * End a run's goal for good; a confirmed new run creates a new one. With `state`, only the goal that
 * run started is touched (a goal the user set with /goal is theirs); without it, whatever is open.
 * @returns whether a goal was revoked.
 */
function revokeGoal(ctx, agent, state) {
  const goals = service(ctx, 'goals');
  if (goals === undefined || agent === undefined) return false;
  try {
    const current = goals.get(agent);
    if (current === undefined || current.phase === 'complete' || current.phase === 'blocked') return false;
    if (state !== undefined && (state.goalId === undefined ? state.phase !== 'running' : current.id !== state.goalId)) return false;
    if (typeof goals.complete === 'function') goals.complete(agent, refOf(current));
    else goals.pause(agent, refOf(current));
    return true;
  } catch (error) {
    ctx.logger.warn('Deep PTC: could not revoke the goal (%s)', error.message);
    return false;
  }
}

/** Create the goal for a newly confirmed run; never reuse the revoked one. */
function createGoal(ctx, agent, { objective, maxRounds }) {
  const goals = goalService(ctx);
  const cap = Number.isSafeInteger(maxRounds) && maxRounds > 0 ? Math.min(maxRounds, DEFAULT_SLEEP_ROUNDS_MAX) : DEFAULT_SLEEP_ROUNDS;
  revokeGoal(ctx, agent);
  let view = goals.create(agent, { objective, maxGoalRounds: cap });
  if (view.phase !== 'active' || view.activation !== 'armed') view = goals.resume(agent, refOf(view));
  return view;
}

async function notify(agent, text, summary, source = 'deep-ptc-sleep') {
  try { return await deliver(agent, { text, summary }, source); } catch { return false; }
}

function statusText(state, goal) {
  const parts = [`${PHASE_LABELS[state.phase] ?? state.phase}`];
  if (state.needsConfirm === true) parts.push('等待重新确认');
  if (state.cards.length > 0) parts.push(`已答 ${state.answered}/${state.cards.length} 张卡`);
  if (state.objective) parts.push(`目标：${state.objective}`);
  if (state.rounds > 0) parts.push(`第 ${state.rounds} 轮`);
  if (goal !== undefined) parts.push(`goal：${goal.phase}${goal.activation === 'armed' ? '·续跑中' : '·已暂停'}`);
  return parts.join(' · ');
}

function parseCommand(rawInput) {
  const raw = String(rawInput ?? '').trim();
  if (raw === '') return { action: 'toggle' };
  if (['on', 'off', 'status', 'toggle'].includes(raw)) return { action: raw };
  try {
    const value = JSON.parse(raw);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const wanted = typeof value.action === 'string' ? value.action : value.on === true ? 'on' : value.on === false ? 'off' : 'toggle';
      if (['on', 'off', 'status', 'toggle'].includes(wanted)) return { action: wanted };
    }
  } catch { /* plain words were tried first */ }
  return undefined;
}

async function runCommand(ctx, request, read, append, enabled = () => true) {
  const agent = request.agent;
  const session = agent?.session;
  if (!session) return { kind: 'error', text: NO_SESSION };
  if (!isDeepPtcSession(ctx, session)) return { kind: 'error', text: WRONG_MODE };
  const parsed = parseCommand(request.rawInput);
  if (parsed === undefined) return { kind: 'error', text: 'Use on, off or status. / 请使用 on、off 或 status。' };
  const state = read(session);
  const goals = service(ctx, 'goals');
  if (parsed.action === 'status') return { kind: 'success', text: coded('sleep:' + state.phase, statusText(state, goals?.get(agent))) };
  const next = parsed.action === 'on' ? true : parsed.action === 'off' ? false : !state.on;
  if (next === state.on) return { kind: 'success', text: coded('sleep:' + state.phase, statusText(state, goals?.get(agent))) };
  // Off in the settings: nothing new starts, but a session already on can still be switched off.
  let allowed = true;
  try { allowed = enabled() !== false; } catch { /* keep the switch usable */ }
  if (next && !allowed) {
    return { kind: 'error', text: 'Deep sleep mode is turned off in the Deep PTC settings. / 深度睡眠模式已在深度 PTC 设置中关闭，请先在设置里打开。' };
  }
  await append(session, records.toggle(next, Date.now()));
  if (next) sleepQuota.begin(session); else sleepQuota.finish(session);
  // The switch alone must not start a model turn. The next real user message or card
  // operation delivers the mode change; a confirmed run creates a new goal then.
  revokeGoal(ctx, agent, state);
  return {
    kind: 'success',
    text: coded(next ? 'sleep:on' : 'sleep:off', next ? '深度睡眠模式已开启。' : '深度睡眠模式已关闭。'),
  };
}

/** Follow the run: count goal rounds, and reopen the briefing when the user writes past a confirmation. */
function installReactions(ctx, read, append) {
  const write = recordWriter(ctx, append);
  const revoking = new Set();
  // A host event listener: nothing it does may throw into the host's event dispatch.
  ctx.on('session/event', (session, event) => guarded(() => {
    let state;
    try { state = read(session); } catch { return; }
    if (state.on !== true) return;
    if (event.type === 'user/message') {
      const source = event.data?.source ?? {};
      if (source.kind === 'goal') {
        const round = Number(source.round);
        if (Number.isSafeInteger(round) && round > state.rounds) write(session, records.round(round, Date.now()));
        return;
      }
      if (source.kind !== 'user') return;
      // Before any confirmation the gate already holds and the batch is still being gathered: the
      // message is ordinary input (often the task itself), not an interjection.
      if ((state.phase === 'asking' || state.phase === 'ready') && state.needsConfirm === true) return;
      // On the confirmation card (which the message leaves unanswered) or after a finished run, the
      // next task needs a new batch; only a running run has a confirmation and a goal to void.
      if (state.phase !== 'running') { write(session, records.reopen('', Date.now())); return; }
      // The gate is written before the goal is revoked, so the resulting complete event cannot end
      // the mode by mistake.
      const agent = service(ctx, 'agents')?.get(session.id);
      write(session, records.reopen('用户发来新信息', Date.now()));
      revoking.add(session.id);
      revokeGoal(ctx, agent, state);
      queueMicrotask(() => revoking.delete(session.id));
      if (agent !== undefined) {
        void notify(agent, '[Deep sleep mode: the user wrote after the last confirmation] The previous confirmation is void and the old goal has been revoked. Do not modify files or run commands. File the new information as a draft, ask the questions, and post a new confirmation card. Write/execute stays blocked until the user answers the new card with "start".',
          '用户发来新信息 · 旧目标已撤销，等待重新确认', 'deep-ptc-sleep').catch(() => {});
      }
      return;
    }
  }, warnWith(ctx.logger, 'deep sleep could not follow a session event')));

  // The goal finishing (by the tool or by update_goal) ends the run in the panel too.
  ctx.on('goal/changed', ({ agent }) => {
    try {
      const session = agent?.session;
      if (!session) return;
      const state = read(session);
      if (revoking.has(session.id) || state.needsConfirm === true) return;
      if (state.on !== true || (state.phase !== 'running' && state.phase !== 'confirming')) return;
      const goal = service(ctx, 'goals')?.get(agent);
      if (goal === undefined) return;
      if (goal.phase === 'complete') {
        write(session, records.complete(Date.now()));
        sleepQuota.finish(session);
      } else if (goal.phase === 'blocked') {
        write(session, records.blocked({ reason: goal.blockedReason?.message ?? 'blocked', at: Date.now() }));
        sleepQuota.finish(session);
      }
    } catch { /* a projection must never break the goal event */ }
  });
}
