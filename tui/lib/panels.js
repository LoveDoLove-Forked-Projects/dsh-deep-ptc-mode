// The terminal side panel: four panels over the shared view store.
//
// Panels are display surfaces with a focused key handler (the host delivers onKey only while the
// panel has focus). Every line is built from the projection view; the components never read
// projections or commands themselves.

import { SECTION_LABEL } from './views.js';

const PANEL_ICON = { brief: '◆', project: '▤', skills: '✦', status: '●' };
const PANEL_TITLE = { brief: 'Deep PTC', project: '项目卡', skills: '技能', status: 'PTC 状态' };
const SECTION_ORDER = ['goal', 'constraint', 'acceptance', 'context', 'question'];

const truncate = (text, max) => text.length > max ? text.slice(0, max - 1) + '…' : text;
const oneLine = text => String(text ?? '').replace(/\s+/gu, ' ').trim();

/** The line budget for one panel body (the PanelBar takes the last row). */
function fit(text, height) {
  const lines = String(text).split('\n');
  const budget = Math.max(1, height - 1);
  if (lines.length <= budget) return text;
  return [...lines.slice(0, Math.max(1, budget - 1)), '…（终端太矮，放大侧栏或按 Ctrl+B 全屏）'].join('\n');
}

export function briefMarkdown(view) {
  if (!view || !view.brief?.available) return '**Deep PTC**\n\n没有进行中的任务卡。\n\n在 Deep PTC 会话里发一条任务，模型会先建任务卡。';
  const brief = view.brief;
  const lines = [];
  lines.push('**' + (brief.title || '本次任务') + '**');
  lines.push('验收 ' + brief.acceptance.done + '/' + brief.acceptance.total + ' · rev ' + brief.rev + (brief.revising ? ' · 修订中' : ''));
  if (brief.pending) {
    lines.push('');
    lines.push('**待确认** ' + brief.pending.id + '：' + truncate(oneLine(brief.pending.text), 80));
    if (brief.pending.question) lines.push('> ' + truncate(oneLine(brief.pending.question), 120));
    lines.push('按 **r** 逐条审阅');
  }
  if (brief.proposal) {
    lines.push('');
    lines.push('**变更待确认** ' + (brief.proposal.kind === 'replace' ? '更换' : '撤销') + ' ' + brief.proposal.target
      + '：' + truncate(oneLine(brief.proposal.title), 60));
    lines.push('按 **c** 打开更换/撤销卡');
  }
  for (const section of SECTION_ORDER) {
    const group = brief.groups.find(row => row.section === section);
    if (group === undefined) continue;
    lines.push('');
    lines.push('### ' + (SECTION_LABEL[section] ?? section));
    for (const item of group.items) {
      const mark = item.status === 'done' ? '✓' : item.status === 'open' ? '·' : '×';
      lines.push(mark + ' **' + item.id + '** ' + truncate(oneLine(item.text), 120));
    }
  }
  if (brief.finished) lines.push('', '验收已全部完成，可以之后让模型归档。');
  return lines.join('\n');
}

export function projectMarkdown(view) {
  if (!view || !view.project?.available) return '**项目卡**\n\n没有读到项目卡（这个工作区还没有 PROJECT-CARDS.md，或 Deep PTC 未启用）。';
  const project = view.project;
  const lines = ['**项目卡**', project.exists ? project.path : '尚未创建（' + (project.path || '未知路径') + '）'];
  if (project.cards.length === 0) lines.push('', '还没有卡片。');
  for (const card of project.cards) {
    lines.push('', '- ' + truncate(oneLine(card.title), 60) + ' · ' + card.kind + ' · ' + card.count + ' 条');
  }
  if (project.pending) {
    lines.push('');
    lines.push('**提案待确认** ' + project.pending.id + '：' + truncate(oneLine(project.pending.title), 60));
    if (project.pending.stale) lines.push('原卡片已更新，需要先合并。');
    lines.push('按 **p** 处理提案');
  }
  return lines.join('\n');
}

export function skillsMarkdown(view) {
  if (!view || !view.skills?.available) return '**技能**\n\n没有读到技能状态（Deep PTC 未启用或还没有压缩过）。';
  const skills = view.skills;
  const lines = ['**技能**', '阶段：' + (skills.phase || '空闲') + ' · 已加载 ' + skills.skills.length];
  if (skills.skills.length === 0) lines.push('', '当前上下文没有加载插件技能。');
  for (const skill of skills.skills) lines.push('- ' + skill.name + (skill.decision ? ' · ' + skill.decision : ''));
  lines.push('', '技能可见性在普通版设置页管理；终端版只读显示。');
  return lines.join('\n');
}

