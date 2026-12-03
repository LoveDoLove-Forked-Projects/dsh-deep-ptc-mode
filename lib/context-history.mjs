import { skillNameOfResult } from './skill-card.mjs';

export const recordKind = 'deep-ptc-module';
export const specs = {
  p: { name: 'deep-ptc:project-cards-state', title: 'Project cards', tool: 'project_cards' },
  t: { name: 'deep-ptc:task-brief-state', title: 'Task brief', tool: 'task_brief' },
};
export const pointer = key => `The separate ${specs[key].title.toLowerCase()} record still applies.`;
export function historyHint(key, seq) {
  const { title, tool } = specs[key];
  return `[Archived ${title.toLowerCase()} from this point in the conversation. Only the current record applies. Read this copy with ${tool} action=history ref=${key}${seq}.]`;
}

// A typed reference can only resolve an original message of this module in the
// calling session. Never expose arbitrary events, other sections or other logs.
export function readModule(session, key, { ref, offset = 0 }, paths = []) {
  const event = eventFor(session, key, ref);
  const src = event?.type === 'user/message' && event.surfaceOp === 'append' ? event.data.source : undefined;
  let text;
  if (src?.kind === recordKind && src.key === key) {
    if (key === 'p' && (!src.paths?.length || src.paths[0] !== paths[0] || !src.paths.every(p => paths.includes(p)))) {
      throw new Error('Project history is outside the current workspace access');
    }
    text = src.text;
  } else if (src?.kind === 'runtime-context' && src.form === 'snapshot') {
    text = src.sections?.find(s => s.name === specs[key].name)?.text;
    // Older snapshots lack structured access metadata. Never guess linked paths.
    if (key === 'p' && (!paths[0] || !text?.startsWith(`# Project cards (${paths[0]}) — `) || text.includes('# Linked project cards'))) {
      throw new Error('Cannot verify workspace access for this older snapshot');
    }
  }
  if (typeof text !== 'string' || text === pointer(key)) throw new Error('Original record unavailable');
  return historyPage(text, ref, offset);
}

function historyPage(text, ref, offset = 0) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= text.length) throw new Error('Invalid history offset');
  let end = Math.min(offset + 6000, text.length);
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
  return { ref, status: 'Historical text only. Use the current record for new work.', text: text.slice(offset, end),
    ...(end < text.length ? { nextOffset: end } : {}) };
}

function eventFor(session, key, ref) {
  if (typeof ref !== 'string' || !/^[pts](0|[1-9]\d*)$/u.test(ref) || ref[0] !== key) throw new Error('Invalid history reference');
  const seq = Number(ref.slice(1));
  return Number.isSafeInteger(seq) && seq < session.seq ? session.eventAt(seq) : undefined;
}

// Called only after the loader has checked current skill visibility and invocation policy.
export function readSkill(session, { ref, offset, name }) {
  const event = eventFor(session, 's', ref);
  const data = event?.data;
  const body = data?.message?.content;
  if (event?.type !== 'tool/result' || (data.name ?? data.message?.name) !== 'skill' ||
      !Array.isArray(body) || !body.every(b => b.type === 'text')) throw new Error('Original skill unavailable');
  const text = body.map(b => b.text).join('\n');
  if (!text.trimStart().startsWith('<skill_content') || skillNameOfResult(text) !== name) throw new Error('Skill reference mismatch');
  return historyPage(text, ref, offset);
}
