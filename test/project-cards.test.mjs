import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_PROMPT, PROJECT_FILE, blankDoc, mergeProposal, ordered, diffItems, parseDoc, promptCards, promptText, removeCard, serializeDoc, writeCard } from '../lib/project/project-cards.mjs';
import { createProjectStore } from '../lib/project/project-store.mjs';
import { blankProject, cardsContextText, command, foldProject, install, projectToolDefinition, sectionText, PROJECT_COMMAND, PROJECT_EVENT, PROPOSAL_EVENT, PROJECT_TOOL } from '../lib/project/project-context.mjs';
import { apply as applyProjectTool } from '../lib/project/project-tool.mjs';
import { deriveDeepPtc } from '../lib/preset/model.mjs';
import snapshot from '../lib/preset/preset.json' with { type: 'json' };
import { foldGuide } from '../lib/project/project-guide.mjs';

const at = '2026-11-17T12:00:00.000Z';

test('guide progress text retains running status until the host ends its turn', () => {
  const fold = (state, kind, text) => foldGuide(state, { data: { childId: 'guide', kind, text } });
  let state = fold({}, 'start');
  assert.equal(fold(state, 'assistant', 'Reading the project').guide.pending, true);
  state = fold(state, 'idle');
  assert.equal(fold(state, 'user', 'Continue').guide.pending, false);
  state = fold(state, 'running');
  assert.equal(state.guide.pending, true);
  assert.equal(fold(state, 'reset').guide, undefined);
});

test('a settled proposal keeps its turn and survives later workspace snapshots', () => {
  const record = { v: 1, id: 'P1', card: 'c1', title: 'Runtime', outcome: 'approved', created: false, change: 'v2 · c1 · ~R1',
    before: [{ id: 'R1', text: 'Node 22' }], after: [{ id: 'R1', text: 'Node 24' }] };
  let state = foldProject(blankProject(), { type: 'turn/start', data: { turn: 4 } });
  state = foldProject(state, { type: PROPOSAL_EVENT, data: record });
  assert.equal(state.settled.length, 1);
  assert.equal(state.settled[0].turn, 4, 'the approval is stamped with the turn it happened in');
  state = foldProject(state, { type: PROJECT_EVENT, data: { v: 1, cards: [], path: 'PROJECT-CARDS.md' } });
  assert.equal(state.turn, 4);
  assert.equal(state.settled.length, 1, 'a workspace snapshot keeps the archived approval');
  assert.equal(foldProject(state, { type: PROPOSAL_EVENT, data: { v: 1, id: 'PX', outcome: 'unknown' } }), state,
    'a malformed record changes nothing');
  for (let index = 2; index <= 30; index++) {
    state = foldProject(state, { type: PROPOSAL_EVENT, data: { ...record, id: 'P' + index, outcome: 'rejected' } });
  }
  assert.equal(state.settled.length, 30, 'the earliest receipt remains in history');
  assert.equal(state.settled.at(-1).id, 'P30');
});

test('competing proposals stay independent, can rebase and require fresh approval', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const path = store.target(project);
  const session = { id: 'main', header: { cwd: project } };
  const run = payload => host.handlers.get(PROJECT_COMMAND)({ agent: { session }, rawInput: JSON.stringify(payload) });
  await run({ op: 'submit', path, baseVersion: null, title: 'Runtime', items: ['Old A', 'Old B'] });
  const propose = (id, item, text) => projectToolDefinition().execute({
    action: 'propose', card: 'runtime', items: [{ id: item, text }],
  }, { agent: { session: { ...session, id } } });
  const a = await propose('main', 'R1', 'New A');
  const b = await propose('assistant', 'R2', 'New B');
  assert.equal(store.proposals(path).length, 2);
  assert.equal((await run({ op: 'approve', proposal: a.proposal })).kind, 'success');
  assert.equal((await run({ op: 'approve', proposal: b.proposal })).kind, 'error');
  assert.equal((await run({ op: 'rebase', proposal: b.proposal })).kind, 'success');
  assert.equal((await run({ op: 'approve', proposal: b.proposal })).kind, 'error');
  assert.equal((await run({ op: 'approve', proposal: store.proposals(path)[0].id })).kind, 'success');
  assert.deepEqual(store.read(path).doc.cards[0].items.map(item => item.text), ['New A', 'New B']);
});

test('a zero-depth ordinary fork may propose project settings, a delegated session may not (#114)', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const tool = projectToolDefinition();
  const agent = depth => ({ session: { id: 's' + depth, header: { cwd: project, parentSession: 'source', delegationDepth: depth } } });
  const propose = { action: 'propose', title: 'Runtime', items: ['Node'] };
  await assert.rejects(tool.execute(propose, { agent: agent(1) }), /Follow the parent/u);
  const fork = agent(0);
  await tool.execute({ action: 'setup', status: 'guiding', summary: 'Which runtime?' }, { agent: fork });
  const result = await tool.execute(propose, { agent: fork });
  assert.equal(result.proposal, 'P1');
  assert.equal(store.proposals(store.target(project)).length, 1);
});

test('another conversation sees project setup progress, pending drafts and user deferral', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const first = { session: { id: 'one', header: { cwd: project } } };
  const second = { session: { id: 'two', header: { cwd: project } } };
  const tool = projectToolDefinition();
  // The setup state rides in the snapshot; the system prompt rules never change with it.
  const rules = sectionText(host.ctx, store, { agent: second });
  const instruction = () => { assert.equal(sectionText(host.ctx, store, { agent: second }), rules); return cardsContextText(host.ctx, store, { agent: second }); };
  await tool.execute({ action: 'setup', status: 'guiding', summary: 'Which runtime?' }, { agent: first });
  assert.match(instruction(), /already underway/u);
  assert.equal((await tool.execute({ action: 'read' }, { agent: second })).setup.summary, 'Which runtime?');
  await tool.execute({ action: 'propose', title: 'Runtime', items: ['Node'] }, { agent: first });
  assert.match(instruction(), /pending setting proposals/u);
  await tool.execute({ action: 'setup', status: 'deferred' }, { agent: second });
  assert.match(instruction(), /user deferred/u);
  assert.equal((await tool.execute({ action: 'read' }, { agent: second })).proposals.length, 1);
});

