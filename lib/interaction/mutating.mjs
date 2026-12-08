// Tools that change something: files, commands, delegation, schedules, project cards, the virtual DSH.
// They are refused while a card waits for the user (lib/interaction/gate.mjs) and while the task card
// is not confirmed (lib/tasks/task-gate.mjs). Reading, searching and asking stay available.
// Both shell families count (bash/zsh and the Windows pwsh), and apply_patch writes like edit.

const MUTATING = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor', 'bash', 'pwsh', 'zsh', 'virtual_dsh',
  'schedule_create', 'schedule_edit', 'subagent', 'subagent_codex', 'subagent_fork', 'workflow',
  'team_task_create', 'team_task_update', 'job_cancel']);

/** Whether a call changes something. project_cards only reads with action=read. */
export function isMutating(name, args) {
  if (name === 'project_cards') return args?.action !== 'read';
  return MUTATING.has(name);
}
