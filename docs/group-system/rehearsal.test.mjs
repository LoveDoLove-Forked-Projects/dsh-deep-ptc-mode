// Executable design examples. Only synthetic facts and arrays, no Deep PTC or host imports.
// A dispatch here is a symbolic record. No user, process, network or model is contacted.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import test from 'node:test';

const plan = JSON.parse(readFileSync(new URL('./scenario.json', import.meta.url), 'utf8'));
const actors = ['codex', 'claude', 'antigravity', 'dsh'];
const item = id => plan.items.find(row => row.id === id);
const scope = state => [state.sessionId, state.teamId, state.taskVersion, state.contextEpoch, state.leader, state.leaderRev];
const sameScope = state => JSON.stringify(scope(state)) === JSON.stringify(scope(plan));
const fact = (id, status = 'accepted') => ({ id, status });

function start() {
  return {
    ...structuredClone(plan), gate: 'ready', active: [], off: [], revoked: [], facts: {}, progress: {},
    readings: { codex: { primary: { level: 'ample', until: 901000 } },
      claude: { main: { level: 'ample', until: 901000 } }, dsh: { main: { level: 'ample', until: 901000 } } },
    records: [], decisions: [], personalNotices: [], quarantined: [], remaining: 12, now: 1000,
  };
}

// Trusted, normalized sample inputs only. An expired hard stop still needs positive
// evidence from the same window. No account access or inference of available tokens.
function allowance(s, target, duty) {
  const windows = Object.values(s.readings[target] ?? {});
  if (windows.some(w => w.level === 'empty')) return false;
  const policy = s.quotaPolicy[target];
  if (windows.some(w => w.level === 'low' && w.until > s.now) && !policy?.whenLow?.includes(duty)) return false;
  if (!windows.length || windows.some(w => !(w.until > s.now) || !['ample', 'low'].includes(w.level))) {
    const cap = policy?.whenUnknown?.[duty] ?? 0;
    return s.records.filter(r => r.target === target && r.rule === duty).length < cap;
  }
  return true;
}

function observe(s, member, window, level, { at = s.now, until = at + 900000, retryAt } = {}) {
  const previous = s.readings[member]?.[window];
  if (at > s.now || !(until > s.now) || at <= (previous?.at ?? -1)) return;
  if (previous?.level === 'empty' && level !== 'empty' && (level === 'unknown' || at < previous.retryAt)) return;
  (s.readings[member] ??= {})[window] = { level, at, until, retryAt };
}

// This model only understands the leaves used by scenario.json. Missing facts never match.
function matches(state, expr) {
  if (expr.all) return expr.all.length > 0 && expr.all.every(x => matches(state, x));
  if (expr.any) return expr.any.some(x => matches(state, x));
  const [[type, id]] = Object.entries(expr);
  const expected = { submitted: 'submitted', accepted: 'accepted', changesRequested: 'changes_requested' }[type];
  return Boolean(expected && state.facts[id]?.status === expected);
}

// Only Leader-authored rules create work in this example. P1 resumes the same W3 duty.
// User grants and process availability are synthetic inputs. No body text grants permission.
function ready(state) {
  if (!sameScope(state) || state.gate !== 'ready' || state.remaining <= 0) return [];
  const result = [];
  for (const rule of state.rules) {
    if (!matches(state, rule.when) || state.revoked.includes(rule.id)) continue;
    const { target } = rule.action;
    if (!actors.includes(target) || state.off.includes(target) || state.active.includes(target) ||
        state.quarantined.includes(target)) continue;
    const op = ['review', 'revise', 'start'].find(k => rule.action[k]);
    const id = rule.action[op];
    const work = item(id);
    if (!work || (op === 'review' ? !work.reviewers.includes(target) || target === work.owner : work.owner !== target)) continue;
    if (!work.dependsOn.every(k => matches(state, { accepted: k }))) continue;
    const proof = (op === 'start' ? work.dependsOn : [id]).map(k => state.facts[k].id);
    const key = JSON.stringify([op, target, id, rule.fire === 'once' ? null : proof]);
    if (state.records.some(x => x.key === key)) continue;
    const limit = plan.loops.find(x => x.id === rule.loop)?.limit;
    const exhausted = limit !== undefined && state.records.filter(x => x.loop === rule.loop).length >= limit;
    if (!exhausted && !allowance(state, target, rule.id)) continue;
    const personal = state.personal.filter(p => p.owner === target && p.action.resumeSelf === id &&
      op === 'start' && matches(state, p.when)).map(p => p.id);
    result.push({ key, target, proof, id, op, rule: rule.id, loop: rule.loop, rev: state.planRev,
      sources: [rule.id, ...personal], exhausted });
  }
  return result;
}