function sampleDoc() {
  let doc = blankDoc();
  doc = writeCard(doc, { title: '技术栈', items: ['前端 React 18 + Vite', { text: '  测试用 node:test  ' }] }, at).doc;
  doc = writeCard(doc, { kind: 'features', items: ['对话卡片接口'] }, at).doc;
  doc = writeCard(doc, { kind: 'requirements', items: [{ text: '版本号 1.9.9' }, { text: '旧要求', status: 'superseded', by: 'Q1' }] }, at).doc;
  return doc;
}

test('the file round-trips and stays readable Markdown', () => {
  const doc = sampleDoc();
  const text = serializeDoc(doc);
  assert.match(text, /^<!-- deep-ptc:project-cards v1 next=R3,F2,Q3 -->/u);
  assert.match(text, /## 技术栈\n<!-- card id=c1 kind=setting category=other rev=1 updated=2026-11-17T12:00:00.000Z -->\n\n- \*\*R1\*\* 前端 React 18 \+ Vite\n- \*\*R2\*\* 测试用 node:test/u);
  assert.match(text, /- \*\*Q2\*\* \[superseded by Q1\] 旧要求/u);
  const { doc: back, warnings } = parseDoc(text);
  assert.deepEqual(back, doc);
  assert.deepEqual(warnings, []);
  // A hand edit with stray lines keeps the cards and reports the rest.
  const edited = parseDoc(`${text}\nrandom note\n- **R9** orphan`);
  assert.equal(edited.doc.cards.length, 3);
  assert.equal(edited.warnings.length, 2, "a stray note and an orphan item are both reported");
});

test('ids are stable, never reused, and cannot be claimed', () => {
  let doc = sampleDoc();
  const card = doc.cards[0];
  const edit = writeCard(doc, { id: card.id, items: [{ id: 'R2', text: '测试用 node:test，覆盖率 80%' }, { text: '新规则' }, { id: 'R77', text: '伪造 id' }], baseRev: 1 }, at);
  assert.deepEqual(edit.card.items.map(item => item.id), ['R2', 'R3', 'R4']);
  assert.deepEqual(edit.diff, { added: ['R3', 'R4'], removed: ['R1'], changed: ['R2'] });
  doc = edit.doc;
  assert.equal(writeCard(doc, { id: card.id, items: ['x'] }).card.items[0].id, 'R5', 'deleted R1 is not reused');
  assert.equal(writeCard(doc, { id: card.id, items: ['x'], baseRev: 1 }).conflict, true, 'a stale edit is refused');
  assert.match(removeCard(doc, 'features').error, /model/u);
  assert.equal(removeCard(doc, card.id).doc.cards.length, 2);
  assert.deepEqual(diffItems([{ id: 'R1', text: 'a' }], [{ id: 'R1', text: 'a' }]), { added: [], removed: [], changed: [] });
});

test('the prompt carries only the latest version, with editing rights by mode', () => {
  const doc = sampleDoc();
  const deep = promptText(doc, { deep: true, path: 'D:\\p\\PROJECT-CARDS.md' });
  assert.match(deep, /Only the newest snapshot applies/u);
  assert.match(deep, /project_cards propose/u);
  assert.match(deep, /retest affected behavior/u);
  assert.match(deep, /- \*\*R1\*\* 前端 React 18/u);
  const plain = promptText(doc, { deep: false });
  assert.match(plain, /read-only/u);
  assert.doesNotMatch(plain, /project_cards propose/u);
  assert.equal(promptText(undefined, { deep: false }), '', 'nothing for other modes without cards');
  assert.match(promptText(undefined, { deep: true }), /first visible reply, even on a small task/u);
  assert.match(promptText({ cards: doc.cards.filter(card => card.kind === 'features') }, { deep: true }), /Start setup yourself/u);
  assert.doesNotMatch(deep, /Start setup yourself/u);
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'dpt-project-'));
  const project = join(root, 'repo');
  mkdirSync(join(project, 'src'), { recursive: true });
  return { root, project, store: createProjectStore({ sidecar: join(root, 'dsh', 'storages', 'books.json') }) };
}

test('the store finds the file above a subfolder and keeps history outside the repo', () => {
  const { root, project, store } = workspace();
  // The search climbs past this test's folder to the system temp folder and the user's home. A
  // PROJECT-CARDS.md out there belongs to someone else: the test only requires none inside its folder.
  const outside = store.locate(root);
  assert.ok(outside === undefined || !outside.startsWith(root), 'nothing inside the test folder yet');
  assert.equal(store.locate(join(project, 'src')), outside);
  assert.equal(store.target(join(project, 'src')), outside ?? join(project, 'src', PROJECT_FILE));
  writeFileSync(join(project, PROJECT_FILE), serializeDoc(sampleDoc()));
  const path = store.locate(join(project, 'src'));
  assert.equal(path, join(project, PROJECT_FILE));
  const first = store.read(path);
  assert.equal(store.read(path), first, 'cached while unchanged');
  store.remember(path, first.doc.cards[0]);
  assert.equal(store.history(path, 'c1')[0].rev, 1);
  assert.ok(readFileSync(join(root, 'dsh', 'storages', 'books.json'), 'utf8').includes('"history"'));
  const proposal = store.propose(path, { card: 'card', items: [] });
  assert.equal(proposal.id, 'P1');
  assert.equal(store.propose(path, { card: 'card', items: ['x'] }).id, 'P2');
  assert.equal(store.proposals(path).length, 1, 'a newer proposal for the same card replaces the older one');
});

