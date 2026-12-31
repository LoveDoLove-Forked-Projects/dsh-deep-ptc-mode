import localPackage from './local-package.cjs';
// Compare Deep PTC with the official PTC preset on a real host composition: official dsh-base, the
// official ptc preset and this plugin mounted side by side, in a throwaway home, with no model request.
// Whatever is not a Deep PTC feature must match the official preset, including with third-party plugins
// that know nothing about Deep PTC.
//   PTC_RUNTIME_MODULES=/path/to/dsh/node_modules node scripts/check-parity.mjs
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import path from 'node:path';

const modules = process.env.PTC_RUNTIME_MODULES;
if (!modules) throw new Error('Set PTC_RUNTIME_MODULES to the runtime node_modules directory');
const stage = path.resolve(import.meta.dirname, '..');
const accountHome = process.env.DSH_HOME || path.join(homedir(), '.dsh');
// The RC skill filesystem resolves the preset relative to the configuration.
const home = mkdtempSync(path.join(path.dirname(path.resolve(modules)), 'deep-ptc-parity-'));
const workspace = mkdtempSync(path.join(tmpdir(), 'deep-ptc-parity-work-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DSH_HOME = path.join(home, '.dsh');

const scenario = process.argv[2] ?? 'plain';
if (scenario === 'fallback') process.env.DSH_DEEP_PTC_PRESET = path.join(home, 'unavailable.patch.yml');
const useWsl = scenario === 'cards-wsl';
const parentURL = pathToFileURL(path.join(modules, '__parity__.mjs')).href;
registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (scenario !== 'native-models' || url !== localPackage('dsh-deep-ptc-mode')) return result;
  const source = Buffer.from(result.source).toString();
  assert.ok(source.includes('applyDeepGroup(ctx, { host,'));
  return { ...result, source: "import { offlineOptions } from '../scripts/fixtures/native-models.mjs';\n" +
    source.replace('applyDeepGroup(ctx, { host,', 'applyDeepGroup(ctx, { ...offlineOptions, host,') };
}, resolve(specifier, context, next) {
  if (scenario === 'own-row-fails' && specifier === 'dsh-deep-ptc-mode/guard') throw new Error('simulated: this row cannot load');
  if (specifier.startsWith('@deepseek-ai/')) return next(specifier, { ...context, parentURL });
  return next(localPackage(specifier) ?? specifier, context);
} });
const from = createRequire(path.join(modules, 'package.json'));
const load = name => import(pathToFileURL(from.resolve(name)).href);
const yaml = from('js-yaml');
const JsExpr = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', resolve: data => typeof data === 'string', construct: data => ({ __jsExpr: data }) });
const schema = yaml.JSON_SCHEMA.extend(JsExpr);
const declared = file => yaml.load(readFileSync(path.join(modules, file), 'utf8'), { schema });
const fixture = name => pathToFileURL(path.join(stage, 'scripts', 'fixtures', name)).href;

