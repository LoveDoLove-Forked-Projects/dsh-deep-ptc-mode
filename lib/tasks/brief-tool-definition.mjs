// The task_brief tool: its schema and what each action does. lib/brief-context.mjs binds it to the
// installed runtime (briefToolDefinition).
import { versionFields } from '../cards/review-versions.mjs';
import { clarifyReview, reviewQuestions } from '../cards/cards-context.mjs';
import { sleepRuntime } from '../sleep/deep-sleep.mjs';
import { confirmBriefItems } from '../sleep/deep-sleep-state.mjs';
import { briefView as mobileBrief } from '../cards/card-text.mjs';
import { hostLanguage } from '../cards/decisions.mjs';
import { interventionRuntime } from '../interaction/intervention.mjs';
import { noteMobileView } from '../notify/mobile-view.mjs';
import { isSubagentSession, REPORT_TO_PARENT } from '../interaction/subagent-interaction.mjs';
import { acceptanceProgress } from './brief-progress.mjs';
import { MAX_MESSAGE, MAX_ITEMS, MAX_TEXT, REF, SECTIONS, allDone, applyUpdate, clip, coverage, openCoverage } from './task-brief.mjs';
import { changeText, readChange } from './brief-change.mjs';
import { messageContent } from './brief-text.mjs';
import { BRIEF_TOOL, isRecord, needsApproval } from './brief-state.mjs';
import { completeTask } from './brief-command.mjs';

// Deep sleep mode files the brief without item-by-item review: the user is away, and the deep-sleep
// confirmation card is the one approval they give. A brief filed from the panel stays the user's own.
const sleeping = session => { try { return sleepRuntime.read(session).on === true; } catch { return false; } };

async function assignTask(ctx, exec, args) {
  const target = typeof args.child === 'string' ? args.child.trim() : '';
  const title = clip(args.title, 120);
  if (!target || !title || !Array.isArray(args.items) || !args.items.length || args.items.length > MAX_ITEMS) {
    throw new Error('assign requires a direct child id, a title and 1–40 task items.');
  }
  const lines = args.items.map(item => {
    const text = clip(item?.text, MAX_TEXT);
    if (!text || !SECTIONS.includes(item.section) || item.section === 'question') {
      throw new Error('Each assignment item needs text and a goal, constraint, acceptance or context section.');
    }
    return '- ' + item.section + ': ' + text;
  });
  if (!args.items.some(item => item.section === 'goal')) throw new Error('Give the child at least one concrete goal.');
  const host = ctx.get('subagents');
  if (typeof host?.sendMessage !== 'function') throw new Error('Subagent message delivery is unavailable.');
  const childId = typeof host.resolveName === 'function' ? await host.resolveName(exec.agent, target, exec.signal) : target;
  const children = typeof host.listChildren === 'function' ? await host.listChildren(exec.agent.id, exec.signal)
    : (await host.listDescendants(exec.agent.id, exec.signal)).filter(row => row.depth === 1);
  if (!children.some(row => row.id === childId && row.mode === 'continuable')) {
    throw new Error('Choose one of your direct continuable subagents from list_agents.');
  }
  const text = ['[Deep PTC task assignment]', title, ...lines].join('\n');
  const messageId = await host.sendMessage(exec.agent, childId, [{ type: 'text', text }], { signal: exec.signal });
  return { child: childId, messageId, status: 'assigned' };
}

// The subagent's side of a direct talk with the user: an internal card for the parent.
async function reportTask(exec, args) {
  const session = exec.agent.session;
  if (!isSubagentSession(session)) throw new Error('report is for subagents: file the user’s words here with update.');
  if (interventionRuntime.report === undefined) throw new Error('Reports are not ready yet; use send_message to tell the parent');
  const items = (Array.isArray(args.items) ? args.items : []).slice(0, MAX_ITEMS).flatMap(item => {
    const text = clip(item?.text, MAX_TEXT);
    return text ? [{ section: SECTIONS.includes(item.section) ? item.section : 'context', text }] : [];
  });
  const result = await interventionRuntime.report(session, { title: clip(args.title, 120), items, summary: clip(args.summary, 400) });
  return { ...result, next: 'The parent sees this internal card. Now do what the user asked, and answer them here.' };
}