test('a nested workspace reads and writes its own cards, never its parent’s', async () => {
  const { project, store } = workspace();
  const child = join(project, 'child');
  mkdirSync(child, { recursive: true });
  writeFileSync(join(project, PROJECT_FILE), serializeDoc(sampleDoc()));
  const parentBytes = readFileSync(join(project, PROJECT_FILE), 'utf8');
  const host = fakeHost(true, [
    { id: 'parent', path: project, sessionIds: ['parent'] },
    { id: 'child', path: child, sessionIds: ['child'] },
  ]);
  await install(host.ctx, host.records, { store });
  const parent = { id: 'parent', header: { cwd: project } };
  const kid = { id: 'child', header: { cwd: child } };
  assert.match(cardsContextText(host.ctx, store, { agent: { session: parent } }), /前端 React 18/u);
  const kidCards = cardsContextText(host.ctx, store, { agent: { session: kid } });
  assert.equal(kidCards.includes('前端 React 18'), false, 'the nested workspace does not inherit the parent cards');
  assert.equal(kidCards.includes(join(child, PROJECT_FILE)), true, 'the snapshot names the nested workspace file');
  const run = payload => host.handlers.get(PROJECT_COMMAND)({ agent: { session: kid }, rawInput: JSON.stringify(payload) });
  await run({ op: 'refresh' });
  assert.equal(host.state.get(kid).path, join(child, PROJECT_FILE));
  assert.equal(host.state.get(kid).exists, false);
  assert.equal((await projectToolDefinition().execute({ action: 'read' }, { agent: { session: kid } })).path, join(child, PROJECT_FILE));
  const saved = await run({ op: 'submit', path: join(child, PROJECT_FILE), baseVersion: null, title: 'Child rules', items: ['只在子工作区生效'] });
  assert.equal(saved.kind, 'success');
  assert.match(readFileSync(join(child, PROJECT_FILE), 'utf8'), /只在子工作区生效/u);
  assert.equal(readFileSync(join(project, PROJECT_FILE), 'utf8'), parentBytes, 'the parent file is untouched');
});

test('each conversation chooses which related workspaces’ cards it reads', async () => {
  const { root, project, store } = workspace();
  const child = join(project, 'child');
  const grand = join(child, 'grand');
  const sibling = join(root, 'sibling');
  for (const folder of [grand, sibling]) mkdirSync(folder, { recursive: true });
  const only = text => serializeDoc(writeCard(blankDoc(), { title: 'Rules', items: [text] }, at).doc);
  writeFileSync(join(root, PROJECT_FILE), only('TOP-ONLY'));
  writeFileSync(join(project, PROJECT_FILE), only('SELF-ONLY'));
  writeFileSync(join(child, PROJECT_FILE), only('CHILD-ONLY'));
  writeFileSync(join(grand, PROJECT_FILE), only('GRAND-ONLY'));
  writeFileSync(join(sibling, PROJECT_FILE), only('SIBLING-ONLY'));
  const host = fakeHost(true, [root, project, child, grand, sibling].map((path, index) => ({ id: 'w' + index, path, title: 'w' + index, sessionIds: [] })));
  await install(host.ctx, host.records, { store });
  const one = { id: 'one', header: { cwd: project } };
  const two = { id: 'two', header: { cwd: project } };
  const prompt = session => cardsContextText(host.ctx, store, { agent: { session } });
  const run = (session, payload) => host.handlers.get(PROJECT_COMMAND)({ agent: { session }, rawInput: JSON.stringify(payload) });

  // By default: the own cards and the nested workspaces', never the parent's or a sibling's.
  let text = prompt(one);
  for (const word of ['SELF-ONLY', 'CHILD-ONLY', 'GRAND-ONLY']) assert.ok(text.includes(word), word);
  for (const word of ['TOP-ONLY', 'SIBLING-ONLY']) assert.equal(text.includes(word), false, word);
  assert.match(text, /# Linked project cards/u);

  // The view lists the family with card counts.
  await run(one, { op: 'refresh' });
  const family = host.state.get(one).family;
  assert.equal(family.self, project);
  assert.deepEqual(family.nodes.map(node => node.path).sort(), [root, project, child, grand, sibling].sort());
  assert.equal(family.nodes.find(node => node.path === child).parent, project);
  assert.equal(family.nodes.find(node => node.path === sibling).cards, 1);

  // Conversation one adds the parent and drops the grandchild; conversation two is unaffected.
  assert.equal((await run(one, { op: 'access', include: [root], exclude: [grand], noChildren: false })).kind, 'success');
  text = prompt(one);
  for (const word of ['SELF-ONLY', 'CHILD-ONLY', 'TOP-ONLY']) assert.ok(text.includes(word), word);
  assert.equal(text.includes('GRAND-ONLY'), false);
  assert.ok(prompt(two).includes('GRAND-ONLY') && !prompt(two).includes('TOP-ONLY'), 'the choice belongs to one conversation');
  assert.deepEqual(host.state.get(one).access, { include: [root], exclude: [grand], noChildren: false });

  // Each level covers only itself: nested workspaces need a tick too.
  await run(two, { op: 'access', include: [grand], noChildren: true });
  text = prompt(two);
  assert.ok(text.includes('SELF-ONLY') && text.includes('GRAND-ONLY'));
  assert.equal(text.includes('CHILD-ONLY'), false);

  // The model reads linked cards read-only and still writes only its own file.
  const read = await projectToolDefinition().execute({ action: 'read' }, { agent: { session: two } });
  assert.equal(read.path, join(project, PROJECT_FILE));
  assert.deepEqual(read.linked.map(row => row.path), [join(grand, PROJECT_FILE)]);
  assert.equal(read.linked[0].readOnly, true);

  // A later workspace snapshot keeps the choice; a malformed request changes nothing.
  await run(one, { op: 'refresh' });
  assert.deepEqual(host.state.get(one).access.include, [root]);
  assert.equal((await run(one, { op: 'access', include: 'nope' })).kind, 'error');
});

test('a conversation in a workspace subfolder still sees that workspace’s cards', async () => {
  const { project, store } = workspace();
  writeFileSync(join(project, PROJECT_FILE), serializeDoc(sampleDoc()));
  const host = fakeHost(true, [{ id: 'only', path: project, sessionIds: [] }]);
  await install(host.ctx, host.records, { store });
  const session = { id: 'deep-in-src', header: { cwd: join(project, 'src') } };
  assert.match(cardsContextText(host.ctx, store, { agent: { session } }), /前端 React 18/u);
});

test('without a workspace registry the nearest file above the conversation still applies', async () => {
  const { project, store } = workspace();
  writeFileSync(join(project, PROJECT_FILE), serializeDoc(sampleDoc()));
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const session = { id: 'legacy', header: { cwd: join(project, 'src') } };
  assert.match(cardsContextText(host.ctx, store, { agent: { session } }), /前端 React 18/u);
});

function fakeHost(deep = true, workspaces = undefined) {
  const state = new Map();
  const handlers = new Map();
  const tools = new Map();
  let projection;
  const ctx = {
    logger: { warn() {} }, effect(register) { const dispose = register(); return () => dispose?.(); },
    get: name => name === 'agentPresets' ? { presetForSession: () => deep ? 'deep-ptc' : 'standard' }
      : name === 'workspaceRegistry' && workspaces !== undefined ? { list: () => workspaces } : undefined,
    sessionProjections: { async register(definition) { projection = definition; return { stateOf: session => state.get(session), dispose() {} }; } },
    commands: { register(definition) { handlers.set(definition.name, definition.handler); } },
    tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name); } },
  };
  // Fold records the way the host does, so a settled approval stays beside the latest workspace snapshot.
  const records = async () => (session, type, value) => {
    const current = state.get(session) ?? projection.init();
    state.set(session, projection.apply(current, { type, data: value }));
  };
  return { ctx, state, handlers, tools, records };
}