const config = path.join(home, 'cordis.yml');
writeFileSync(config, '[]\n');
const extra = {
  continuation: [],
  plain: [], 'deep-skills': [], creative: [{ id: 'cordis-host-runner', name: '@deepseek-ai/dsh-cordis-host-runner' }], live: [], cards: [], guide: [], 'cards-wsl': [], 'tool-overrides': [], 'runtime-update': [], 'own-row-fails': [],
  fallback: [], 'native-models': [{ id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings',
    config: { enabled:process.env.PTC_DISABLED_SELECTION !== '1', allowedModels:[{provider:'unrelated',model:'host-default'}] } }],
  misbehaving: [{ id: 'misbehaving', name: fixture('misbehaving-plugin.mjs') }],
  'broken-plugin': [{ id: 'broken', name: fixture('broken-plugin.mjs') }],
}[scenario];
assert.ok(extra, `unknown scenario ${scenario}`);
const patches = [
  ...declared('@deepseek-ai/dsh-base/cordis.patch.yml'),
  { insert: [{ id: 'agent-preset-registry', name: '@deepseek-ai/dsh-agent-preset-registry', config: { default: 'ptc' } }] },
  ...declared('@deepseek-ai/dsh-web-app/presets/ptc.patch.yml'),
  { insert: [{ id: 'deep-ptc-settings', name: 'dsh-deep-ptc-mode', config: {
    creativeMode: scenario === 'creative',
    environment: useWsl ? 'wsl' : process.platform === 'win32' ? 'powershell' : 'bash', wslDistribution: '',
    ...scenario === 'tool-overrides' ? {
      disabledShellTools: [process.platform === 'win32' ? 'pwsh' : 'bash'],
      toolOverrides: [{ tool: 'todo_write', row: 'tool-todo', replacement: 'profile_todo' }],
    } : {},
  } }] },
  ...['guide','cards','cards-wsl','native-models','continuation'].includes(scenario) ? [{ insert: [{ id: 'workspace', name: '@deepseek-ai/dsh-workspace' }] }] : [],
  ...extra.length ? [{ insert: extra }] : [],
];
if (scenario === 'live') {
  // Only the real-model scenario uses the host's credential provider. Sessions and project files remain isolated.
  const credentials = patches.flatMap(patch => patch.insert ?? []).find(row => row.id === 'credentials');
  credentials.config = { ...credentials.config, path: path.join(accountHome, '.credentials.yaml') };
}
let updateFile, updateSource;
if(scenario==='runtime-update'){
 // The newer base also provides this tool. Isolate the preset row under test so
 // the inherited default cannot hide removal or addition of that row's binding.
 const baseFs = patches.flatMap(patch=>patch.insert ?? []).find(row=>row.id === 'tool-fs');
 if (baseFs) baseFs.config = { ...baseFs.config, applyPatch:false };
 const officialFs = patches.flatMap(patch=>patch.insert ?? []).find(row=>row.id === 'preset-ptc').config.plugins.find(row=>row.id === 'tool-fs');
 officialFs.config = { ...officialFs.config, applyPatch:false };
 updateSource=readFileSync(path.join(modules,'@deepseek-ai/dsh-web-app/presets/ptc.patch.yml'),'utf8');
 // RC3 inherits applyPatch from edit. Exercise an explicit false → true toggle
 // in the isolated copy while keeping the installed declaration untouched.
 if (!updateSource.includes('applyPatch: false')) {
   updateSource=updateSource.replace("name: '@deepseek-ai/dsh-tool-fs'", "name: '@deepseek-ai/dsh-tool-fs'\n            config:\n              applyPatch: false");
 }
 assert.ok(updateSource.includes('applyPatch: false'));
 updateFile=path.join(home,'current-official.patch.yml');writeFileSync(updateFile,updateSource);
 process.env.DSH_DEEP_PTC_PRESET=updateFile;
}
const { boot } = await load('@deepseek-ai/dsh-app-boot');
// Observe both registries at their public mount boundary inside this disposable
// process. Do not enumerate private service fields or alter either tool list.
const { PtcToolRegistry } = await load('@deepseek-ai/dsh-tool-registry-ptc');
const { ToolStep } = await load('@deepseek-ai/dsh-tools/pipeline');
const { bindingsOf, rememberRoot, bindingOf } = await import('../lib/tools/bindings.mjs');
const mountRoot = PtcToolRegistry.prototype.mountRoot;
PtcToolRegistry.prototype.mountRoot = function (...args) {
  rememberRoot(this);
  return mountRoot.apply(this,args);
};
const ctx = await boot('dsh', config, patches, async host => { host.loader.internal = undefined; }, pathToFileURL(modules + path.sep).href);
await ctx.get('loader')?.await();
const presets = ctx.get('agentPresets');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const inventoryOf = async id => (await presets.compositionInventory()).find(row => row.id === id);
for (let i = 0; i < 200 && (await inventoryOf('deep-ptc')) === undefined; i++) await sleep(25);
if (scenario === 'own-row-fails') for (let i = 0; i < 200 && (await inventoryOf('deep-ptc'))?.broken; i++) await sleep(25);
assert.equal((await inventoryOf('ptc')).broken, undefined, 'the official preset itself must mount');
assert.equal((await inventoryOf('deep-ptc')).broken, undefined, 'Deep PTC must mount');
if (scenario === 'continuation') {
  const { checkContinuation } = await import('./fixtures/continuation.mjs');
  await checkContinuation(ctx, presets, workspace, await load('@deepseek-ai/dsh-llm'));
  process.exit(0);
}
if (scenario === 'native-models') {
  const { checkNative } = await import('./fixtures/native-models.mjs');
  await checkNative(ctx, presets, workspace, await load('@deepseek-ai/dsh-llm'));
  process.exit(0);
}
if (scenario === 'live') {
  const { runBehaviorCases } = await import('./live-behavior.mjs');
  await runBehaviorCases(ctx, presets, home, await load('@deepseek-ai/dsh-llm'));
  process.exit(0);
}