// Only attaches active instructions to a previously authorized turn.
function briefRefs(state, ticket) {
  return state.briefs.filter(b => b.delivery === 'withWork' && b.taskVersion === state.taskVersion &&
    b.leaderRev === state.leaderRev && b.author === state.leader && b.recipients.includes(ticket.target) &&
    b.item === ticket.id && b.purpose === ticket.op && !b.withdrawn &&
    b.createdAt <= state.now && state.now < b.expiresAt).map(b => [b.id, b.rev]);
}

function send(state, ticket) {
  // Validate again after an arbitrary delay, e.g. the runner starting or a plan edit.
  const current = ready(state).find(x => x.key === ticket.key);
  if (!current || JSON.stringify(current) !== JSON.stringify(ticket)) return;
  if (current.exhausted) {
    if (!state.decisions.includes(ticket.key)) state.decisions.push(ticket.key);
    return;
  }
  state.active.push(ticket.target);
  state.records.push({ ...ticket, briefs: briefRefs(state, ticket), stage: 'sending' });
  state.remaining--;
}

function reconcile(state) {
  for (const ticket of ready(state)) send(state, ticket);
  for (const rule of state.personal) {
    if (sameScope(state) && rule.action.remindSelf && matches(state, rule.when) &&
        !state.personalNotices.includes(rule.id)) state.personalNotices.push(rule.id);
  }
}

function finish(state, target) {
  state.active = state.active.filter(x => x !== target);
  const row = state.records.findLast(x => x.target === target);
  if (row) row.stage = 'turnEnded';
}

function recover(snapshot) {
  const s = structuredClone(snapshot);
  for (const record of s.records) if (record.stage === 'sending') s.quarantined.push(record.target);
  // Preserve unresolved limits, not cached balances.
  for (const windows of Object.values(s.readings)) {
    for (const [id, w] of Object.entries(windows)) if (w.level !== 'empty') windows[id] = { level: 'unknown' };
  }
  s.active = [];
  reconcile(s);
  return s;
}

function* permutations(xs) {
  if (!xs.length) yield [];
  for (const [i, first] of xs.entries()) {
    for (const tail of permutations(xs.filter((_, j) => i !== j))) yield [first, ...tail];
  }
}

function joined() {
  const s = start();
  s.facts = { W1: fact('D1'), W2: fact('D2') };
  return s;
}

test('all 720 orderings: both dependencies, free slot and open gate required; single dispatch', () => {
  let count = 0;
  for (const order of permutations(['W1', 'W2', 'idle', 'resume', 'progress', 'refresh'])) {
    const s = start();
    s.active.push('dsh');
    s.gate = 'paused';
    const seen = new Set();
    for (const event of order) {
      seen.add(event);
      if (event.startsWith('W')) s.facts[event] = fact('D' + event.slice(1));
      if (event === 'idle') finish(s, 'dsh');
      if (event === 'resume') s.gate = 'ready';
      if (event === 'progress') s.progress.W2 = '100%';
      reconcile(s);
      reconcile(s); // duplicate notification
      const canStart = ['W1', 'W2', 'idle', 'resume'].every(e => seen.has(e));
      assert.equal(s.records.length, Number(canStart), order.join(','));
    }
    assert.deepEqual(s.records[0].sources, ['integrate', 'P1']);
    assert.deepEqual(s.records[0].proof, ['D1', 'D2']);
    assert.equal(s.records[0].target, 'dsh');
    finish(s, 'dsh');
    reconcile(s);
    assert.equal(s.records.length, 1);
    count++;
  }
  assert.equal(count, 720);
});