test('the user edits setting cards; the model proposes and the user approves', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const session = { id: 's1', header: { cwd: project } };
  const run = payload => {
    const path = store.target(project);
    const baseVersion = host.state.get(session)?.fileVersion ?? null;
    return host.handlers.get(PROJECT_COMMAND)({ agent: { session }, rawInput: JSON.stringify({ path, baseVersion, ...payload }) });
  };

  const created = await run({ op: 'submit', title: '代码规范', items: ['用两个空格缩进'] });
  assert.equal(created.kind, 'success');
  assert.match(created.text, /^v1 · /u);
  assert.match(readFileSync(join(project, PROJECT_FILE), 'utf8'), /\*\*R1\*\* 用两个空格缩进/u);
  const id = host.state.get(session).cards[0].id;

  const tool = projectToolDefinition();
  await assert.rejects(() => tool.execute({ action: 'write', card: 'card', items: [] }, { agent: { session } }), /features, requirements or tasks/u);
  const proposed = await tool.execute({ action: 'propose', card: id, items: [{ id: 'R1', text: '使用两个空格缩进，禁止 Tab。' }], reason: '润色' }, { agent: { session } });
  assert.equal(host.tools.has(PROJECT_TOOL), false, 'the tool is not registered profile-wide');
  assert.equal(proposed.proposal, 'P1');
  assert.equal(host.state.get(session).proposals.length, 1);
  assert.match(readFileSync(join(project, PROJECT_FILE), 'utf8'), /用两个空格缩进$/mu, 'nothing changes before approval');

  const approved = await run({ op: 'approve', proposal: 'P1' });
  assert.match(approved.text, /^v2 · .* ~R1$/u);
  assert.match(readFileSync(join(project, PROJECT_FILE), 'utf8'), /禁止 Tab/u);
  assert.equal(host.state.get(session).proposals.length, 0);
  assert.equal(host.state.get(session).history[id][0].rev, 1, 'the previous version is kept');

  const rolled = await run({ op: 'rollback', card: id, rev: 1, baseRev: 2 });
  assert.match(rolled.text, /^v3 /u);
  assert.equal((await run({ op: 'submit', card: id, items: ['x'], baseRev: 2 })).kind, 'error', 'stale edits are refused');

  // The model's own cards: written directly, never edited from the view.
  const written = await tool.execute({ action: 'write', card: 'features', items: [{ text: '特点卡片视图' }] }, { agent: { session } });
  const repeated = await tool.execute({ action: 'write', card: 'features', items: [{ id: 'F1', text: '特点卡片视图' }] }, { agent: { session } });
  assert.deepEqual(repeated, { card: written.card, rev: written.rev, changes: 'none' });
  assert.equal(written.rev, 1);
  await tool.execute({ action: 'write', card: 'features', mode: 'append', items: [{ text: '润色提交' }] }, { agent: { session } });
  const features = host.state.get(session).cards.find(card => card.kind === 'features');
  assert.deepEqual(features.items.map(item => item.id), ['F1', 'F2']);
  assert.equal((await run({ op: 'submit', card: 'features', items: ['hack'], baseRev: 2 })).kind, 'error');
  assert.equal((await run({ op: 'delete', card: 'features' })).kind, 'error');
});

