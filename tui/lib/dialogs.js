// The terminal cards. The web client draws them inline; the TUI draws the same decisions with the
// host's managed dialogs (select / confirm / input), one at a time, and reports the card delivery the
// same way the web view does so a waiting tool call never hits the 15 s delivery deadline.
//
// The dialog service is optional: an older TUI without tuiDialogs keeps the panels read-only.

const MAX_TITLE = 110;
const oneLine = text => String(text ?? '').replace(/\s+/gu, ' ').trim();
const cut = (text, max = MAX_TITLE) => {
  const flat = oneLine(text);
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};

/**
 * @param ctx - the TUI plugin context.
 * @param config - resolved TUI config (dialogs can be turned off).
 * @param runtime - the shared terminal runtime.
 */
export function createDialogs(ctx, config, runtime) {
  let service;
  try { service = ctx.get('tuiDialogs', false); } catch { service = undefined; }
  const available = () => config.dialogs !== false && service !== undefined && typeof service.select === 'function';
  const dismissed = new Map();
  let running = false;

  const dismissedSet = () => {
    const id = runtime.active;
    let set = dismissed.get(id);
    if (set === undefined) { set = new Set(); dismissed.set(id, set); }
    return set;
  };
  const isDismissed = signature => dismissedSet().has(signature);
  const dismiss = signature => dismissedSet().add(signature);

  async function review(force = false) {
    const view = runtime.view;
    const brief = view?.brief;
    const item = brief?.pending;
    if (!brief || !item || brief.reviewSettled) return false;
    const signature = 'review|' + item.id + '|' + brief.rev + '|' + item.text;
    if (!force && isDismissed(signature)) return false;
    if (force) dismissedSet().delete(signature);
    runtime.receipt('brief:' + brief.rev);
    const options = [{ id: 'yes', label: '按此设置' }];
    for (const option of item.options) {
      const label = cut(option.label) + (option.hint ? ' · ' + cut(option.hint, 60) : '');
      options.push({ id: 'v:' + String(option.value), label });
    }
    options.push({ id: 'no', label: '不设置' }, { id: 'other', label: '其他（输入想法）' });
    let answer;
    try {
      answer = await service.select({ title: item.question ? cut(item.question) : '将「' + cut(item.text, 60) + '」列入本次任务吗？', options });
    } catch (error) { runtime.toast('Deep PTC：审阅卡打开失败（' + (error?.message ?? error) + '）'); return false; }
    if (answer === undefined) { dismiss(signature); return false; }
    if (answer === 'no') { await runtime.action('deep-ptc-brief', { op: 'remove', id: item.id, rev: brief.rev }); return true; }
    if (answer === 'other') {
      let feedback;
      try { feedback = await service.input({ title: '这一条哪里需要重新理解？', placeholder: '写下你的想法，模型会重新整理' }); }
      catch { feedback = undefined; }
      if (!feedback || feedback.trim() === '') { dismiss(signature); return false; }
      await runtime.action('deep-ptc-brief', { op: 'rethink', id: item.id, feedback: feedback.trim(), rev: brief.rev });
      return true;
    }
    const choice = typeof answer === 'string' && answer.startsWith('v:') ? answer.slice(2) : undefined;
    await runtime.action('deep-ptc-brief', { op: 'confirm', ids: [item.id], ...(choice === undefined ? {} : { choice }), rev: brief.rev });
    return true;
  }

  async function proposal(force = false) {
    const view = runtime.view;
    const pending = view?.project?.pending;
    if (!pending) return false;
    const signature = 'proposal|' + pending.id + '|' + (pending.stale ? 'stale' : '');
    if (!force && isDismissed(signature)) return false;
    if (force) dismissedSet().delete(signature);
    runtime.receipt('proposal:' + pending.id);
    const options = [];
    if (pending.stale) options.push({ id: 'merge', label: '按最新内容重新合并' });
    else {
      options.push({ id: 'yes', label: '批准' });
      for (const option of pending.options) options.push({ id: 'v:' + String(option.value), label: cut(option.label) + (option.hint ? ' · ' + cut(option.hint, 60) : '') });
    }
    options.push({ id: 'reject', label: '不采用' });
    let answer;
    try {
      answer = await service.select({ title: pending.question ? cut(pending.question) : '批准提案「' + cut(pending.title, 60) + '」吗？', options });
    } catch (error) { runtime.toast('Deep PTC：提案卡打开失败（' + (error?.message ?? error) + '）'); return false; }
    if (answer === undefined) { dismiss(signature); return false; }
    if (answer === 'merge') await runtime.action('deep-ptc-project', { op: 'rebase', proposal: pending.id, serverNotice: true });
    else if (answer === 'reject') await runtime.action('deep-ptc-project', { op: 'reject', proposal: pending.id, serverNotice: true });
    else if (answer === 'yes') await runtime.action('deep-ptc-project', { op: 'approve', proposal: pending.id, serverNotice: true });
    else if (typeof answer === 'string' && answer.startsWith('v:')) await runtime.action('deep-ptc-project', { op: 'approve', proposal: pending.id, choice: answer.slice(2), serverNotice: true });
    return true;
  }

  async function questionAnswer(question) {
    const type = question.type === 'multi' ? 'multi' : question.type === 'text' ? 'text' : 'single';
    const options = Array.isArray(question.options) ? question.options : [];
    if (type === 'text') {
      const value = await service.input({ title: cut(question.prompt), placeholder: '输入你的回答' });
      if (value === undefined) return { cancelled: true };
      return { answer: { id: question.id, selected: [], custom: value } };
    }
    if (type === 'multi') {
      const selected = [];
      for (const option of options) {
        let picked;
        try { picked = await service.confirm({ title: cut(question.prompt), message: '选中「' + cut(option.label, 60) + '」？', confirmLabel: '选中', cancelLabel: '跳过' }); }
        catch { picked = false; }
        if (picked) selected.push(option.value);
      }
      return { answer: { id: question.id, selected } };
    }
    const choiceOptions = options.map(option => ({ id: String(option.value), label: cut(option.label) + (option.hint ? ' · ' + cut(option.hint, 60) : '') }));
    if (choiceOptions.length === 0) {
      const value = await service.input({ title: cut(question.prompt), placeholder: '输入你的回答' });
      return value === undefined ? { cancelled: true } : { answer: { id: question.id, selected: [], custom: value } };
    }
    let value;
    try { value = await service.select({ title: cut(question.prompt), options: choiceOptions }); }
    catch { value = undefined; }
    if (value === undefined) return { cancelled: true };
    return { answer: { id: question.id, selected: [value] } };
  }

  // Like the web client (2.7.9): the card's conversation and the surface, so an answer is recorded with
  // where it came from and never lands in another conversation.
  const answeredHere = () => (runtime.active ? { sessionId: runtime.active, via: 'tui' } : { via: 'tui' });

  async function card(force = false) {
    const version = runtime.view?.cards?.latest;
    if (!version) return false;
    const signature = 'card|' + version.id + '|' + version.rev;
    if (!force && isDismissed(signature)) return false;
    if (force) dismissedSet().delete(signature);
    runtime.receipt('card:' + version.id + ':' + version.rev);
    if (Array.isArray(version.questions) && version.questions.length > 0) {
      const answers = [];
      for (const question of version.questions) {
        const result = await questionAnswer(question);
        if (result.cancelled) { dismiss(signature); return false; }
        answers.push(result.answer);
      }
      await runtime.action('deep-ptc-card-act', { id: version.id, rev: version.rev, ...answeredHere(), action: 'answer', answers });
      return true;
    }
    const values = {};
    for (const choice of version.choices) {
      if (choice.options.length === 0) continue;
      let value;
      try { value = await service.select({ title: cut(choice.label || '选择一个'), options: choice.options.map(option => ({ id: String(option.value), label: cut(option.label, 60) })) }); }
      catch { value = undefined; }
      if (value === undefined) { dismiss(signature); return false; }
      values[choice.name] = value;
    }
    for (const field of version.fields) {
      let value;
      try { value = await service.input({ title: cut(field.label), initial: String(field.value ?? '') }); }
      catch { value = undefined; }
      if (value === undefined) { dismiss(signature); return false; }
      values[field.name] = value;
    }
    let key;
    if (version.actions.length === 1) key = version.actions[0].id;
    else if (version.actions.length > 1) {
      try { key = await service.select({ title: '选择操作', options: version.actions.map(action => ({ id: String(action.id), label: cut(action.label, 60) })) }); }
      catch { key = undefined; }
      if (key === undefined) { dismiss(signature); return false; }
    }
    if (key === undefined) { runtime.toast('Deep PTC：这张卡在终端里没有可执行的操作'); dismiss(signature); return false; }
    await runtime.action('deep-ptc-card-act', { id: version.id, rev: version.rev, ...answeredHere(), action: 'act', key, values });
    return true;
  }

  async function change(force = false) {
    const proposal = runtime.view?.brief?.proposal;
    if (!proposal) return false;
    const signature = 'change|' + proposal.id;
    if (!force && isDismissed(signature)) return false;
    if (force) dismissedSet().delete(signature);
    runtime.receipt('brief-change:' + proposal.id);
    if (runtime.openScene('deep-ptc-change')) return true;
    runtime.toast('Deep PTC：更换卡场景不可用');
    dismiss(signature);
    return false;
  }

  async function pump() {
    if (running || !available() || runtime.active === '') return;
    running = true;
    try {
      if (runtime.sceneOpen === true) return;
      if (await change()) return;
      if (await review()) return;
      if (await proposal()) return;
      if (await card()) return;
    } catch (error) {
      runtime.toast('Deep PTC：卡片处理失败（' + (error?.message ?? error) + '）');
    } finally {
      running = false;
    }
  }

  const api = {
    pump,
    review: () => { dismissedSet().clear(); void review(true); },
    proposal: () => { dismissedSet().clear(); void proposal(true); },
    card: () => { dismissedSet().clear(); void card(true); },
    change: () => { dismissedSet().clear(); void change(true); },
    dismissChange: () => { const proposal = runtime.view?.brief?.proposal; if (proposal) dismiss('change|' + proposal.id); },
    dispose() {},
  };
  return api;
}