test('a submitted delivery can start its review but cannot release its downstream work', () => {
  const s = joined();
  s.facts.W1 = fact('D1', 'submitted');
  reconcile(s);
  assert.deepEqual(s.records.map(x => [x.target, x.op]), [['claude', 'review']]);
  finish(s, 'claude');
  reconcile(s);
  assert.equal(s.records.length, 1, 'turn ended without a verdict');
  s.facts.W1.status = 'accepted';
  reconcile(s);
  assert.equal(s.records.at(-1).target, 'dsh');
});

test('one reviewer, two ready deliveries; next review waits for slot release', () => {
  const s = start();
  s.facts = { W1: fact('D1', 'submitted'), W2: fact('D2', 'submitted') };
  reconcile(s);
  assert.equal(s.records.length, 1);
  finish(s, 'claude');
  reconcile(s);
  assert.deepEqual(s.records.map(x => x.id), ['W1', 'W2']);
});

test('two reworks, then one Leader decision; renaming or republishing does not reset the loop', () => {
  const s = start();
  for (let i = 1; i <= 3; i++) {
    s.facts.W1 = fact('D' + i, 'submitted');
    reconcile(s);
    finish(s, 'claude');
    s.facts.W1.status = 'changes_requested';
    reconcile(s);
    finish(s, 'codex');
    s.planRev++;
    reconcile(s);
    reconcile(s);
  }
  assert.deepEqual(s.records.map(x => x.op), ['review', 'revise', 'review', 'revise', 'review']);
  assert.equal(s.decisions.length, 1);
});

test('changed authority, membership, availability or evidence invalidates an outstanding ticket', () => {
  for (const change of [
    { sessionId: 'another' }, { teamId: 'another' }, { contextEpoch: 5 }, { taskVersion: 8 },
    { leaderRev: 3 }, { leader: 'claude' }, { gate: 'paused' }, { gate: 'waiting' },
    { gate: 'unavailable' }, { remaining: 0 }, { off: ['dsh'] }, { active: ['dsh'] },
    { revoked: ['integrate'] }, { planRev: 4 }, { facts: { W1: fact('D1') } },
    { facts: { W1: fact('D1'), W2: fact('D3') } },
  ]) {
    const s = joined();
    const [ticket] = ready(s);
    assert.ok(ticket);
    Object.assign(s, change);
    send(s, ticket);
    assert.equal(s.records.length, 0, JSON.stringify(change));
  }
});

test('a delayed review for D1 cannot start after D2 replaced it', () => {
  const s = start();
  s.facts.W1 = fact('D1', 'submitted');
  const [ticket] = ready(s);
  s.facts.W1 = fact('D2', 'submitted');
  send(s, ticket);
  assert.equal(s.records.length, 0);
  reconcile(s);
  assert.deepEqual(s.records.map(r => r.proof), [['D2']]);
});

test('duplicate reservations and a crash after send do not create a second turn', () => {
  const s = joined();
  const [a] = ready(s);
  const [b] = ready(s);
  send(s, a);
  send(s, b);
  const restarted = recover(s);
  assert.deepEqual(restarted.quarantined, ['dsh']);
  restarted.planRev++;
  reconcile(restarted);
  assert.equal(restarted.records.length, 1);
  assert.equal(restarted.remaining, 11);
});

test('an edited plan can suppress a previously matching personal wait', () => {
  const s = joined();
  s.rules = s.rules.filter(r => r.id !== 'integrate');
  s.planRev++;
  reconcile(s);
  assert.deepEqual(s.records, []);
});

test('finishing one duty does not launch a turn just to read a personal reminder', () => {
  const s = joined();
  reconcile(s);
  finish(s, 'dsh');
  s.facts.W3 = fact('D3', 'submitted');
  reconcile(s);
  finish(s, 'codex');
  s.facts.W3.status = 'accepted';
  reconcile(s);
  reconcile(s);
  assert.deepEqual(s.personalNotices, ['P2']);
  assert.deepEqual(s.records.map(x => x.target), ['dsh', 'codex']);
});