test('only Deep PTC conversations in the workspace read or edit the cards', async () => {
  const { project, store } = workspace();
  writeFileSync(join(project, PROJECT_FILE), serializeDoc(sampleDoc()));
  const plain = fakeHost(false);
  const context = { agent: { session: { id: 'x', header: { cwd: join(project, 'src') } } } };
  // A standard/ptc conversation in the same workspace must not receive the rules or the cards.
  assert.equal(sectionText(plain.ctx, store, context), '');
  assert.equal(cardsContextText(plain.ctx, store, context), '');
  assert.match(sectionText(fakeHost(true).ctx, store, context), /project_cards propose/u);
  assert.equal(sectionText(plain.ctx, store, { agent: { session: { header: { cwd: tmpdir() } } } }), '');
  const refused = await command({ ctx: plain.ctx, store, publish: async () => {}, enabled: () => true }, context.agent.session, '{"op":"refresh"}');
  assert.equal(refused.kind, 'error');
  const off = await command({ ctx: fakeHost(true).ctx, store, publish: async () => {}, enabled: () => false }, context.agent.session, '{"op":"refresh"}');
  assert.match(off.text, /turned off/u);
});

test('external edits invalidate old drafts and proposals without removing surrounding Markdown', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const session = { id: 'external-edit', header: { cwd: project } };
  const path = store.target(project);
  const run = request => host.handlers.get(PROJECT_COMMAND)({ agent: { session }, rawInput: JSON.stringify({ path, ...request }) });
  writeFileSync(path, serializeDoc(sampleDoc()), 'utf8');
  await run({ op: 'refresh' });
  const original = host.state.get(session);
  const card = original.cards.find(row => row.kind === 'setting');
  const draft = { op: 'submit', card: card.id, baseRev: card.rev, baseVersion: original.fileVersion, items: [{ id: 'R1', text: 'Draft' }] };
  const proposal = await projectToolDefinition().execute({ action: 'propose', card: card.id, items: [{ id: 'R1', text: 'Proposal' }] }, { agent: { session } });
  const external = readFileSync(path, 'utf8').replace('- **R1** 前端 React 18 + Vite', '> Keep this note.\n- **R1** External edit');
  writeFileSync(path, external, 'utf8');

  assert.match((await run(draft)).text, /file changed/u);
  assert.match((await run({ op: 'approve', proposal: proposal.proposal })).text, /card changed/u);
  assert.equal(readFileSync(path, 'utf8'), external);
  const latest = host.state.get(session);
  assert.equal((await run({ ...draft, baseVersion: latest.fileVersion })).kind, 'success');
  assert.match(readFileSync(path, 'utf8'), /> Keep this note\.\n- \*\*R1\*\* Draft/u);
});

test('the tool is a Deep PTC preset row and honours the settings switch', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  let on = true;
  await install(host.ctx, host.records, { store, enabled: () => on });
  const rows = options => deriveDeepPtc(snapshot, { environment: 'powershell', ...options }, 'win32').preset.plugins.map(row => row.name);
  assert.ok(rows({}).includes('dsh-deep-ptc-mode/project-tool'));
  assert.ok(!rows({ projectCards: false }).includes('dsh-deep-ptc-mode/project-tool'), 'off in settings: not in new sessions');
  assert.ok(!rows({ safeMode: true }).includes('dsh-deep-ptc-mode/project-tool'));
  const registered = new Map();
  applyProjectTool({ effect: fn => fn(), tools: { register: definition => { registered.set(definition.name, definition); return () => {}; } } });
  const tool = registered.get(PROJECT_TOOL);
  assert.equal(tool.resident, true, 'the project tool keeps its schema in the PTC SDK');
  const session = { id: 's9', header: { cwd: project } };
  assert.deepEqual((await tool.execute({ action: 'read' }, { agent: { session } })).cards, []);
  on = false;
  await assert.rejects(() => tool.execute({ action: 'read' }, { agent: { session } }), /turned off/u);
});

test('a proposal carries only changes; omitted items stay and removals are explicit', () => {
  const card = { id: 'c1', items: [{ id: 'R1', text: 'a' }, { id: 'R2', text: 'b' }, { id: 'R3', text: 'c' }] };
  assert.deepEqual(mergeProposal(card, [{ id: 'R2', text: 'B' }, { text: 'd' }], ['R3']).items,
    [{ id: 'R1', text: 'a' }, { id: 'R2', text: 'B' }, { text: 'd' }]);
  assert.deepEqual(mergeProposal(card, []).items, card.items, 'nothing sent, nothing lost');
  assert.match(mergeProposal(card, [], ['R9']).error, /R9/u);
  assert.match(mergeProposal(card, [{ id: 'R1', text: 'x' }], ['R1']).error, /both/u);
  assert.match(mergeProposal(undefined, [], ['R1']).error, /existing/u);
  assert.deepEqual(mergeProposal(undefined, [{ text: 'new' }]).items, [{ text: 'new' }]);
});

test('setting cards group by category, ahead of the model records, in the file and the prompt', () => {
  let doc = sampleDoc();
  doc = writeCard(doc, { title: '禁止事项', category: 'constraints', items: ['不改公共 API'] }, at).doc;
  doc = writeCard(doc, { title: 'Stack', category: 'stack', items: ['Node 24'] }, at).doc;
  assert.deepEqual(ordered(doc.cards).map(card => card.title), ['Stack', '禁止事项', '技术栈', 'Implemented features / 已实现功能', 'User requirements / 用户要求']);
  assert.equal(writeCard(doc, { id: 'stack', items: ['Node 24'] }).card.category, 'stack', 'an edit keeps the category');
  assert.equal(writeCard(doc, { title: 'x', category: 'weird', items: ['y'] }).card.category, 'other');
  const back = parseDoc(serializeDoc(doc)).doc;
  assert.deepEqual(back.cards.map(card => card.category), ['stack', 'constraints', 'other', undefined, undefined]);
  const text = promptText(doc, { deep: true });
  assert.ok(text.indexOf('## Settings: Stack and environment') < text.indexOf('## Settings: Constraints'));
  assert.ok(text.indexOf('## Settings: Other') < text.indexOf('## Records kept by Deep PTC'));
});

