// Slash commands for the terminal: the same card entries the panel keys reach, so a user who lives in
// the prompt line never has to hunt for a panel. The dialog instance is created when the terminal
// seams mount; the commands only call the runtime's current hooks.

const COMMANDS = [
  ['ptc', '处理 Deep PTC 等待中的卡片', runtime => runtime.hooks.pump?.()],
  ['ptc-review', '审阅任务卡中的待确认条目', runtime => runtime.hooks.review?.()],
  ['ptc-change', '打开任务撤销/更换确认卡', runtime => runtime.hooks.change?.()],
  ['ptc-project', '处理项目卡提案', runtime => runtime.hooks.project?.()],
  ['ptc-card', '处理对话卡片/提问卡', runtime => runtime.hooks.card?.()],
];

export function installCommands(ctx, config, runtime) {
  let commands;
  try { commands = ctx.get('commands', false); } catch { commands = undefined; }
  if (commands === undefined || typeof commands.register !== 'function') return () => {};
  const disposers = [];
  for (const [name, description, run] of COMMANDS) {
    try {
      const dispose = commands.register({
        name, description, recordInput: false,
        handler: ({ agent }) => {
          const sessionId = agent?.session?.id;
          if (typeof sessionId === 'string' && sessionId !== '') runtime.setActive(sessionId);
          run(runtime);
          return { kind: 'success', text: '' };
        },
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (error) {
      try { ctx.logger?.warn?.('Deep PTC TUI: command %s was refused (%s)', name, error?.message ?? error); } catch { /* no logger */ }
    }
  }
  return () => { for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* already gone */ } } };
}