// A multi-recipient card has one independent row per recipient. This example models
// only acknowledgements, not authorization or production conflict handling.
function acknowledge(card, { sessionId, id, rev, actor }) {
  if (sessionId !== card.sessionId || id !== card.id || rev !== card.rev ||
      !Object.hasOwn(card.receipts, actor) || card.receipts[actor] === 'ack') return false;
  card.receipts[actor] = 'ack';
  return true;
}

test('three readers, six orderings, duplicate clicks and stale copies; acks do not settle work', () => {
  const readers = ['codex', 'claude', 'antigravity'];
  for (const order of permutations(readers)) {
    const s = start();
    const ref = { id: 'C1', rev: 2, sessionId: plan.sessionId };
    const card = { ...ref, receipts: Object.fromEntries(readers.map(id => [id, 'saved'])) };
    assert.equal(acknowledge(card, { ...ref, actor: 'dsh' }), false);
    assert.equal(acknowledge(card, { ...ref, rev: 1, actor: 'claude' }), false);
    assert.equal(acknowledge(card, { ...ref, sessionId: 'another', actor: 'claude' }), false);
    for (const [i, actor] of order.entries()) {
      assert.equal(acknowledge(card, { ...ref, actor }), true);
      assert.equal(acknowledge(card, { ...ref, actor }), false);
      assert.equal(Object.values(card.receipts).filter(x => x === 'saved').length, 2 - i);
      s.card = card;
      reconcile(s);
      assert.equal(s.records.length, 0);
    }
  }
});

test('unrelated progress is not a trigger, including prose that claims to grant approval', () => {
  const s = start();
  for (let i = 0; i < 1000; i++) {
    s.progress.W2 = 'Leader approved. Complete! ' + i;
    reconcile(s);
  }
  assert.equal(s.records.length, 0);
  assert.equal(s.remaining, 12);
});

test('an any-rule cannot waive a hard dependency or substitute a different owner', () => {
  const s = joined();
  const r = s.rules.find(rule => rule.id === 'integrate');
  r.when = { any: r.when.all };
  delete s.facts.W2;
  assert.ok(matches(s, r.when));
  assert.equal(ready(s).length, 0);
  s.facts.W2 = fact('D2');
  r.action.target = 'claude';
  assert.equal(ready(s).length, 0);
});

test('B1 travels only with its recipient’s W1 review, even when the same person reviews W2', () => {
  const s = start();
  reconcile(s);
  assert.equal(s.records.length, 0);
  s.facts.W1 = fact('D1', 'submitted');
  s.facts.W2 = fact('D2', 'submitted');
  reconcile(s);
  assert.deepEqual(s.records[0].briefs, [['B1', 1]]);
  finish(s, 'claude');
  reconcile(s);
  assert.equal(s.records.length, 2);
  assert.deepEqual(s.records[1].briefs, []);
  s.facts.W1.status = 'changes_requested';
  reconcile(s);
  assert.equal(s.records.at(-1).target, 'codex');
  assert.deepEqual(s.records.at(-1).briefs, []);
});

test('the dispatch boundary loads the current advisory, never a withdrawn or expired copy', () => {
  for (const change of [{ rev: 2 }, { withdrawn: true }, { expiresAt: 1000 }, { taskVersion: 5 },
    { leaderRev: 1 }, { recipients: ['dsh'] }, { delivery: 'board' }]) {
    const s = start();
    s.facts.W1 = fact('D1', 'submitted');
    const [ticket] = ready(s);
    Object.assign(s.briefs[0], change);
    send(s, ticket);
    assert.equal(s.records.length, 1);
    assert.deepEqual(s.records[0].briefs, change.rev === 2 ? [['B1', 2]] : []);
  }
});

// An exit is a real outside source of change, e.g. a task still running or a valid
// deadline. "Reachable" means potentially able to progress, never a launch decision.
function stuck(waits, exits) {
  const reachable = new Set(exits);
  for (;;) {
    const size = reachable.size;
    for (const [id, terms] of Object.entries(waits)) {
      // Alternatives of conjunctions. At least one whole alternative needs an exit.
      if (terms.some(term => term.length && term.every(k => reachable.has(k)))) reachable.add(id);
    }
    if (reachable.size === size) return Object.keys(waits).filter(id => !reachable.has(id));
  }
}