test('an oversized prompt leaves out whole cards, settings first, and names the rest', () => {
  let doc = blankDoc();
  const long = n => Array.from({ length: 12 }, (_, index) => `${n} rule ${index} ${'x'.repeat(400)}`);
  for (let index = 0; index < 16; index++) doc = writeCard(doc, { title: `Rules ${index}`, category: 'code', items: long(index) }).doc;
  doc = writeCard(doc, { kind: 'features', items: ['records come last'] }).doc;
  const text = promptCards(doc, { deep: true });
  assert.ok(text.length <= MAX_PROMPT);
  assert.match(text, /### Rules 0 \(rules-0, setting/u, 'the first setting card is kept');
  assert.match(text, /more card\(s\) not shown here: .*\(features\)\. Read them with project_cards read/u);
  for (const block of text.split('\n### ').slice(1, -1)) {
    if (block.startsWith('Rules')) assert.equal(block.split('\n').filter(row => /rule \d+/u.test(row)).length, 12, 'no card is cut in half');
  }
});

test('long omitted titles and ids fit in the project snapshot budget', () => {
  let doc = blankDoc();
  for (let i = 0; i < 45; i++) {
    doc = writeCard(doc, { title: 'Rules ' + String(i).padStart(2, '0') + ' ' + 'a'.repeat(48),
      items: Array.from({ length: 10 }, (_, j) => 'item ' + j + ' ' + 'x'.repeat(465)) }).doc;
  }
  const snapshot = promptCards(doc, { deep: true });
  assert.ok(snapshot.length <= MAX_PROMPT);
  assert.ok(promptCards(doc, { deep: true, path: 'x'.repeat(20_000) }).length <= MAX_PROMPT);
  assert.match(snapshot, /and \d+ more\. Read them with project_cards read/u);
});

test('the server tells the model about the user\'s edits in a structured form; the rules stay cached', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const delivered = [];
  const session = { id: 'n1', header: { cwd: project } };
  const agent = { session, steer: message => delivered.push(message) };
  const run = payload => host.handlers.get(PROJECT_COMMAND)({ agent,
    rawInput: JSON.stringify({ serverNotice: true, path: store.target(project), baseVersion: host.state.get(session)?.fileVersion ?? null, ...payload }) });
  const context = { agent };

  const created = await run({ op: 'submit', title: '代码规范', category: 'conventions', items: ['用两个空格缩进'] });
  assert.match(created.text, /^\[dpt:notified\] v1 · /u, 'the code tells the view the model already knows');
  const notice = delivered.at(-1);
  assert.equal(notice.source.kind, 'deep-ptc-project');
  assert.equal(notice.source.form, 'notice');
  assert.match(notice.content[0].text, /^\[Project cards: the user created setting card \S+ «代码规范», rev 1: \+R1\]$/mu);
  assert.doesNotMatch(notice.content[0].text, /用两个空格缩进/u, 'the notice names ids; the cards live in the snapshot');

  const rules = sectionText(host.ctx, store, context);
  const tool = projectToolDefinition();
  await tool.execute({ action: 'write', card: 'features', items: [{ text: '特点卡片视图' }] }, { agent });
  assert.equal(sectionText(host.ctx, store, context), rules, 'a model write leaves the system prompt unchanged');
  // Record cards are not injected: the snapshot lists them by index, and the model reads one on demand.
  assert.match(cardsContextText(host.ctx, store, context), /^# Project cards \(.*\) — current version[\s\S]*Records kept by Deep PTC \(index only\)\n- .*\(features, features, rev 1\): 1 item\(s\); read with project_cards read card=features/mu);
  assert.doesNotMatch(cardsContextText(host.ctx, store, context), /特点卡片视图/u);

  const asked = await run({ op: 'question', card: 'features', item: 'F1', question: '这个视图真的实现了吗？' });
  assert.match(asked.text, /^\[dpt:notified\]/u);
  assert.match(delivered.at(-1).content[0].text, /the user questions F1 in features card features[\s\S]*Question: «这个视图真的实现了吗？»/u);

  const guide = await run({ op: 'ask', kind: 'guide-more' });
  assert.match(guide.text, /^\[dpt:notified\]/u);
  assert.match(delivered.at(-1).content[0].text, /^\[Project cards: the user asks you to help refine the project cards\]/u);

  const id = host.state.get(session).cards.find(card => card.kind === 'setting').id;
  await tool.execute({ action: 'propose', card: id, items: [{ id: 'R1', text: '用两个空格缩进，禁止 Tab' }] }, { agent });
  assert.doesNotMatch(delivered.at(-1).content[0].text, /ask_user/u, 'setup follows the active question tool');
  const rejected = await run({ op: 'reject', proposal: 'P1' });
  assert.match(rejected.text, /^\[dpt:notified\] rejected/u);
  assert.match(delivered.at(-1).content[0].text, /rejected proposal P1 for «代码规范»[\s\S]*Do not re-propose it unchanged/u);

  // Without a steerable agent nothing is delivered and the plain text lets the view send its message.
  const plain = await host.handlers.get(PROJECT_COMMAND)({ agent: { session }, rawInput: JSON.stringify({ op: 'ask', kind: 'guide-first' }) });
  assert.equal(plain.text, 'asked');
  const count = delivered.length;
  const legacy = await run({ op: 'ask', kind: 'guide-first', serverNotice: false });
  assert.equal(legacy.text, 'asked');
  assert.equal(delivered.length, count, 'a cached client supplies its own message');
});

test('project cards and conversation cards are not capped at a small number', () => {
  let doc = blankDoc();
  for (let index = 0; index < 120; index++) {
    const result = writeCard(doc, { title: `Card ${index}`, items: [`rule ${index}`] });
    assert.equal(result.error, undefined, `card ${index}`);
    doc = result.doc;
  }
  assert.equal(doc.cards.length, 120);
});

test('an approval from another project view wakes its author and archives the preview in the originating conversation', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  const messages = [];
  const author = { session: { id: 'author', header: { cwd: project } }, steer: m => messages.push(m) };
  const reviewer = { session: { id: 'reviewer', header: { cwd: project } }, steer() {} };
  const registry = { list: () => [author, reviewer], get: id => [author, reviewer].find(a => a.session.id === id) };
  const get = host.ctx.get;
  host.ctx.get = name => name === 'agents' ? registry : get(name);
  await install(host.ctx, host.records, { store });
  host.state.set(author.session, { ...blankProject(), turn: 3 });
  host.state.set(reviewer.session, { ...blankProject(), turn: 8 });
  for (const op of ['reject', 'approve']) {
    const exec = { agent: author, callId: op, signal: AbortSignal.timeout(2000) };
    const { proposal } = await projectToolDefinition().execute({ action: 'propose', title: 'Runtime', items: ['Node'] }, exec);
    // The author's next step waits at its gate for the proposal (a waiting source), not inside a tool.
    const applied = await host.handlers.get(PROJECT_COMMAND)({ agent: reviewer, rawInput: JSON.stringify({ op, proposal, serverNotice: true }) });
    assert.equal(applied.kind, 'success');
    const row = host.state.get(author.session).settled.at(-1);
    assert.deepEqual([row.turn, row.id, row.after[0].id], [3, proposal, 'R1']);
    assert.equal(host.state.get(reviewer.session).settled.length, 0);
    assert.match(messages.at(-1).content[0].text, new RegExp(op));
  }
});

