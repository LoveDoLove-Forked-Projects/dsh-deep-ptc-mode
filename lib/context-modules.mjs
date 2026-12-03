// Keep large records outside DSH's all-or-nothing runtime reminder. Only a
// committed, visible record can stand in for the inline text. No log deletion.
import { randomUUID } from 'node:crypto';
import { isDeepPtcSession } from './session-preset.mjs';
import { isSubagentSession } from './subagent-interaction.mjs';
import { recordKind, specs, pointer, historyHint } from './context-history.mjs';

const keys = Object.keys(specs);
const escapeClose = text => text.replace(/<\/system-reminder\s*>/gi, tag => '<\\' + tag.slice(1));
const message = (text, source) => ({ role: 'user', id: randomUUID(), content: [{ type: 'text', text }], source });
const replace = (seq, data) => ['user/message', data, {
  surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
}];
const singleText = data => data?.content?.length === 1 && data.content[0].type === 'text' ? data.content[0].text : undefined;
const original = (session, event) => session.deriveEventMessage(event) === event.data;

function currentRecord(key, value) {
  const title = specs[key].title;
  const text = `<system-reminder>\n${title} — current record. This replaces earlier copies, including those in summaries. Unrelated reminders leave it in effect.\n\n${escapeClose(value.text)}\n</system-reminder>`;
  return message(text, { kind: recordKind, key, ...value });
}

// Legacy rc.5 mixed snapshots. Only edit known framing whose rendered body
// matches the structured sections exactly. Leave foreign projections alone.
function legacy(event, prior) {
  const { data, seq } = event;
  const sections = data.source.sections;
  if (data.source.form !== 'snapshot' || !Array.isArray(sections)) return;
  const keyOf = s => keys.find(key => s.name === specs[key].name && s.text !== pointer(key));
  if (!sections.some(keyOf)) return;
  const input = singleText(data);
  const intro = input?.match(/^<system-reminder>\nThe following information describes your current session[^\n]*\n\n/u)?.[0];
  const frame = rows => intro + escapeClose(rows.map(s => s.text).join('\n\n')) + '\n</system-reminder>';
  if (!intro || input !== frame(sections)) return;
  const next = sections.flatMap(s => {
    const key = keyOf(s);
    if (!key) return [s];
    if (prior[key] === s.text) return [];
    prior[key] = s.text;
    return [{ name: recordKind + ':history-' + key, text: historyHint(key, seq) }];
  });
  return replace(seq, { ...data, id: randomUUID(), content: [{ type: 'text', text: frame(next) }],
    source: { ...data.source, sections: next } });
}

// The same transaction retires obsolete bodies and installs their replacements.
// Compaction and resume are handled by inspecting surviving nodes, never by
// trusting an in-memory "last sent" digest.
export function syncModules(session, values, migrate = true) {
  const batch = [], held = {}, prior = {};
  for (const seq of session.surface.nodes) {
    const event = session.eventAt(seq);
    if (event?.type !== 'user/message') continue;
    const src = event.data.source;
    if (migrate && src?.kind === 'runtime-context' && original(session, event)) {
      const change = legacy(event, prior);
      if (change) batch.push(change);
      for (const key of keys) if (!src.sections?.some(s => s.name === specs[key].name)) delete prior[key];
    }
    if (src?.kind !== recordKind || !keys.includes(src.key) || !original(session, event)) continue;
    const key = src.key;
    const value = values[key];
    if (!held[key] && value?.text && value.text === src.text && JSON.stringify(value.paths) === JSON.stringify(src.paths)) {
      held[key] = { seq, text: src.text };
    } else {
      batch.push(replace(seq, message(historyHint(key, seq), { kind: recordKind + '-history' })));
    }
  }
  for (const key of keys) {
    const value = values[key];
    if (!value?.text || held[key]) continue;
    held[key] = { seq: session.seq + batch.length, text: value.text };
    batch.push(['user/message', currentRecord(key, value), { surfaceOp: 'append' }]);
  }
  if (batch.length) session.append(batch);
  return held;
}

export function installContextModules(ctx) {
  const readers = new Map(), committed = new WeakMap();
  ctx.on('agent/request', async ({ agent, signal }, next) => {
    const config = await next();
    const session = agent?.session;
    if (signal?.aborted || !supportsModules(session)) return config;
    committed.delete(session);
    try {
      const enabled = isDeepPtcSession(ctx, session) && !isSubagentSession(session);
      const values = {};
      if (enabled) for (const [key, read] of readers) values[key] = read({ agent });
      committed.set(session, syncModules(session, values, enabled));
    } catch (error) {
      ctx.logger?.warn?.('Deep PTC: using inline card snapshots (%s)', error.message);
    }
    return config;
  });
  return {
    register(key, read) {
      readers.set(key, read);
      return () => { if (readers.get(key) === read) readers.delete(key); };
    },
    inline(key, session, text) {
      const held = committed.get(session)?.[key];
      if (!held || held.text !== text || !session.surface.nodes.includes(held.seq)) return text;
      const event = session.eventAt(held.seq);
      return event?.data.source?.kind === recordKind && original(session, event) ? pointer(key) : text;
    },
  };
}

function supportsModules(session) {
  // currentBatchPublication accompanies atomic append. Let the system prompt
  // claim node zero before moving the first inline snapshot.
  return session && 'currentBatchPublication' in session &&
    typeof session.deriveEventMessage === 'function' &&
    session.surface?.nodes?.length > 0 &&
    session.eventAt(session.surface.nodes[0])?.type === 'system/message';
}
