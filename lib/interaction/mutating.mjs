// Tools that change something: files, commands, delegation, schedules, project cards, the virtual DSH.
// They are refused while a card waits for the user (lib/interaction/gate.mjs) and while the task card
// is not confirmed (lib/tasks/task-gate.mjs). Reading, searching and asking stay available.
// Both shell families count (bash/zsh and the Windows pwsh), and apply_patch writes like edit.
// 2.9.0: switching the execution host (change_host, DSH RC) and Deep Group's sends and delegations
// change where or by whom work runs; Deep Group's status and replies only read or acknowledge.

const MUTATING = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor', 'bash', 'pwsh', 'zsh', 'virtual_dsh',
  'schedule_create', 'schedule_edit', 'subagent', 'subagent_codex', 'subagent_fork', 'workflow',
  'team_task_create', 'team_task_update', 'job_cancel', 'change_host', 'enter_worktree', 'exit_worktree']);
const GROUP_WRITES = new Set(['send_card', 'delegate_task']);
const CUA_READS = new Set(['getCapabilities', 'listApps', 'getApp', 'listWindows', 'screenshot', 'getState']);

/** Whether a call changes something. project_cards only reads with action=read. */
export function isMutating(name, args) {
  if (name === 'cua') return !CUA_READS.has(args?.method);
  if (name === 'task') return args?.action === 'assign' || args?.action === 'sleep' ||
    (args?.action === 'complete' && Array.isArray(args.verdicts) && args.verdicts.length > 0);
  if (name === 'project_cards') return args?.action !== 'read';
  if (name === 'deep_group') return GROUP_WRITES.has(args?.action);
  return MUTATING.has(name);
}
