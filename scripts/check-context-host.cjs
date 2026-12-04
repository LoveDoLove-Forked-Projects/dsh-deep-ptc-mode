// ELECTRON_RUN_AS_NODE=1, DSH Desktop executable. In-memory sessions and a
// recording adapter only. No profile, storage, network or real model.
//
// Runs Deep PTC's prompt modules in DSH's own AgentLoop and compaction engine and checks that,
// between compactions, every request extends the previous one (changes are appended, nothing
// earlier is rewritten), and that a compaction leaves one current copy of each module.
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const root = process.env.PTC_RUNTIME_MODULES || path.join(path.dirname(process.execPath), 'resources/app.asar/dsh/node_modules');
const runtime = createRequire(path.join(root, 'probe.cjs'));
const load = name => runtime('@deepseek-ai/dsh-' + name);
const { Context } = runtime('@deepseek-ai/cordis');
const { LlmAdapter, createUserMessage } = load('llm');
const { Session, appendPluginRecord } = load('session');

const textOf = message => (message.content ?? []).map(block => block.text ?? '').join('');
const count = (text, needle) => text.split(needle).length - 1;
// One project card rule body; the fixture card holds 40 of them.
const BULK = 'X'.repeat(400);

async function check() {
  const pkg = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const { version } = require(path.join(pkg, 'package.json'));
  const plugin = name => import(pathToFileURL(path.join(pkg, 'lib', name + '.mjs')).href);
  const projectLayer = await plugin('project-context');
  const briefLayer = await plugin('brief-context');
  const { blankBrief } = await plugin('task-brief');
  const { installContextModules, COMPACTION_NOTE, STATE_KIND, GUIDANCE_KIND } = await plugin('context-modules');
  const ctx = new Context();
  const requests = [];
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: 131072 } }; }
    async *stream(options) {
      const messages = options.messages.map(message => ({ role: message.role, text: textOf(message) }));
      requests.push({ purpose: options.purpose, messages });
      const text = options.purpose === 'compaction' ? '<summary>Worked on the parser.</summary>' : 'OK';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  try {
    for (const name of ['session', 'session-projection', 'agent', 'llm', 'system-prompt', 'tools', 'tool-executor-native', 'agent-loop', 'token-meter']) {
      await ctx.plugin(load(name).default ?? load(name), {});
    }
    await ctx.plugin(load('compaction-basic').default, { auto: false, summarizationProvider: 'mock', summarizationModel: 'mock' });
    ctx.llm.registerAdapter(['mock'], new Adapter());
    const modules = installContextModules(ctx, { record: appendPluginRecord });
    // Both real prompt layers. The workspace and brief state are fixtures.
    let rule = 'Keep the public API stable.';
    const card = () => ({ id: 'rules', kind: 'setting', title: 'PROJECT_BODY', rev: 1,
      items: [{ id: 'R0', text: rule }, ...Array.from({ length: 40 }, (_, i) => ({ id: 'R' + (i + 1), text: 'X'.repeat(400) }))] });
    const store = { target: () => 'work', read: () => ({ doc: { cards: [card()] } }) };
    let taskBody = 'TASK_OLD';
    const enabled = () => true;
    const api = { ctx, enabled, read: () => ({ ...blankBrief(),
      items: taskBody ? [{ id: 'G1', section: 'goal', status: 'open', text: taskBody, basis: 'confirmed' }] : [] }) };
    briefLayer.briefRuntime.api = api;
    void projectLayer.apply(ctx, { enabled, store, modules });
    void briefLayer.apply(ctx, { enabled, modules });
    // A system prompt section that turns on mid-conversation, like a feature or deep creative mode.
    let feature = '';
    ctx.systemPrompt.section({ name: 'probe:feature', order: 20000, interpolate: false, text: () => feature });
    const agent = await ctx.agentLoop.create('modules', { provider: 'mock', model: 'mock' }, { agentPreset: 'deep-ptc', cwd: __dirname });
    const session = agent.session;
    const chats = () => requests.filter(request => request.purpose !== 'compaction');
    async function step() {
      const before = chats().length;
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue' }] }));
      await agent.whenIdle();
      assert.equal(chats().length, before + 1, JSON.stringify(session.snapshotEvents().slice(-2)).slice(-900));
      return chats().at(-1).messages;
    }
    // Between compactions the earlier request must be an unchanged prefix of the next one.
    const extends_ = (earlier, later, label) => assert.deepEqual(later.slice(0, earlier.length), earlier, label + ': an earlier message changed');
    const all = messages => messages.map(message => message.text).join('\n');

    const first = await step();
    assert.equal(count(all(first), BULK), 40);
    assert.equal(count(all(first), 'TASK_OLD'), 1);
    taskBody = 'TASK_NEW';
    const second = await step();
    extends_(first, second, 'task change');
    feature = 'FEATURE_ON: the probe feature is on.';
    const third = await step();
    extends_(second, third, 'feature on');
    assert.equal(count(third[0].text, 'FEATURE_ON'), 0, 'the system prompt stays frozen');
    assert.match(third.at(-1).text + third.at(-2).text, /FEATURE_ON/u);
    rule = 'Keep the public API stable; deprecate before removing.';
    const fourth = await step();
    extends_(third, fourth, 'project card change');
    // The change note carries one unchanged rule as diff context, not the card.
    assert.equal(count(all(fourth), BULK), 41, 'a card change does not repeat the whole card');
    const growth = all(fourth).length - all(third).length;
    console.log(version + ': four appended changes; the card change added ' + growth + ' UTF-16 code units to a ' + all(fourth).length + '-unit request.');
    assert.ok(growth < 2000);
    assert.equal(session.snapshotEvents().filter(event => event.type === 'user/message' && typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace').length, 0,
      'no module message was rewritten between compactions');

    const result = await ctx.compaction.compactNow(agent, new AbortController().signal);
    assert.ok(result, 'the compaction found history to fold');
    const summarizer = requests.filter(request => request.purpose === 'compaction').at(-1);
    assert.ok(summarizer.messages.at(-1).text.endsWith(COMPACTION_NOTE), 'the summarizer reads the note last');
    const after = await step();
    const text = all(after);
    assert.equal(count(after[0].text, 'FEATURE_ON'), 1, 'the rebased system prompt carries the feature');
    assert.equal(count(text, 'FEATURE_ON'), 1, 'no guidance note repeats it');
    assert.equal(count(text, BULK), 40);
    assert.equal(count(text, 'TASK_OLD'), 0);
    assert.equal(count(text, 'TASK_NEW'), 1);
    assert.equal(count(text, 'deprecate before removing'), 1);
    const kinds = session.surface.nodes.map(seq => session.eventAt(seq).data?.source?.kind);
    assert.equal(kinds.filter(kind => kind === STATE_KIND).length, 1, 'one current state record');
    assert.equal(kinds.filter(kind => kind === GUIDANCE_KIND).length, 0);
    assert.equal(modules.rebasing(session), false);
    taskBody = 'TASK_LATEST';
    const next = await step();
    extends_(after, next, 'after the compaction');

    const replay = Session.create(session.id, JSON.parse(JSON.stringify(session.snapshotEvents())), session.header);
    assert.deepEqual(replay.deriveMessages(), session.deriveMessages());
    console.log('PASS: ' + chats().length + ' AgentLoop requests each extend the last; one real compaction rebased the system prompt and left one copy of each module; replay matches');
    await checkCardFailures(ctx, agent, await plugin('card-wait'));
  } finally { await ctx.fiber.dispose(); }
}

// Test DSH's conversion of a thrown tool error and its post-execute waterfall.
// A local root stands in for a run_code program after a nested card write.
async function checkCardFailures(ctx, agent, { installCardWait, CARD_NOT_SHOWN }) {
  const pipelinePath = path.join(path.dirname(runtime.resolve('@deepseek-ai/dsh-tools')), 'pipeline.js');
  const { ToolExecutionPipeline } = runtime(pipelinePath);
  const pipeline = new ToolExecutionPipeline(ctx);
  const waits = installCardWait(ctx, () => () => {}, { deadlineMs: 25 });
  waits.viewing(agent.session.id);
  ctx.tools.register({
    name: 'card_probe', description: 'Local fixture', parameters: { type: 'object', properties: {} },
    output: { schema: {}, render: () => [{ type: 'text', text: 'OK' }] },
    async execute(_, exec) {
      const key = 'brief:' + exec.callId;
      waits.add({ agent, parent: exec, rootCallId: exec.callId }, () => true, key);
      if (exec.callId === '1') waits.received(agent.session.id, key);
      if (exec.callId !== '3') throw new Error('ORIGINAL_FAILURE');
      return {};
    },
  });
  for (const callId of ['1', '2', '3']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const { exec, kind } = await pipeline.prepare({ agent, name: 'card_probe', arguments: {}, callId, signal: controller.signal });
      assert.equal(kind, 'dispatch');
      const result = await pipeline.complete(exec, await pipeline.dispatch(exec));
      assert.equal(controller.signal.aborted, false);
      assert.ok(result.isError);
      // rc.5 materializes the message but strips plugin-defined error codes.
      assert.equal(result.error.message, callId === '3' ? CARD_NOT_SHOWN : 'ORIGINAL_FAILURE');
    } finally { clearTimeout(timer); }
  }
  console.log('PASS: tool failures preserved with and without a receipt, subsequent missing card timed out');
}
check().catch(e => { console.error(e); process.exitCode = 1; });