// The card states what changes and why, and ticked dependents start selected. Only its command applies
// the change (lib/brief-command.mjs); this call holds the turn until the user answers, so the model
// cannot work from a brief it is about to change.
async function proposeChange(api, exec, session, state, args) {
  if (state.revising) throw new Error('Revise ' + state.revising.item.id + ' first: the user is waiting for a new draft of that item');
  if (needsApproval(state)) throw new Error('The review card is still open: decide the items it asks about before proposing a change');
  // A card still waiting can be redrafted when the user's latest words change what should happen: it
  // keeps its id and its chat node, so the same card updates instead of stacking a second one.
  const open = isRecord(state.proposal) ? state.proposal : undefined;
  const proposal = { ...readChange(state, args), id: open?.id ?? 'p' + (state.rev + 1) };
  const rev = state.rev + 1;
  const anchor = open ? state.versions?.find(row => row.change?.id === open.id)?.anchor : undefined;
  await api.save(session, { ...state, rev, updatedTurn: state.turn, proposal }, undefined, anchor === undefined ? undefined : { anchor });
  if (api.read(session).rev !== rev) {
    throw new Error('The change card could not be stored: the conversation state did not advance. Tell the user in text what the change would be; do not post the same card again.');
  }
  api.waits?.add(exec, () => api.read(session).proposal?.id === proposal.id, 'brief-change:' + proposal.id);
  noteMobileView(exec, 'brief', () => mobileBrief(api.read(session), hostLanguage()));
  return { rev, proposal: proposal.id, kind: proposal.kind, target: proposal.target, rows: changeText(proposal), ...(open ? { redrafted: true } : {}),
    status: 'posted, waiting for the user to confirm the card',
    next: 'The user sees the card now and may clear any dependent row before confirming. The brief changes only after they click: do not do it yourself, and do not keep working on the revoked task until the answer arrives.' };
}

