// The system prompt of a Deep PTC conversation stays fixed between compactions.
//
// DSH re-sends the whole system prompt (tens of thousands of tokens) whenever one section's text
// changes: turning a feature on or off, switching deep creative mode, a project setup step, the
// question-card switch. Here every section of a managed conversation is frozen at its baseline
// text when the prompt is assembled; lib/context-modules.mjs appends a short guidance change note
// instead. When a compaction makes the next request start a new cache series anyway, the baseline
// moves to the current sections and the host writes the new prompt once.
//
// The baseline is also kept as a plugin record, so a restarted DSH sends the same prompt bytes.
//
// The baseline is the prompt the model receives: the tool catalog folded (lib/tools/sdk-fold.mjs).
// While the row that folds it is still loading, prompts pass unfrozen, so a conversation never keeps
// the full catalog until its next compaction (#80).

import { randomUUID } from 'node:crypto';
import { foldAssembly, foldSettled } from '../tools/sdk-fold.mjs';

export const BASELINE_EVENT = 'plugin:dsh-deep-ptc-mode/prompt-baseline';

const VARIABLE = /\{\{([a-z][a-z0-9_]*)\}\}/gu;

/** Section texts as the host renders them; references to unset variables stay literal. */
export function renderSections(sections, variables = {}) {
  return sections.map(section => {
    const raw = typeof section.text === 'string' ? section.text : '';
    const text = section.interpolate === false ? raw : raw.replace(VARIABLE, (match, name) =>
      Object.hasOwn(variables, name) && typeof variables[name] === 'string' ? variables[name] : match);
    return { name: section.name, text };
  });
}

export const joinSections = sections => sections.map(section => section.text).filter(Boolean).join('\n\n');
const asMap = sections => Object.fromEntries(sections.filter(section => section.text).map(section => [section.name, section.text]));

function systemText(session) {
  const nodes = session.surface?.nodes ?? [];
  for (let index = nodes.length - 1; index >= 0; index--) {
    const event = session.eventAt(nodes[index]);
    if (event?.type !== 'system/message') continue;
    const content = event.data?.message?.content;
    const text = Array.isArray(content) ? content.map(block => block?.type === 'text' ? block.text : '').join('') : '';
    if (text) return text;
  }
  return undefined;
}

function savedBaseline(session) {
  if (typeof session.eventAt !== 'function' || !Number.isSafeInteger(session.seq)) return undefined;
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq);
    if (event?.type !== BASELINE_EVENT) continue;
    const data = event.data;
    if (typeof data?.id === 'string' && Array.isArray(data.sections) &&
        data.sections.every(row => typeof row?.name === 'string' && typeof row.text === 'string')) return data;
    return undefined;
  }
  return undefined;
}

/**
 * @param options - `enabled(session)`: whether to freeze this session's prompt; `record(session,
 *   type, data)`: the plugin-record writer; `seriesStart(agent)`: whether the next request starts a
 *   new cache series (defaults to DSH's own test).
 */
export function installPromptBaseline(ctx, { enabled, record, seriesStart = startsSeries }) {
  const states = new WeakMap();
  const pending = new WeakSet();
  const warn = (what, error) => ctx.logger?.warn?.('Deep PTC: %s (%s)', what, error?.message ?? error);

  // The record writer loads asynchronously: an unsaved baseline is retried on the next assembly.
  function save(session, state) {
    state.unsaved = true;
    try {
      if (record?.(session, BASELINE_EVENT, { id: state.id, sections: state.sections }) !== false) state.unsaved = false;
    } catch (error) { warn('the prompt baseline was not saved', error); }
  }

  function ensure(session, live) {
    let state = states.get(session);
    if (state) return state;
    const current = systemText(session);
    const saved = savedBaseline(session);
    if (saved && current !== undefined && joinSections(saved.sections) === current) {
      state = { id: saved.id, sections: saved.sections };
    } else {
      state = { id: randomUUID(), sections: live };
      save(session, state);
    }
    states.set(session, state);
    return state;
  }

  ctx.on('session/event', (session, event) => {
    if (event?.type === 'compaction/end' && event.data?.error === undefined && states.has(session)) pending.add(session);
  });

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    const session = context?.agent?.session;
    if (!Array.isArray(result?.sections) || !enabled(session) || !foldSettled()) return result;
    try {
      const folded = foldAssembly(result, context);
      const live = renderSections(folded.sections, folded.variables);
      const state = ensure(session, live);
      if (state.unsaved) save(session, state);
      state.live = live;
      state.target = result.sections;
      result.sections.splice(0, result.sections.length, ...state.sections.map(row => ({ ...row, interpolate: false })));
    } catch (error) { warn('the system prompt is not frozen for this request', error); }
    return result;
  });

  // Runs inside the host's compaction listener, so a compaction of this step has already happened.
  ctx.on('agent/pre-step', async (payload, next) => {
    const agent = payload?.agent, session = agent?.session;
    const state = session && states.get(session);
    if (state?.live && state.target && pending.has(session) && enabled(session) && seriesStart(agent)) {
      pending.delete(session);
      if (joinSections(state.live) !== joinSections(state.sections)) {
        state.id = randomUUID();
        state.sections = state.live;
        state.target.splice(0, state.target.length, ...state.live.map(row => ({ ...row, interpolate: false })));
        save(session, state);
      }
    }
    return next();
  });

  return {
    /** `{ id, baseline, live, names }` for the guidance channel, or undefined while unmanaged. */
    view(session) {
      const state = states.get(session);
      if (!state?.live) return undefined;
      const names = [...new Set([...state.live.map(row => row.name), ...state.sections.map(row => row.name)])];
      return { id: state.id, baseline: asMap(state.sections), live: asMap(state.live), names };
    },
    /** Stop freezing a session whose change notes cannot be delivered. */
    release(session) { states.delete(session); pending.delete(session); },
  };
}

/** DSH starts a new request series when the visible history changed in place since the last request. */
function startsSeries(agent) {
  const generation = agent?.requestSurfaceGeneration;
  return Number.isSafeInteger(generation) && generation !== agent.session?.surface?.contentGeneration;
}