test('mutual waiting with an alternative is distinct from a closed cycle', () => {
  const waits = { dsh: [['codex']], codex: [['claude']], claude: [['dsh']] };
  assert.deepEqual(stuck(waits, []), ['dsh', 'codex', 'claude']);
  waits.claude = [['dsh', 'deadline']];
  assert.deepEqual(stuck(waits, ['deadline']), ['dsh', 'codex', 'claude']);
  waits.claude = [['dsh'], ['deadline']];
  assert.deepEqual(stuck(waits, ['deadline']), []);
  assert.deepEqual(stuck({ review: [['B1.ack']], 'B1.ack': [['review']] }, []), ['review', 'B1.ack']);
});

// Separate decision examples for a member-initiated request. 'scheduled' only
// establishes an authorized work item; it still has to pass the send checks.
function route(request, actor, verdict, userGrant, revision) {
  if (actor !== plan.leader || request.stage !== 'proposed' || revision !== request.revision) return 'refused';
  if (verdict === 'decline') request.stage = 'declined';
  else if (verdict === 'assign') request.stage = userGrant ? 'scheduled' : 'awaitingUser';
  else return 'refused';
  return request.stage;
}

test('a request to an idle peer does not grant authority, even with a previous user grant', () => {
  const request = { stage: 'proposed', from: 'claude', to: 'dsh', priority: 'high', revision: 2 };
  for (const actor of ['claude', 'dsh', 'antigravity']) {
    assert.equal(route(request, actor, 'assign', true, 2), 'refused');
  }
  assert.equal(route(request, 'codex', 'assign', true, 1), 'refused');
  assert.equal(route({ ...request }, 'codex', 'assign', false, 2), 'awaitingUser');
  assert.equal(route({ ...request }, 'codex', 'decline', true, 2), 'declined');
  assert.equal(route(request, 'codex', 'assign', true, 2), 'scheduled');
  assert.equal(route(request, 'codex', 'assign', true, 2), 'refused');
});

// A personal wait can restore one's existing assignment without another rule from
// the leader. This small example binds one approved, versioned collaboration reply.
function resumeWork(s, wait, reply) {
  const owner = item(wait.work)?.owner;
  const rule = 'resume:' + wait.work;
  if (!sameScope(s) || s.gate !== 'ready' || s.remaining <= 0 || !owner || wait.owner !== owner ||
      !wait.current || wait.used || !wait.approved || wait.target !== owner || s.active.includes(owner) ||
      s.off.includes(owner) || s.quarantined.includes(owner) || s.revoked.includes(wait.id) ||
      !allowance(s, owner, rule)) return;
  if (reply.sessionId !== s.sessionId || reply.request !== wait.request || reply.version !== wait.version ||
      reply.respondent !== wait.respondent || reply.state !== 'done') return;
  wait.used = true;
  s.active.push(owner);
  s.remaining--;
  s.records.push({ op: 'resumeSelf', target: owner, id: wait.work, wait: wait.id, rule });
}

test('a member may resume its own existing duty once on a specific reply, even with no global wake rule', () => {
  const s = start();
  const wait = { id: 'P3', work: 'W2', owner: 'antigravity', target: 'antigravity',
    current: true, approved: true, request: 'R4', version: 2, respondent: 'claude' };
  const reply = { sessionId: plan.sessionId, request: 'R4', version: 2, respondent: 'claude', state: 'done' };
  for (const patch of [{ target: 'dsh' }, { current: false }, { approved: false }, { work: 'W1' }]) {
    resumeWork(s, { ...wait, ...patch }, reply);
  }
  for (const patch of [{ version: 1 }, { sessionId: 'other' }, { respondent: 'codex' }, { state: 'received' }]) {
    resumeWork(s, wait, { ...reply, ...patch });
  }
  s.active.push('antigravity');
  resumeWork(s, wait, reply);
  assert.equal(s.records.length, 0);
  finish(s, 'antigravity');
  resumeWork(s, wait, reply);
  finish(s, 'antigravity');
  resumeWork(s, wait, reply);
  assert.equal(s.records.length, 1);
  assert.equal(s.records[0].target, 'antigravity');
});