test('approving an edited proposal writes exactly the edited rows and keeps them in its receipt', async () => {
  const { project, store } = workspace(), host = fakeHost();
  await install(host.ctx, host.records, { store });
  const session = { id: 'edit', header: { cwd: project } }, agent = { session };
  const { proposal } = await projectToolDefinition().execute({ action: 'propose', title: 'Draft', items: ['Original'] }, { agent });
  const edit = { title: 'Revised', category: 'workflow', items: [{ text: 'Selected records only' }] };
  const result = await host.handlers.get(PROJECT_COMMAND)({ agent, rawInput: JSON.stringify({ op: 'approve', proposal, edit }) });
  assert.equal(result.kind, 'success');
  const saved = store.read(store.target(project)).doc.cards[0];
  assert.equal(saved.title, edit.title);
  assert.equal(saved.items[0].text, edit.items[0].text);
  assert.deepEqual(host.state.get(session).settled[0].after, saved.items);
});

test('each project version rebases from the same original card and only the reviewed delta is written', async () => {
  const { project, store } = workspace(), host = fakeHost();
  await install(host.ctx, host.records, { store });
  const path = store.target(project), session = { id: 'versions', header: { cwd: project } }, agent = { session };
  const run = data => host.handlers.get(PROJECT_COMMAND)({ agent, rawInput: JSON.stringify({ path, baseVersion: host.state.get(session)?.fileVersion ?? null, ...data }) });
  await run({ op: 'submit', title: 'Report', items: ['Daily', 'Keep source'] });
  const card = store.read(path).doc.cards[0].id;
  const question = 'Which report schedule should we keep?';
  const { proposal } = await projectToolDefinition().execute({ action: 'propose', card, question, versions: [
    { label: 'Hourly', items: [{ id: 'R1', text: 'Every hour' }] },
    { label: 'Weekly', hint: 'Include a weekly digest', title: 'Digest', category: 'workflow', items: [{ id: 'R1', text: 'Every Friday' }], remove: ['R2'] },
  ] }, { agent });
  assert.equal((await run({ op: 'approve', proposal })).kind, 'error');
  assert.equal((await run({ op: 'approve', proposal, choice: 'v3' })).kind, 'error');
  await run({ op: 'submit', card, title: 'Report', baseRev: 1, items: [{ id: 'R1', text: 'Daily' }, { id: 'R2', text: 'Keep source' }, { text: 'Preserve links' }] });
  assert.equal((await run({ op: 'approve', proposal, choice: 'v2' })).kind, 'error');
  assert.equal((await run({ op: 'rebase', proposal })).kind, 'success');
  const rebased = store.proposals(path)[0];
  assert.deepEqual(rebased.review.options.map(o => o.preview.map(i => i.text)), [
    ['Every hour', 'Keep source', 'Preserve links'], ['Every Friday', 'Preserve links'] ]);
  assert.equal((await run({ op: 'approve', proposal: rebased.id, choice: 'v2' })).kind, 'success');
  const saved = store.read(path).doc.cards[0];
  assert.equal(saved.title, 'Digest');
  assert.equal(saved.category, 'workflow');
  assert.deepEqual(saved.items.map(i => i.text), ['Every Friday', 'Preserve links']);
  const receipt = host.state.get(session).settled.at(-1);
  assert.equal(receipt.review.question, question);
  assert.equal(receipt.selected, 'v2');
});

