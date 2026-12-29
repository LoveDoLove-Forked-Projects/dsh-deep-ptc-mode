// DSH isolates the plan controller inside each agent preset. A profile-wide lookup
// can miss it or pick the wrong scope. Hosts without a registry can expose it directly.
function planModeState(ctx, agent) {
  if (!agent) return;
  const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : ctx.agentPresets;
  const controller = presets?.serviceFor?.(agent, 'planMode') ?? agent.ctx?.get?.('planMode');
  return controller?.get?.(agent);
}

export function planBlocksExecution(ctx, agent) {
  const state = planModeState(ctx, agent);
  return !!(state?.active || state?.pending);
}

// Match DSH's plan:status when assembling the next prompt. Pending is the selected
// boolean (including false on exit). Native write checks instead require both off.
export function planningPrompt(ctx, agent) {
  try {
    const state = planModeState(ctx, agent);
    return (state?.pending ?? state?.active) === true;
  } catch {
    // A missing or reloading optional service must not disable task instructions.
    return false;
  }
}