/** The task_brief tool, bound to the shared runtime at call time. */
export function toolDefinition(runtime) {
  const item = { type: 'object', additionalProperties: false, required: ['text'], properties: {
    id: { type: 'string', description: 'Existing item id (G1, C2, …) to reword; omit for a new item.' },
    ...versionFields({ text: { type: 'string', description: 'Exact task item to file if chosen.' } }, ['text']),
    section: { type: 'string', enum: SECTIONS, description: 'New items: goal, constraint, acceptance, context or question.' },
    text: { type: 'string', description: 'One self-contained fact in the user\'s language, up to 300 characters.' },
    quote: { type: 'string', description: 'The user\'s words this item restates, copied exactly from their message.' },
    from: { type: 'string', description: 'Message ref (m…) the quote is from; default: the newest message containing it.' },
    inferred: { type: 'boolean', description: 'true for an implicit need the user did not state; no quote.' },
  } };
  return {
    name: BRIEF_TOOL,
    resident: true,
    description: 'File the user\'s goals, constraints, acceptance criteria, context and open questions into this conversation\'s task brief, the checklist you work and verify against. update adds or rewords items and marks verified items done; when the user adds a task mid-way, file it with its acceptance criteria too, not only in the first round. change proposes revoking or replacing a task the user already confirmed mid-way (one they no longer want, or a different approach): list the target, the replacement wording, and every constraint or acceptance item that only served it with because: why it goes with it; the user confirms on a card and may keep any of them. update cannot reword or remove a confirmed item. Write each item’s question in the user’s language; offer usable versions with exact text, labels and consequences whenever more than one draft makes sense (quote the user verbatim, or mark inferred), marks items done, removes items and skips text with no task content; it returns any unfiled text. clarify asks the user to choose between plausible interpretations before any item is filed. read returns the brief with coverage; source returns a user message\'s original text, including condensed ones, in 6000-character pages; the reply names the next offset. assign sends a structured task card to one of your continuable direct subagents using its name or id from list_agents. Include only that child’s scope, constraints and acceptance criteria. report (subagents only) passes what the user told you directly to the parent as an internal card. complete archives the finished (or dropped) task to the project cards and empties the brief for the next task.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      questions: reviewQuestions,
      title: { type: 'string', description: 'assign: assignment title. report: the user’s request in one line. change: the card title, e.g. 把「导出 PDF」换成「导出 Word」.' },
      question: { type: 'string', description: 'change: the question the confirmation card asks, in the user’s language.' },
      target: { type: 'string', description: 'change: the item the user revoked or replaced (G2, C3, …).' },
      changes: { type: 'array', description: 'change: 1–40 rows. An existing id with text is reworded, without text revoked. A row without an id adds an item (section + text). Every dependent row needs because: why it only served the target.', items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', description: 'Existing item id to revoke or reword.' },
        section: { type: 'string', enum: SECTIONS.filter(section => section !== 'question'), description: 'New rows: goal, constraint, acceptance or context.' },
        text: { type: 'string', description: 'The replacement wording, or the text of a new item.' },
        because: { type: 'string', description: 'Why this item only served the revoked/replaced task; the card shows it.' },
      } } },
      child: { type: 'string', description: 'assign: name or id of your continuable direct subagent. Give a concrete goal and include scope limits and acceptance checks when relevant.' },
      action: { type: 'string', enum: ['update', 'read', 'source', 'clarify', 'complete', 'assign', 'report', 'change'] },
      status: { type: 'string', enum: ['done', 'dropped'], description: 'complete: done (default) or dropped when the user gave the task up.' },
      summary: { type: 'string', description: 'complete: one line on the outcome, up to 200 characters. report: how the user’s words change the assignment and what you will do.' },
      items: { type: 'array', items: item, description: 'Up to 40 items in the whole brief.' },
      done: { type: 'array', items: { type: 'string' }, description: 'Ids of items now finished and verified.' },
      remove: { type: 'array', items: { type: 'string' }, description: 'Ids of items no longer wanted.' },
      skip: { type: 'array', description: 'Spans of user text with no task content (greetings, filler).', items: { type: 'object', additionalProperties: false,
        required: ['quote'], properties: { quote: { type: 'string' }, from: { type: 'string' } } } },
      ref: { type: 'string', description: 'source: the message ref (m…).' },
      offset: { type: 'integer', description: 'source: character offset for a long message; the reply gives nextOffset while more remains.' },
    } },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const api = runtime.api;
      if (api === undefined) throw new Error('The task brief is not ready yet; try again in a moment');
      if (!api.enabled()) throw new Error('The task brief is turned off in settings');
      const session = exec.agent?.session;
      if (!session) throw new Error('No active conversation');
      if (args.action === 'report') return reportTask(exec, args);
      if (isSubagentSession(session) && args.action !== 'read' && args.action !== 'source') throw new Error(REPORT_TO_PARENT);
      if (args.action === 'assign') return assignTask(api.ctx, exec, args);
      const state = api.read(session);
      if (args.action === 'change') return proposeChange(api, exec, session, state, args);
      if (args.action === 'clarify' || (args.action === 'update' && args.questions !== undefined)) {
        if (sleeping(session)) {
          throw new Error('Deep sleep mode is on: file the brief items directly instead of opening a review card. They are filed confirmed, and the deep-sleep confirmation card is the only approval the user gives. Ask anything still open with deep_sleep action=ask.');
        }
        return clarifyReview('brief', args, exec);
      }
      if (args.action === 'read') {
        return { rev: state.rev, items: state.items, unfiled: openCoverage(state),
          messages: state.messages.map(message => ({ ref: message.ref, turn: message.turn, ...message.condensed ? { condensed: true } : {} })) };
      }
      if (args.action === 'source') {
        if (typeof args.ref !== 'string' || !REF.test(args.ref)) throw new Error('source needs ref, e.g. m42');
        const message = state.messages.find(row => row.ref === args.ref);
        let text = message?.text;
        try {
          const original = session.eventAt(Number(args.ref.slice(1)))?.data;
          if (original !== undefined) text = messageContent(original) || text;
        } catch { /* the folded copy */ }
        if (!text) throw new Error(`Unknown message ${args.ref}`);
        const offset = Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0;
        const page = text.slice(offset, offset + MAX_MESSAGE);
        const next = offset + page.length < text.length ? offset + page.length : undefined;
        return { ref: args.ref, text: page, offset, total: text.length,
          ...next === undefined ? {} : { nextOffset: next, remaining: text.length - next,
            next: 'Read the rest with task_brief action=source ref=' + args.ref + ' offset=' + next + '.' } };
      }
      if (args.action === 'complete') {
        const done = await completeTask(api, exec.agent, state, { status: args.status, summary: args.summary, title: args.title });
        return { archived: done.record ?? 'in this conversation', status: done.status, title: done.title,
          next: 'The brief is empty. File the next task when the user gives one.' };
      }
      if (args.action !== 'update') throw new Error('action must be update, read, source, clarify, complete or change');
      const revision = state.revising;
      if (revision && (args.done?.length || args.remove?.length || args.items?.length !== 1 || (args.items[0]?.id && args.items[0].id !== revision.item.id))) {
        throw new Error('Revise only ' + revision.item.id + ' using the user feedback: ' + revision.feedback);
      }
      const input = revision ? { ...args, items: [{ ...args.items[0], id: revision.item.id }] } : args;
      const base = revision ? { ...state, revising: undefined, items: [revision.item, ...state.items] } : state;
      const result = applyUpdate(base, input, state.turn);
      if (revision && result.rejected.length) throw new Error(result.rejected.join('; '));
      if (revision && result.brief === base) result.brief = { ...base, rev: state.rev + 1, updatedTurn: state.turn };
      if (result.brief !== state && sleeping(session)) result.brief = confirmBriefItems(result.brief);
      if (result.brief !== state) {
        await api.save(session, result.brief);
        // The fold runs as the record is appended: read the state back instead of predicting it (the
        // same rule lib/cards-tools.mjs follows). A projection that stopped advancing must not leave
        // the model believing a review card is on screen while the turn waits for an answer (#69).
        const stored = api.read(session);
        if (stored.rev !== result.brief.rev) {
          throw new Error('The review card could not be stored: the conversation state did not advance. Tell the user in text what the card asks; do not post the same card again.');
        }
        noteMobileView(exec, 'brief', () => mobileBrief(api.read(session), hostLanguage()));
      }
      if (result.brief !== state && needsApproval(result.brief)) {
        // The key is what the conversation view reports drawing, so the wait can tell "on screen" from
        // "never arrived" (lib/card-wait.mjs).
        api.waits?.add(exec, () => api.enabled() && needsApproval(api.read(session)), () => 'brief:' + api.read(session).rev);
      }
      const unfiled = openCoverage(result.brief);
      const progress = acceptanceProgress(result.brief);
      const addedGoals = result.brief.items.filter(item => result.changes.added.includes(item.id) && item.section === 'goal').map(item => item.id);
      const addedAcceptance = result.changes.added.some(id => id.startsWith('A'));
      return { rev: result.brief.rev, changes: result.text || 'none',
        ...progress.total > 0 ? { acceptance: `${progress.done}/${progress.total} verified${progress.open.length ? `; open ${progress.open.join(' ')}` : ''}` } : {},
        ...addedGoals.length > 0 && !addedAcceptance ? { missingAcceptance: `${addedGoals.join(' ')} arrived with no acceptance item. Add the check each new task must pass (section 'acceptance'; quote the user's words or mark it inferred), then verify it as the work finishes.` } : {},
        ...result.rejected.length ? { rejected: result.rejected } : {},
        ...unfiled.length ? { unfiled, next: 'File the unfiled text as items, or skip it if it holds no task content.' } : { coverage: 'every filed message is fully accounted for' },
        ...allDone(result.brief) && !needsApproval(result.brief) ? { finished: 'Every goal and acceptance item is done. Once the work is verified, call task_brief action=complete with a one-line summary.' } : {} };
    },
  };
}