let nextId = 0;
const view = async id => {
  const modelSelection = { provider:'parity', model:'offline' };
  const { agent } = await ctx.agents.create({ sessionId:'parity-' + (++nextId), agentOptions:modelSelection,
    meta: { cwd:home, agentPreset:id }, setup: async scope => { await presets.mount(scope,id); } });
  const toolStep = ToolStep.capture(agent.ctx.tools, agent);
  const assembly = await agent.ctx.systemPrompt.assemble({ agent, session:agent.session, scope:agent, toolStep, modelSelection, signal:AbortSignal.timeout(30000) });
  const sdk = assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? '';
  assert.deepEqual(toolStep.declarations.map(t=>t.name), ['run_code'], 'Only the program entry is exposed directly');
  return { scope: agent, tools: new Map(bindingsOf(agent.ctx.tools, agent, toolStep).map(tool => [tool.name, tool])), assembly, sdk,
    sections: new Map(assembly.sections.map(section => [section.name, section.text])) };
};
const official = await view('ptc');
const globalPluginTools = new Set(['ui_card']);
for (const name of ['deep_group', 'virtual_dsh']) {
  assert.equal(official.tools.has(name),false,name + ' must stay out of ordinary PTC');
}
const {toolDirectory}=await import('../lib/tools/official-names.mjs');
const {parseOfficialPreset}=await import('../lib/preset/upstream.mjs');
const officialRows=[];
const collect=rows=>{for(const row of rows){if(row.group===true)collect(row.config);else officialRows.push({name:row.name,toolName:row.config?.toolName});}};
collect(parseOfficialPreset(readFileSync(path.join(modules,'@deepseek-ai/dsh-web-app/presets/ptc.patch.yml'),'utf8')).plugins);
const attribution=toolDirectory(()=>ctx.get('loader'),{modules:officialRows,base:pathToFileURL(path.join(modules,'package.json')).href});
const missedOfficial=[...official.tools.keys()].filter(name=>!name.startsWith('misbehaving_')&&!globalPluginTools.has(name)&&!attribution.isOfficial(name));
assert.deepEqual(missedOfficial,[],'all tools in the installed official-only composition must be identified as official');