export function statusMarkdown(view) {
  if (!view) return '**PTC 状态**\n\n还没有活动会话。';
  const lines = ['**PTC 状态**'];
  lines.push('会话：' + (view.sessionId || '未知'));
  lines.push('');
  lines.push('### 深度睡眠');
  if (view.sleep?.available) {
    lines.push((view.sleep.on ? '已开启' : '关闭') + ' · ' + (view.sleep.phase || 'idle'));
    if (view.sleep.objective) lines.push('> ' + truncate(oneLine(view.sleep.objective), 120));
  } else lines.push('不可用（Deep PTC 未启用）');
  lines.push('', '### 虚拟 DSH');
  if (view.virtual?.available) lines.push((view.virtual.state || '未知') + (view.virtual.detail ? ' · ' + view.virtual.detail : ''));
  else lines.push('TUI 版不加载虚拟 DSH（桌面/网页专用）。');
  lines.push('', '### 余额');
  lines.push(view.balance?.note ?? '余额查询在 2.7.4 起已下线');
  lines.push('', '### 等待项');
  lines.push(view.waiting > 0 ? view.waiting + ' 项待处理（面板上按 r/c/p）' : '没有等待项');
  return lines.join('\n');
}

const MARKDOWN = { brief: briefMarkdown, project: projectMarkdown, skills: skillsMarkdown, status: statusMarkdown };

/**
 * Register the four side panels.
 * @param ctx - the TUI plugin context.
 * @param config - resolved TUI config.
 * @param runtime - the shared terminal runtime.
 * @returns a disposer for every registration.
 */
export function createPanels(ctx, config, runtime) {
  let panels;
  try { panels = ctx.get('tuiPanels', false); } catch { panels = undefined; }
  if (panels === undefined || typeof panels.register !== 'function') {
    try { ctx.logger?.warn?.('Deep PTC TUI: tuiPanels is not available; side panels are off'); } catch { /* no logger */ }
    return () => {};
  }
  const disposers = [];
  const order = { brief: 40, project: 41, skills: 42, status: 43 };
  for (const id of ['brief', 'project', 'skills', 'status']) {
    if (config.panels?.[id] === false) continue;
    try {
      const dispose = panels.register({
        apiVersion: 1, id, title: PANEL_TITLE[id], icon: PANEL_ICON[id], order: order[id],
        minColumns: 24, component: makePanel(id, runtime),
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (error) {
      try { ctx.logger?.warn?.('Deep PTC TUI: panel %s was refused (%s)', id, error?.message ?? error); } catch { /* no logger */ }
    }
  }
  return () => { for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* already gone */ } } };
}

/** One panel component per id; all four share the store, the active-session effect and the keys. */
function makePanel(id, runtime) {
  return function DeepPtcPanel(props) {
    const { React, ui, host, width, height, focused, visible } = props;
    const store = React.useSyncExternalStore(runtime.subscribe, runtime.snapshot, runtime.snapshot);
    const view = store.view;
    const sessionId = host.snapshot().sessionId;

    React.useEffect(() => { if (sessionId) runtime.setActive(sessionId); }, [sessionId]);
    React.useEffect(() => {
      if (!focused || !visible) return undefined;
      return host.onKey(event => {
        const input = event.input;
        if (input === 'r') { event.preventDefault(); runtime.hooks.review?.(); return; }
        if (input === 'c') { event.preventDefault(); runtime.hooks.change?.(); return; }
        if (input === 'p') { event.preventDefault(); runtime.hooks.project?.(); return; }
        if (input === 'a') { event.preventDefault(); runtime.hooks.card?.(); return; }
        if (input === '?') { event.preventDefault(); runtime.toast('Deep PTC：r 审阅 · c 更换卡 · p 项目卡 · a 通用卡'); return; }
      });
    }, [focused, visible, host, sessionId]);

    const body = MARKDOWN[id](view);
    const text = fit(body, height);
    const content = typeof ui.Markdown === 'function'
      ? React.createElement(ui.Markdown, null, text)
      : React.createElement(ui.Text, { wrap: 'wrap' }, text);
    return React.createElement(ui.Box, { flexDirection: 'column', width, height, overflow: 'hidden' }, content);
  };
}