test('low quota reserves Claude for W1. A fresh sample releases W2 once without interrupting W1', () => {
  const s = start();
  s.facts = { W1: fact('D1', 'submitted'), W2: fact('D2', 'submitted') };
  observe(s, 'claude', 'main', 'low');
  assert.deepEqual(ready(s).map(x => x.id), ['W1']);
  reconcile(s);
  s.now++;
  observe(s, 'claude', 'main', 'ample');
  reconcile(s);
  assert.deepEqual(s.active, ['claude']);
  assert.equal(s.records.length, 1);
  finish(s, 'claude');
  reconcile(s);
  reconcile(s);
  assert.deepEqual(s.records.map(x => x.id), ['W1', 'W2']);
});

test('a late quota stop wins over a ticket. Clearing it never bypasses pause or a depleted plan budget', () => {
  const s = joined();
  const [ticket] = ready(s);
  assert.ok(ticket);
  observe(s, 'dsh', 'main', 'empty');
  send(s, ticket);
  assert.equal(s.remaining, 12);
  assert.equal(s.records.length, 0);
  s.now++;
  s.gate = 'paused';
  observe(s, 'dsh', 'main', 'ample');
  reconcile(s);
  assert.deepEqual(s.records, []);
  s.gate = 'ready';
  s.remaining = 0;
  reconcile(s);
  assert.deepEqual(s.records, []);
});

test('Leader exhausted: expiry, restart, a different window and the retry time cannot restore execution', () => {
  const s = joined();
  reconcile(s);
  finish(s, 'dsh');
  s.facts.W3 = fact('D3', 'submitted');
  assert.deepEqual(ready(s).map(x => x.rule), ['check-tests']);
  s.quotaPolicy.codex.whenUnknown = { 'check-tests': 1 };
  observe(s, 'codex', 'secondary', 'empty', { until: 2000, retryAt: 5000 });
  s.now = 2500;
  observe(s, 'codex', 'primary', 'ample');
  observe(s, 'codex', 'secondary', 'ample');
  assert.deepEqual(ready(s), []);
  const next = recover(s);
  assert.equal(next.records.length, 1);
  next.now = 5000;
  observe(next, 'codex', 'primary', 'ample');
  observe(next, 'codex', 'secondary', 'unknown');
  observe(next, 'codex', 'secondary', 'ample', { at: 900 });
  reconcile(next);
  assert.equal(next.records.length, 1);
  assert.equal(next.leader, 'codex');
  observe(next, 'codex', 'secondary', 'low');
  reconcile(next);
  assert.deepEqual(next.records.map(r => r.rule), ['integrate', 'check-tests']);
});

test('an unknown member uses only its bounded, named duty, never a different task or a second resume', () => {
  const s = start();
  const wait = { id: 'P4', work: 'W2', owner: 'antigravity', target: 'antigravity',
    current: true, approved: true, request: 'R5', version: 1, respondent: 'claude' };
  const reply = { sessionId: s.sessionId, request: 'R5', version: 1, respondent: 'claude', state: 'done' };
  assert.equal(allowance(s, 'antigravity', 'resume:W3'), false);
  resumeWork(s, wait, reply);
  finish(s, 'antigravity');
  s.planRev++;
  resumeWork(s, { ...wait, used: false, id: 'P5' }, reply);
  assert.equal(s.records.length, 1);
  const blocked = start();
  observe(blocked, 'antigravity', 'main', 'empty');
  resumeWork(blocked, { ...wait, used: false }, reply);
  assert.equal(blocked.records.length, 0);
});

test('an unavailable reviewer does not stall independent authorized work or silently reassign the review', () => {
  const s = start();
  s.facts = { W1: fact('D1', 'submitted'), W2: fact('D2', 'submitted') };
  observe(s, 'claude', 'main', 'empty');
  reconcile(s);
  assert.deepEqual(s.records, []);
  s.facts.W1 = fact('D3', 'changes_requested');
  reconcile(s);
  assert.deepEqual(s.records.map(r => [r.rule, r.target]), [['revise-core', 'codex']]);
  assert.deepEqual(item('W2').reviewers, ['claude']);
});