test('completed tasks are a model record with done or dropped states, and the prompt lists the record by index only', () => {
  const items = Array.from({ length: 110 }, (_, index) => ({ text: `Task ${index + 1} (11/21)`, status: index === 3 ? 'dropped' : 'done' }));
  const written = writeCard(blankDoc(), { kind: 'tasks', items }, '2026-11-21T00:00:00.000Z');
  assert.equal(written.card.id, 'tasks');
  assert.equal(written.card.items[3].status, 'dropped');
  const source = serializeDoc(written.doc);
  assert.match(source, /next=R1,F1,Q1,T111 -->/u);
  assert.match(source, /- \*\*T4\*\* \[dropped\] Task 4/u);
  const back = parseDoc(source);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.doc.cards[0].items.map(item => item.status).filter(state => state === 'dropped'), ['dropped']);
  const prompt = promptCards(back.doc, { deep: true });
  assert.match(prompt, /\(tasks, tasks, rev 1\): 110 item\(s\); read with project_cards read card=tasks/u);
  assert.doesNotMatch(prompt, /Task 110/u, 'a record card is listed, never injected');
});

test('the tasks card keeps the newest thousand entries and still accepts the next one', async () => {
  const { project, store } = workspace();
  const host = fakeHost();
  await install(host.ctx, host.records, { store });
  const session = { id: 'tasks-cap', header: { cwd: project } };
  const tool = projectToolDefinition();
  const first = Array.from({ length: 1000 }, (_, index) => ({ text: 'Task ' + (index + 1) + ' (11/21)' }));
  await tool.execute({ action: 'write', card: 'tasks', items: first }, { agent: { session } });
  const before = store.read(store.target(project)).doc.cards.find(card => card.kind === 'tasks').items;
  assert.equal(before.length, 1000);
  const appended = await tool.execute({ action: 'write', card: 'tasks', mode: 'append', items: [{ text: 'Newest (11/22)' }] }, { agent: { session } });
  assert.match(appended.changes, /\+T/u);
  const after = store.read(store.target(project)).doc.cards.find(card => card.kind === 'tasks').items;
  assert.equal(after.length, 1000, 'the card stays at its cap');
  assert.equal(after.at(-1).text, 'Newest (11/22)', 'the newest completion is kept');
  assert.doesNotMatch(JSON.stringify(after), /Task 1 \(/u, 'the oldest entry makes room');
});

test('a record card keeps hundreds of items instead of the old sixty', () => {
  const items = Array.from({ length: 300 }, (_, index) => `规则 ${index + 1}`);
  const written = writeCard(blankDoc(), { title: '大卡片', items }, at);
  assert.equal(written.error, undefined);
  assert.equal(written.card.items.length, 300);
  assert.equal(parseDoc(serializeDoc(written.doc)).doc.cards[0].items.length, 300);
  assert.match(promptCards(written.doc, { deep: true }), /规则 300/u);
});

// ---- #73: one unreachable mirror target must not fail the command the user ran -------------------

function mirrorHost(failFor) {
  const root = mkdtempSync(join(tmpdir(), 'dpt-mirror-'));
  const project = join(root, 'repo');
  mkdirSync(project, { recursive: true });
  const store = createProjectStore({ sidecar: join(root, 'dsh', 'storages', 'books.json') });
  const live = { id: 'live', header: { cwd: project } };
  const closed = { id: 'closed', header: { cwd: project } };
  const state = new Map();
  const warnings = [];
  let projection;
  const ctx = {
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
    effect(register) { const dispose = register(); return () => dispose?.(); },
    get: name => name === 'agentPresets' ? { presetForSession: () => 'deep-ptc' }
      : name === 'agents' ? { list: () => [{ session: live }, { session: closed }, { session: closed }] }
        : name === 'workspaceRegistry' ? { list: () => [{ id: 'w1', path: project, sessionIds: ['live', 'closed'] }] } : undefined,
    sessionProjections: { async register(definition) { projection = definition; return { stateOf: session => state.get(session), dispose() {} }; } },
    commands: { register() {} },
    tools: { register() {} },
  };
  const records = async () => (session, type, value) => {
    if (failFor === session.id) throw new Error(failFor === 'closed'
      ? 'session "closed" cannot append outside a SessionStore'
      : 'EACCES: permission denied');
    const current = state.get(session) ?? projection.init();
    state.set(session, projection.apply(current, { type, data: value }));
  };
  return { ctx, records, store, live, closed, state, warnings };
}

test('a detached or unwritable mirror target never fails the project card command (#73)', async () => {
  // A closed conversation still sits in the agent registry; its append throws. The command must
  // succeed, the current conversation must still be updated, and the skip must be logged once.
  const host = mirrorHost('closed');
  await install(host.ctx, host.records, { store: host.store });
  const written = await projectToolDefinition().execute({ action: 'write', card: 'features', items: ['mirror survives'] }, { agent: { session: host.live } });
  assert.equal(written.rev, 1);
  assert.equal(host.state.has(host.live), true, 'the current conversation is still updated');
  assert.equal(host.warnings.length, 1, 'one warning for the unreachable view, not one per duplicate agent');
  assert.match(host.warnings[0], /cannot append outside a SessionStore/u);
  // The current conversation is not a mirror target: its write failure still surfaces.
  const failing = mirrorHost('live');
  await install(failing.ctx, failing.records, { store: failing.store });
  await assert.rejects(projectToolDefinition().execute({ action: 'write', card: 'features', items: ['x'] }, { agent: { session: failing.live } }), /EACCES/u);
});

test('two pending edits based on the same version cannot silently overwrite each other', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dpt-project-queue-'));
  const store = createProjectStore({ sidecar: join(root, 'history.json') });
  const file = store.fileAt(root);
  const edit = text => writeCard(blankDoc(), { title: 'Rules', items: [text] }, at).doc;
  const first = store.saveCard(file, edit('first'), null);
  const stale = store.saveCard(file, edit('second'), null);
  await first;
  await assert.rejects(stale, { code: 'PROJECT_CARDS_CONFLICT' });
  assert.equal(store.read(file).doc.cards[0].items[0].text, 'first');
});
