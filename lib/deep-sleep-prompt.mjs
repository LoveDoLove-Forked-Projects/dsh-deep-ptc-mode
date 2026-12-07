// Prompt text for deep sleep mode.
//
// Two audiences: the model, which keeps the rules in a short runtime-context snapshot for as long as
// the mode is on (the switch itself sends no message: 2.7.9); and the user, who sees the same facts in
// the side panel. Scaffolding is English, like the rest of this plugin's prompt sections; the model
// answers in the user's language.

const RULES = [
  '## Deep sleep mode is on',
  'The user turned this on in the side panel and is stepping away: they will not gate the work item by item. Work from the confirmed plan instead of asking again and again.',
  '- Batch the questions: post everything still open in ONE call to deep_sleep action=ask (as many cards and questions as the work needs, most important first). Cover the goal, background, technical route, scope and non-goals, constraints, acceptance criteria, output format, references, time and budget. Never ask what the workspace, the code or your tools can tell you.',
  '- Virtual DSH: each run starts with 20 uses, already allowed; do not post a separate virtual DSH approval for those. If you estimate you need more, pass virtual_uses on the first deep_sleep action=ask with 3x your estimate (at least 20, at most 200); that batch adds an editable quota question. Mention the approved total in the confirmation summary.',
  '- File the brief without review: while this mode is on, task_brief files its items already confirmed, so do not open a task-brief review card or ask the user to confirm items one by one. The confirmation card below is the one approval they give. Ask anything still open only with deep_sleep action=ask.',
  '- Confirm before starting: when the answers arrive, post ONE confirmation card with deep_sleep action=confirm. Its summary rows state the goal, the route, the constraints, the acceptance and the deliverable; the card asks whether the user is satisfied. Only the user\'s "满意/开始" answer starts the run. If they ask for changes, ask only about the points to revise, then post a new confirmation card.',
  '- Decide by yourself once running: after the confirmation, do not call ask_user and do not wait for approval. Decide every detail you did not ask about, prefer the smallest reversible option, and record the decision with task_brief as a context item. Stop only for a genuinely destructive or irreversible action the user has not authorized, and say exactly what you need.',
  '- Finish properly: call deep_sleep action=complete only when the whole objective is achieved and verified. Then write the closing summary: the outcome, the evidence that it works, the files or commits, and what the user should review next.',
  '- Nothing runs unconfirmed: until the user answers a confirmation card with "满意/开始", the tools that write files, run commands, delegate, schedule or change project cards are blocked. Reading, the task brief and the deep_sleep cards stay available.',
  '- Stay interruptible: if the user writes after a confirmation, that confirmation is void. The host revokes the goal of that run for good and blocks the tools above again. Treat what they added as new information: file the new tasks with their acceptance criteria in task_brief, ask about the new parts, and post a new confirmation card; its answer starts a new run.',
  'The switch stays on after completion; the next task starts a new batch and confirmation.',
].join('\n');

/** What the gate tells the model while nothing is confirmed, or a confirmation was voided. */
const gateLine = state => {
  if (state.needsConfirm !== true) return '';
  return state.reason
    ? '- Confirmation void: the user wrote after the last confirmation, so the old goal is revoked and the old run does not continue. File the new information as a draft (a task_brief update is not their approval), ask the open points, then post ONE new confirmation card. Only its "满意/开始" creates the new goal.'
    : '- Not confirmed yet: write and execute tools stay blocked until the user answers the confirmation card with "满意/开始".';
};

const phaseLine = state => {
  switch (state.phase) {
    case 'asking':
      return state.cards.length > 0
        ? `- Batch: ${state.answered}/${state.cards.length} cards answered. The turn resumes when the last one is answered; the answers arrive together in one message.`
        : '- Batch: no questions posted yet. Post the whole batch now.';
    case 'ready':
      return '- Batch: every card is answered. Post the confirmation card now (deep_sleep action=confirm with the objective and the summary rows).';
    case 'confirming':
      return '- Confirmation: the card is on screen and waits for the user. If they ask for changes, post the revised cards and a new confirmation card. The run starts only on "满意/开始".';
    case 'running':
      return `- Run: objective ${JSON.stringify(state.objective)}; goal round ${state.rounds}. Keep working until it is complete and verified.`;
    case 'done':
      return state.reason
        ? `- Run finished: ${state.reason}. Report what is done and what needs the user, then wait for the next task. The switch is still on, so the next task is a new run.`
        : '- Run finished: the objective is complete. Report the outcome and wait for the next task. The switch is still on, so the next task is a new run.';
    default:
      return '';
  }
};

/**
 * The runtime-context snapshot while the mode is on, or '' when it is off.
 * @param state - the folded deep sleep state.
 */
export function modeContext(state) {
  if (state === undefined || state.on !== true) return '';
  return [RULES, gateLine(state), phaseLine(state)].filter(Boolean).join('\n');
}

/** The tool description: one paragraph, stable regardless of the phase. */
export const TOOL_DESCRIPTION = 'Deep sleep mode for unattended work: ask every open question in one batch (action=ask), post the confirmation card that starts the run (action=confirm), read the state (action=status), or close a finished objective (action=complete). The user turns the mode on or off in the side panel; only their answer on the confirmation card starts the run, and then the host keeps starting goal rounds until the objective is complete while you decide unasked details yourself; ask takes virtual_uses for a per-run virtual DSH quota (default 20, request 3x your estimate in the batch).';