const deep = await view('deep-ptc');
assert.ok(official.tools.has('ui_card') && deep.tools.has('ui_card'), 'conversation cards are profile-wide');
assert.ok(!official.tools.has('project_cards'), 'project cards are scoped to Deep PTC');
const names = tools => [...tools.keys()].sort();
const inSdk = (side, name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\b`, 'u').test(side.sdk);

if (scenario === 'creative' || scenario === 'deep-skills') {
  const enabled = scenario === 'creative';
  assert.equal(deep.sections.has('deep-ptc:plugin-lab'), enabled);
  assert.ok(!official.sections.has('deep-ptc:plugin-lab'));
  for (const tool of ['cordis_inspect']) {
    assert.equal(deep.tools.has(tool), enabled, tool);
    assert.ok(!official.tools.has(tool), tool + ' leaked into the official scope');
  }
  const skillsIn = async scope => (await ctx.skills.list({ scope, cwd: home })).map(row => row.name);
  const active = await skillsIn(deep.scope);
  const ordinary = await skillsIn(official.scope);
  for (const name of ['deep-ptc-cards', 'deep-ptc-card-examples']) assert.ok(active.includes(name), name);
  // The host moved its documentation to dsh-doc in rc.5. Check the installed
  // directories, retaining coverage of installations with the older skill set.
  const hostSkills = path.join(modules, '@deepseek-ai/dsh-agent-preset/skills');
  const documentation = readdirSync(hostSkills, { withFileTypes: true }).filter(row => row.isDirectory());
  assert.ok(documentation.length, 'host skills exist');
  for (const { name } of documentation) assert.equal(active.includes(name), enabled || ordinary.includes(name), name);
  const { PLUGIN_SKILLS } = await import('../lib/skill/plugin-skills.mjs');
  for (const [id] of PLUGIN_SKILLS) {
    const name = 'deep-ptc-' + id;
    const loaded = await ctx.skills.get(name, { scope: deep.scope, cwd: home });
    assert.ok(loaded.content.length > 100 && loaded.resourceBase.kind === 'directory');
    for (const reference of loaded.content.matchAll(/\]\((examples\/[^)]+)\)/gu))
      assert.ok(readFileSync(path.join(loaded.resourceBase.path, reference[1])).length > 0);
    assert.ok(active.includes(name));
    assert.ok(!ordinary.includes(name));
  }
  console.log('ok  scoped tools, skill discovery, bodies and example paths; creative mode: ' + enabled);
  process.exit(0);
}

if (scenario === 'tool-overrides') {
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
  assert.ok(official.tools.has(shell), 'the official scope keeps its shell');
  assert.ok(!deep.tools.has(shell) && !inSdk(deep, shell), 'the inherited shell is hidden in Deep PTC too');
  assert.ok(official.tools.has('todo_write') && !deep.tools.has('todo_write'), 'a non-shell row and its inherited tool can be replaced');
  assert.match(deep.sections.get('deep-ptc:tool-overrides'), /profile_todo.*unavailable/u);
  const remove = ctx.tools.register({
    name: 'profile_todo', description: 'Test replacement supplied by a profile plugin',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => 'test replacement',
  });
  try {
    const updated = await view('deep-ptc');
    assert.ok(updated.tools.has('profile_todo'));
    assert.match(updated.sections.get('deep-ptc:tool-overrides'), /Use .profile_todo./u);
    assert.ok(!updated.tools.has('todo_write'));
  } finally {
    remove();
  }
  console.log('ok  scoped shell opt-out and non-shell replacement, including a provider loaded later');
  process.exit(0);
}

if (scenario === 'cards' || scenario === 'guide' || useWsl) {
  const { CARD_COMMAND, CARD_TOOL } = await import('../lib/cards/cards.mjs');
  const { PROJECT_COMMAND, PROJECT_TOOL } = await import('../lib/project/project-context.mjs');
  const { setSandboxMode } = await load('@deepseek-ai/dsh-sandbox-policy');
  if (scenario === 'guide') {
    const { LlmAdapter } = await load('@deepseek-ai/dsh-llm');
    class GuideAdapter extends LlmAdapter {
      calls = 0;
      async *stream(input) {
        if (!input.purpose) this.calls++;
        if (!input.purpose && this.calls === 2) {
          const args = JSON.stringify({ description: 'Propose the runtime setting',
            code: 'console.log(await tools.project_cards({action:"propose", title:"Runtime", items:[{text:"Use Node 24"}]}))' });
          const call = { type: 'tool-call', id: 'offline-project-proposal', name: 'run_code', arguments: args };
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: args };
          yield { type: 'block-end', index: 0, block: call };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        const text = this.calls === 1 ? 'Which runtime does your project support?' : 'Review the proposed setting.';
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    ctx.llm.registerAdapter(['guide-test'], new GuideAdapter());
  }
  const { agent, dispose } = await ctx.agents.create({
    sessionId: 'deep-ptc-card-host-check',
    agentOptions: { provider: scenario === 'guide' ? 'guide-test' : 'parity', model: 'offline' },
    meta: { cwd: workspace, agentPreset: 'deep-ptc' },
    setup: async agentCtx => { await presets.mount(agentCtx, 'deep-ptc'); },
  });
  try {
    const signal = AbortSignal.timeout(30_000);
    const { liveParts } = await import('../lib/context/context-parts.mjs');
    const assembleProject = async () => {
      const input = { agent, scope:agent, session:agent.session, signal, toolStep:ToolStep.capture(agent.ctx.tools,agent),
        modelSelection:agent.model.current() };
      const assembled = await agent.ctx.systemPrompt.assemble(input);
      assert.ok(assembled.sections.some(section => section.text.includes('Before each run_code')), 'the mounted persona requires visible progress');
      assert.match(assembled.sections.find(section => section.name === 'deep-ptc:conversation-cards')?.text ?? '', /Proactively use ui_card/u);
      return liveParts(input).find(part => part.name === 'deep-ptc:project-cards-state')?.text ?? '';
    };
    const registered = await ctx.get('workspaceRegistry').create(workspace);
    await registered.attachSession(agent.session.id);
    assert.match(await assembleProject(), /Start setup yourself/u);
    const run = async (name, payload) => (await ctx.commands.execute(agent, `/${name} ${JSON.stringify(payload)}`, [], signal)).result;
    if (scenario === 'guide') {
      // Current setup takes place in the original conversation. The legacy
      // guide projection exists only to finish old child sessions.
      const panel = () => ctx.sessionProjections.snapshot(agent.session, ['deepPtcProject']).values.deepPtcProject;
      const replies = [];
      const results = [];
      ctx.on('session/event',(s,e)=>{
        if (s.id !== agent.session.id) return;
        if(e.type === 'assistant/message') replies.push(e.data.message);
        if(e.type === 'tool/result') results.push(e.data.message?.content);
        if(e.type === 'turn/end' && e.data.reason.kind === 'error') console.error(e.data.reason.error?.message);
      },{global:true});
      const start = await run(PROJECT_COMMAND, { op: 'guide-start',serverNotice:true });
      assert.equal(start.kind, 'success', start.text);
      for (let i = 0; i < 150 && !replies.length; i++) await sleep(40);
      assert.match(JSON.stringify(replies), /Which runtime/u);
      assert.equal(panel()?.guide?.childId, undefined);
      const reply = await run(PROJECT_COMMAND, { op: 'guide-reply', message: 'Node 24',serverNotice:true });
      assert.equal(reply.kind, 'success', reply.text);
      for (let i = 0; i < 200 && !panel()?.proposals?.length; i++) await sleep(40);
      const proposals = ctx.sessionProjections.snapshot(agent.session, ['deepPtcProject']).values.deepPtcProject.proposals;
      assert.equal(proposals.length, 1, JSON.stringify({ proposals, results, replies:replies.map(m=>m.content) }).slice(-1100));
      assert.equal(proposals[0].session, agent.session.id);
      const approved = await run(PROJECT_COMMAND, { op: 'approve', proposal: proposals[0].id });
      assert.equal(approved.kind, 'success', approved.text);
      assert.match(await assembleProject(), /Use Node 24/u);
      assert.throws(() => readFileSync(path.join(workspace, 'PROJECT-CARDS.md')), { code: 'ENOENT' });
      console.log('ok  in-conversation setup and user approval of the original session proposal using an offline test model');
      process.exit(0);
    }
    const tool = bindingOf(agent.ctx.tools, CARD_TOOL, agent);
    const expectedShell = useWsl || process.platform !== 'win32' ? 'bash' : 'pwsh';
    const command = useWsl ? 'test -n "$WSL_DISTRO_NAME"' : expectedShell === 'pwsh'
      ? 'if (-not $PSVersionTable.PSVersion) { exit 1 }' : 'test -n "$BASH_VERSION"';
    const show = () => tool.execute({ action: 'show', id: 'shell', title: 'Host check', note: 'Verify the active shell',
      actions: [{ id: 'check', label: 'Check shell', run: { command } }] }, { agent });
    const press = async () => {
      const { rev } = await show();
      return run(CARD_COMMAND, { sessionId:agent.session.id, via:'chat', id:'shell', rev, action:'act', key:'check' });
    };
    setSandboxMode(agent.session, 'danger-full-access');
    const guard = ctx.tools.guard(exec => exec.agent === agent && exec.name === expectedShell ? 'host test guard denied' : undefined);
    try { assert.match((await press()).text, /host test guard denied/u); }
    finally { guard(); }
    if (useWsl) {
      setSandboxMode(agent.session, 'read-only');
      assert.match((await press()).text, /confined Windows sandbox/u);
      setSandboxMode(agent.session, 'danger-full-access');
    }
    const shellResult = await press();
    assert.equal(shellResult.kind, 'success', shellResult.text);

    const cardsFile = 'workspace:' + registered.id;
    const submit = await run(PROJECT_COMMAND, { op: 'submit', path: cardsFile, baseVersion: null, title: 'Rules', items: ['Use the test workspace'] });
    assert.equal(submit.kind, 'success', submit.text);
    const project = bindingOf(agent.ctx.tools, PROJECT_TOOL, agent);
    const { proposal } = await project.execute({ action: 'propose', card: 'rules', items: [{ id: 'R1', text: 'Use the isolated test workspace' }] }, { agent });
    assert.equal((await run(PROJECT_COMMAND, { op: 'approve', proposal })).kind, 'success');
    assert.throws(() => readFileSync(path.join(workspace, 'PROJECT-CARDS.md')), { code: 'ENOENT' });
    assert.match(await assembleProject(), /Use the isolated test workspace/u);
    assert.doesNotMatch(await assembleProject(), /Start setup yourself/u);
    console.log(`ok  real host card command (${useWsl ? 'WSL' : expectedShell}), host policy denial, and project proposal approval`);
  } finally {
    await dispose();
  }
  process.exit(0);
}

if (scenario === 'own-row-fails') {
  assert.deepEqual(names(deep.tools), names(official.tools), 'safe mode offers the official tools');
  assert.ok(!deep.tools.has('deep_ptc_tools'));
  console.log('ok  a Deep PTC row that cannot load: safe mode with the official tools');
  process.exit(0);
}

assert.ok(deep.tools.has('project_cards'), 'the Deep PTC scope registers its project tool');
assert.ok(deep.tools.has('deep_group') && inSdk(deep,'deep_group'), 'Group System is available to Deep PTC');
const features = new Set(['deep_ptc_tools', 'project_cards', 'ask_user', 'answer_subagent', 'task', 'deep_group','virtual_dsh']);
const featureTools = new Set(['ask_user_question', 'skill']);
const externals = names(official.tools).filter(name => name.startsWith('misbehaving_'));
const skill = deep.tools.get('skill').parameters;
const officialSkill = official.tools.get('skill').parameters;
assert.deepEqual(skill.required, officialSkill.required);
assert.deepEqual(skill.properties.name, officialSkill.properties.name);
assert.equal(skill.properties.ref.type, 'string');
assert.equal(skill.properties.offset.type, 'integer');
assert.ok(official.tools.has('ask_user_question') && deep.tools.has('ask_user'), 'question cards replace the blocking question');
assert.deepEqual(names(official.tools).filter(name => name !== 'ask_user_question' && !deep.tools.has(name)), [], 'no other official tool is missing');
assert.deepEqual(names(deep.tools).filter(name => !official.tools.has(name) && !features.has(name)), [], 'no unexpected tool is added');
for (const name of names(official.tools)) {
  if (featureTools.has(name)) continue;
  const left = official.tools.get(name);
  const right = deep.tools.get(name);
  assert.deepEqual(right.parameters, left.parameters, `${name} keeps its official parameters`);
  // The shell tool's description stays official too; only its executor differs.
  assert.equal(right.description, left.description, `${name} keeps its official description`);
}
const hidden = names(deep.tools).filter(name => inSdk(official, name) && !inSdk(deep, name));
assert.deepEqual(hidden.filter(name => name !== 'ask_user_question' && !externals.includes(name)), [], 'official tools stay in the SDK');
const persona = /^persona|^deep-ptc:|^tools:sdk$|^system-prompt:persona/u;
const changed = [...official.sections].filter(([name, text]) => !persona.test(name) && deep.sections.has(name) && deep.sections.get(name) !== text).map(([name]) => name);
const missing = [...official.sections.keys()].filter(name => !deep.sections.has(name));
assert.deepEqual(missing, [], 'no official prompt section is lost');
console.log(`ok  ${names(official.tools).length} shared tools: same names, parameters and descriptions except ${[...featureTools]}`);
console.log(`ok  shared tools present in the SDK; prompt sections differing: ${JSON.stringify(changed)}`);
if (scenario === 'misbehaving') {
  assert.deepEqual(hidden.sort(), externals, 'third-party tools are on demand');
  assert.ok(deep.sections.has('misbehaving:note'), 'the plugin\'s own prompt section is kept');
  assert.ok(deep.sdk.length < official.sdk.length, 'on-demand tools shrink the SDK');
  console.log(`ok  third-party tools on demand; SDK ${official.sdk.length} -> ${deep.sdk.length} chars`);
}
if(scenario==='runtime-update'){
 assert.equal(deep.tools.has('apply_patch'),false);
 writeFileSync(updateFile,updateSource.replace('applyPatch: false','applyPatch: true'));
 await presets.resolve('deep-ptc');
 const updated = await view('deep-ptc');
 assert.ok(updated.tools.has('apply_patch'),'detect changed installed declarations and publish the new tools automatically');
 assert.equal(deep.tools.has('apply_patch'),false,'leased old generations remain unchanged');
 console.log('ok  installed declaration changed: new apply_patch capability detected automatically; old scope retained');
}
process.exit(0);
