// ELECTRON_RUN_AS_NODE=1, DSH Desktop executable. In-memory sessions and a
// recording adapter only. No profile, storage, network or real model.
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const root = process.env.PTC_RUNTIME_MODULES || path.join(path.dirname(process.execPath), 'resources/app.asar/dsh/node_modules');
const runtime = createRequire(path.join(root, 'probe.cjs'));
const load = name => runtime('@deepseek-ai/dsh-' + name);
const { Context } = runtime('@deepseek-ai/cordis');
const { LlmAdapter, createUserMessage } = load('llm');
const { Session } = load('session');

async function check() {
  // Optional package root for testing the unpacked release or the v2.7.3 control.
  const pkg = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const { version } = require(path.join(pkg, 'package.json'));
  const control = version === '2.7.3';
  const plugin = name => import(pathToFileURL(path.join(pkg, 'lib', name + '.mjs')).href);
  const projectLayer = await plugin('project-context');
  const briefLayer = await plugin('brief-context');
  const { blankBrief } = await plugin('task-brief');
  const ctx = new Context();
  const requests = [];
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: 131072 } }; }
    async *stream(options) {
      requests.push(options.messages.map(m => m.content.map(b => b.text).join('')).join('\n'));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  try {
    for (const name of ['session', 'session-projection', 'agent', 'llm', 'system-prompt', 'tools', 'tool-executor-native', 'agent-loop']) {
      await ctx.plugin(load(name).default ?? load(name), {});
    }
    ctx.llm.registerAdapter(['mock'], new Adapter());
    const modules = control ? undefined : (await plugin('context-modules')).installContextModules(ctx);
    // Mount both real prompt layers. The workspace and brief state are fixtures.
    const card = { id: 'rules', kind: 'setting', title: 'PROJECT_BODY', rev: 1,
      items: Array.from({ length: 40 }, (_, i) => ({ id: 'R' + i, text: 'X'.repeat(400) })) };
    const store = { target: () => 'work', read: () => ({ doc: { cards: [card] } }) };
    let taskBody = 'TASK_OLD';
    const enabled = () => true;
    const api = { ctx, enabled, read: () => ({ ...blankBrief(),
      items: taskBody ? [{ id: 'G1', section: 'goal', status: 'open', text: taskBody, basis: 'confirmed' }] : [] }) };
    briefLayer.briefRuntime.api = api;
    // No commands service: only the prompt layers have their dependencies.
    void projectLayer.apply(ctx, { enabled, store, modules });
    void briefLayer.apply(ctx, { enabled, modules });
    let note = '';
    ctx.systemPrompt.context({ name: 'probe:notice', order: 123, required: true, text: () => note });
    const agent = await ctx.agentLoop.create('modules', { provider: 'mock', model: 'mock' }, { agentPreset: 'deep-ptc', cwd: __dirname });
    const session = agent.session;
    async function step() {
      const before = requests.length;
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue' }] }));
      await agent.whenIdle();
      assert.equal(requests.length, before + 1, JSON.stringify(session.snapshotEvents().slice(-2)).slice(-900));
      const body = requests.at(-1);
      if (note) assert.ok(body.includes(note));
      if (control) return;
      assert.equal(body.split('PROJECT_BODY').length - 1, 1);
      assert.equal(body.split('TASK_OLD').length - 1, Number(taskBody === 'TASK_OLD'));
      assert.equal(body.split('TASK_NEW').length - 1, Number(taskBody === 'TASK_NEW'));
    }
    await step();
    note = 'REMINDER_ON'; await step();
    const find = key => session.surface.nodes.find(seq => session.eventAt(seq).data.source?.key === key);
    const project = find('p'), task = find('t');
    note = ''; await step();
    taskBody = 'TASK_NEW'; await step();
    taskBody = ''; await step();
    const counts = requests.map(body => body.split('PROJECT_BODY').length - 1);
    console.log(version + ' project copies by request: ' + counts.join(', ') +
      '. Request 5 text length: ' + requests.at(-1).length + ' UTF-16 code units.');
    if (control) return assert.deepEqual(counts, [1, 2, 3, 4, 5]);
    assert.ok(project && task);
    assert.equal(find('p'), project);
    assert.ok(requests[3].includes('ref=t' + task));
    // Simulate compaction removing the sole current project record.
    session.append('user/message', createUserMessage({ source: { kind: 'probe' }, content: [{ type: 'text', text: 'Summary.' }] }),
      { surfaceOp: { op: 'replace', startSeq: project, endSeq: project }, sourceEventSeqs: [project] });
    await step();
    assert.notEqual(find('p'), project);
    const replay = Session.create(session.id, JSON.parse(JSON.stringify(session.snapshotEvents())), session.header);
    assert.deepEqual(replay.deriveMessages(), session.deriveMessages());
    const exec = { agent: { session: replay } };
    const briefTool = briefLayer.briefToolDefinition({ api });
    const projectTool = projectLayer.projectToolDefinition({ api: { ctx, store, enabled } });
    assert.match((await briefTool.execute({ action: 'history', ref: 't' + task }, exec)).text, /TASK_OLD/);
    assert.match((await projectTool.execute({ action: 'history', ref: 'p' + project }, exec)).text, /PROJECT_BODY/);
    console.log('PASS: ' + requests.length + ' real AgentLoop requests, one project body each, task retirement, restore and replay');
  } finally { await ctx.fiber.dispose(); }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
