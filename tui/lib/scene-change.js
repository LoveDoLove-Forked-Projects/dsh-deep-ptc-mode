// The change card as a full-screen scene: the web client draws it inline with checkboxes, and the
// terminal needs a keyboard surface for the same rows, so the plugin opens its own scene from the
// panel key, the command or the dialog pump.
//
// The scene never writes the brief itself; it calls the shared deep-ptc-brief command with the rows
// the user left ticked, exactly as the web card does.

const cut = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/gu, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};
const SECTION = { goal: '目标', constraint: '约束', acceptance: '验收', context: '背景', question: '待确认' };

export function createChangeScene(ctx, config, runtime) {
  let scenes;
  try { scenes = ctx.get('tuiScenes', false); } catch { scenes = undefined; }
  if (scenes === undefined || typeof scenes.register !== 'function') {
    try { ctx.logger?.warn?.('Deep PTC TUI: tuiScenes is not available; the change card falls back to the panel'); } catch { /* no logger */ }
    return { dispose() {} };
  }
  const component = function ChangeScene(props) {
    const { React, ui, close } = props;
    const store = React.useSyncExternalStore(runtime.subscribe, runtime.snapshot, runtime.snapshot);
    const brief = store.view?.brief;
    const proposal = brief?.proposal;
    const [cursor, setCursor] = React.useState(0);
    const [selected, setSelected] = React.useState(() => new Set(
      (proposal?.rows ?? []).filter(row => row.id !== undefined && row.id !== proposal.target && row.action !== 'add').map(row => row.id)));
    React.useEffect(() => { runtime.setSceneOpen(true); return () => { runtime.setSceneOpen(false); }; }, []);
    const dependents = (proposal?.rows ?? []).filter(row => row.id !== undefined && row.id !== proposal.target && row.action !== 'add');
    const rows = proposal?.rows ?? [];
    const toggle = id => setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    const apply = async () => {
      if (!proposal) { close(); return; }
      const keep = dependents.filter(row => !selected.has(row.id)).map(row => row.id);
      await runtime.action('deep-ptc-brief', { op: 'proposal-apply', proposal: proposal.id, keep, rev: brief.rev });
      close();
    };
    const cancel = async () => {
      if (proposal) await runtime.action('deep-ptc-brief', { op: 'proposal-cancel', proposal: proposal.id, rev: brief.rev });
      close();
    };
    ui.useInput((input, key) => {
      if (key.escape || input === 'q') { runtime.hooks.dismissChange?.(); close(); return; }
      if (key.return) { void apply(); return; }
      if (key.upArrow) { setCursor(index => Math.max(0, index - 1)); return; }
      if (key.downArrow) { setCursor(index => Math.min(Math.max(0, rows.length - 1), index + 1)); return; }
      if (input === ' ') {
        const row = rows[cursor];
        if (row && dependents.some(dependent => dependent.id === row.id)) toggle(row.id);
      }
    });
    if (!proposal) {
      return React.createElement(ui.Box, { flexDirection: 'column', padding: 1 },
        React.createElement(ui.Text, { bold: true }, 'Deep PTC · 更换/撤销卡'),
        React.createElement(ui.Text, null, '没有等待确认的更改（可能已经在别处处理）。'),
        React.createElement(ui.Text, { dimColor: true }, 'Esc 返回'));
    }
    const header = (proposal.kind === 'replace' ? '更换任务' : '撤销任务') + ' · ' + cut(proposal.title || proposal.target, 70);
    const body = rows.map((row, index) => {
      const dependent = dependents.some(item => item.id === row.id);
      const box = !dependent ? '  ' : selected.has(row.id) ? '[x]' : '[ ]';
      const marker = row.action === 'add' ? '+' : row.action === 'replace' ? '~' : '−';
      const section = SECTION[row.section] ?? row.section;
      const prefix = index === cursor ? '› ' : '  ';
      return React.createElement(ui.Text, { key: String(row.id ?? row.section + ':' + index), color: index === cursor ? 'cyan' : undefined },
        prefix + box + ' ' + marker + ' ' + (row.id ?? '新增') + ' ' + section + ' ' + cut(row.text, 60)
          + (row.next ? ' → ' + cut(row.next, 50) : ''));
    });
    const reasons = rows.filter(row => row.because).map(row => '· ' + (row.id ?? '新增') + '：' + cut(row.because, 80));
    return React.createElement(ui.Box, { flexDirection: 'column', padding: 1 },
      React.createElement(ui.Text, { bold: true }, 'Deep PTC · ' + header),
      React.createElement(ui.Text, null, proposal.question || '确认按下面的更改更新任务卡吗？'),
      React.createElement(ui.Text, { dimColor: true }, '空格勾选/取消 · ↑↓ 移动 · 回车确认 · Esc 关闭'),
      React.createElement(ui.Box, { flexDirection: 'column', marginTop: 1 }, ...body),
      ...(reasons.length > 0 ? [React.createElement(ui.Text, { dimColor: true, key: 'why', marginTop: 1 }, '原因：') ,
        ...reasons.map((line, index) => React.createElement(ui.Text, { key: 'why-' + index, dimColor: true }, line))] : []),
      React.createElement(ui.Text, { marginTop: 1, color: 'green' }, 'Enter 提交 · Esc 取消（任务卡不变）'));
  };
  let dispose;
  try {
    dispose = scenes.register({ id: 'deep-ptc-change', title: 'Deep PTC 更换卡', component });
  } catch (error) {
    try { ctx.logger?.warn?.('Deep PTC TUI: the change scene was refused (%s)', error?.message ?? error); } catch { /* no logger */ }
    dispose = undefined;
  }
  return { dispose() { try { dispose?.(); } catch { /* already gone */ } } };
}
