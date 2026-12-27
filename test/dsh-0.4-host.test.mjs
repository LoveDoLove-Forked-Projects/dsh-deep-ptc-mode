// Regressions against the shapes DSH 0.4.0 ships (checked against 0.4.0-rc.1). Both failures below
// were silent: nothing threw, the feature simply stopped applying.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceRows } from '../lib/project/workspace-registry.mjs';
import { workspaceRootOf } from '../lib/project/project-workspace.mjs';
import { createProjectStore } from '../lib/project/project-store.mjs';
import { cardsPath } from '../lib/project/project-state.mjs';
import { rememberRoot } from '../lib/tools/bindings.mjs';
import { rememberSdk, sdkRendererOf } from '../lib/tools/sdk-view.mjs';
import { apply as applyToolCompatibility } from '../lib/tools/tool-compatibility.mjs';
import { installRoot } from '../lib/tools/tool-state.mjs';
import { markOfficialTool } from '../lib/tools/tool-policy.mjs';

// ---- Workspaces: the directory lives in an environment, `Workspace.path` is gone ----

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dpt-dsh04-')));
test.after(() => rmSync(root, { recursive: true, force: true }));
const outer = join(root, 'outer'), app = join(outer, 'app'), src = join(app, 'src');
mkdirSync(src, { recursive: true });

function registry(workspaces) {
  const environments = new Map(workspaces.filter(row => row.dirs).map((row, i) => ['env-' + i, row.dirs]));
  const ids = new Map([...environments].map(([id, dirs]) => [dirs, id]));
  return {
    list: () => workspaces.map((row, i) => ({ id: 'ws-' + i, title: row.title ?? '', sessionIds: row.sessionIds ?? [],
      defaultEnvironmentId: ids.get(row.dirs) ?? 'env-missing' })),
    environments: { get(id) {
      const dirs = environments.get(id);
      return dirs && { id, resources: dirs.map(path => ({ kind: 'dir', path })) };
    }, mainDirectory(id) {
      if (!environments.has(id)) throw new Error('unknown environment ' + id);
      return environments.get(id)[0];
    } },
  };
}
const host = workspaces => { const service = registry(workspaces); return { get: name => name === 'workspaceRegistry' ? service : undefined }; };
const session = (id, cwd) => ({ id, header: { cwd } });

test('0.4 workspaces are read by the main directory of their environment', () => {
  const ctx = host([{ dirs: [app, join(root, 'second')], title: 'App', sessionIds: ['one'] }]);
  assert.deepEqual(workspaceRows(ctx), [{ path: app, title: 'App', sessionIds: ['one'] }]);
  assert.equal(workspaceRootOf(ctx, session('one', app)), app);
  assert.equal(workspaceRootOf(ctx, session('other', src)), app, 'a subfolder belongs to its workspace');
});

test('0.4 an attached session in another resource uses the current main directory, even after reordering', () => {
  const other = join(root, 'other');
  mkdirSync(other, { recursive: true });
  const dirs = [app, other];
  const ctx = host([{ dirs, sessionIds: ['attached'] }, { dirs: [app] }]);
  const store = createProjectStore({ sidecar: join(root, 'multi.json') });
  const existing = session('attached', src);
  assert.equal(cardsPath(ctx, store, existing), 'workspace:ws-0');
  dirs.reverse();
  assert.equal(cardsPath(ctx, store, existing), 'workspace:ws-0');
  assert.equal(workspaceRootOf(ctx, session('unrelated', src)), app, 'extra directories do not claim other sessions');
  dirs.pop();
  assert.equal(workspaceRootOf(ctx, existing), app, 'removing the resource ends that association');
});

test('0.4 an extra directory alone is not a workspace or a grant to sibling sessions', () => {
  const ctx = host([{ dirs: [app, join(root, 'shared')], sessionIds: ['owner'] }]);
  const cwd = join(root, 'shared', 'src');
  assert.equal(workspaceRootOf(ctx, session('owner', cwd)), app);
  assert.equal(workspaceRootOf(ctx, session('stranger', cwd)), undefined);
  const child = { ...session('child', cwd), readonlyView: () => ({ getState: key => key === 'environment' && { value: { id: 'env-0' } } }) };
  assert.equal(workspaceRootOf(ctx, child), app, 'an inherited environment does not require a separate attachment');
  assert.equal(workspaceRootOf(ctx, session('owner', join(root, 'shared-other'))), undefined);
  assert.equal(workspaceRootOf({ get: key => key === 'workingDirectory' ? { host: () => ({ id: 'host', cwd }) } : ctx.get(key) }, session('owner', cwd)), undefined);
});

test('0.4 workspace with a missing environment does not hide the others', () => {
  const ctx = host([{ title: 'broken' }, { dirs: [app] }]);
  assert.deepEqual(workspaceRows(ctx).map(row => row.path), [app]);
  assert.equal(workspaceRootOf(ctx, session('x', src)), app);
});

test('0.4 project cards use an explicit workspace identity and never read a parent file', () => {
  const store = createProjectStore({ sidecar: join(root, 'sidecar.json') });
  const ctx = host([{ dirs: [app], sessionIds: ['x'] }]);
  writeFileSync(join(outer, 'PROJECT-CARDS.md'), '# Outer\n');
  assert.equal(cardsPath(ctx, store, session('x', src)), 'workspace:ws-0');
  assert.equal(store.read('workspace:ws-0'), undefined);
  assert.equal(cardsPath(ctx, store, session('unbound', app)), undefined);
});

// ---- SDK: the registry drops the escalation fields when the runtime confines programs ----

const ESCALATION = { sandbox_permissions: { type: 'string' }, justification: { type: 'string' } };
const define = (name, properties = {}, extra = {}) => ({ name, description: name, ...extra,
  parameters: { type: 'object', properties }, output: { schema: {}, render: () => [] }, execute: () => ({}) });
const renderToolsSdk = (schemas, format) => format + '\n' + schemas.map(s => s.name + ' ' + JSON.stringify(s.parameters.properties)).join('\n');

// Mirrors PtcToolRegistry of 0.4.0-rc.1: renderSdk projects bindings() with its private omission rule.
class Registry {
  constructor(runtime, tools) { this.runtime = runtime; this.tools = tools; this.entry = { name: 'run_code' }; }
  get(name) { return name === 'run_code' ? this.entry : undefined; }
  bindings() { return this.tools; }
  renderSdk(step) {
    return renderToolsSdk(this.bindings(step.agent, step).map(def => {
      const properties = { ...def.parameters.properties };
      if (this.runtime.sandboxMode !== undefined) for (const key of Object.keys(ESCALATION)) delete properties[key];
      return { ...def, parameters: { ...def.parameters, properties } };
    }), this.runtime.programFormat);
  }
}

test('the registry renders a narrowed SDK with its own rules, also behind an execution-host wrapper', () => {
  const read = define('read', { file: { type: 'string' }, ...ESCALATION });
  const registered = new Registry({ programFormat: 'scoped-repl', sandboxMode: 'workspace-write' }, [read, define('extra')]);
  const step = { agent: {} };
  const tools = { get: () => ({ name: 'run_code', origin: registered.entry }) };
  assert.equal(sdkRendererOf(tools, step.agent), undefined, 'an unknown registry leaves the caller its fallback');
  const forget = rememberSdk(registered);
  assert.equal(sdkRendererOf(tools, step.agent)([read], step), 'scoped-repl\nread {"file":{"type":"string"}}');
  assert.equal(registered.bindings().length, 2, 'the mounted registry itself is not narrowed');
  forget();
  assert.equal(sdkRendererOf(tools, step.agent), undefined);
});

async function compatibilityLayer(t, runtime) {
  const definitions = [
    markOfficialTool(define('pwsh', { command: { type: 'string' }, ...ESCALATION }), 'official'),
    define('third_party', { q: { type: 'string' } }, { deepPtc: { provider: 'some-plugin' } }),
  ];
  const registered = new Registry(runtime, definitions);
  t.after(rememberRoot(registered));
  t.after(rememberSdk(registered));
  const states = new WeakMap(), handlers = new Map(), warnings = [], cleanup = [];
  t.after(() => { for (const dispose of cleanup) dispose?.(); });
  const agent = { session: { id: 's' } };
  const services = { ptcRuntime: runtime, commands: { register() {} },
    sessionProjections: { register: async () => ({ stateOf: s => states.get(s), dispose() {} }) },
    systemPrompt: { section() {}, context() {} },
    tools: { get: name => registered.get(name), getAll: () => [registered.entry], guard() {},
      register: def => { definitions.push(def); } } };
  const ctx = { ...services, get: name => services[name], logger: { info() {}, warn: (...args) => warnings.push(args) },
    effect: run => { cleanup.push(run()); }, on: (name, fn) => handlers.set(name, fn),
    plugin: plugin => { const started = Promise.resolve().then(() => plugin.apply(ctx)); return { await: () => started }; } };
  await installRoot(ctx, async () => (s, _type, value) => { states.set(s, value); });
  applyToolCompatibility(ctx, { enabled: true, preferences: [], compact: true, officialModules: [], skillProvider: 'none',
    sdkProvider: 'data:text/javascript,' + encodeURIComponent('export const renderToolsSdk = ' + renderToolsSdk) });
  for (let i = 0; i < 100 && !handlers.has('system-prompt/assemble'); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(handlers.has('system-prompt/assemble'), JSON.stringify(warnings));
  const toolStep = { agent };
  return {
    definitions, agent, toolStep, warnings,
    sdk: async (text = registered.renderSdk(toolStep)) => (await handlers.get('system-prompt/assemble')({}, { scope: agent, toolStep },
      async () => ({ sections: [{ name: 'tools:sdk', text }] }))).sections[0].text,
  };
}

test('0.4 confined runtime: third-party schemas stay on demand until they are loaded', async t => {
  const layer = await compatibilityLayer(t, { programFormat: 'scoped-repl', sandboxMode: 'workspace-write' });
  const first = await layer.sdk();
  assert.doesNotMatch(first, /third_party/u, 'the unselected schema is not disclosed');
  assert.match(first, /pwsh \{"command"/u);
  assert.doesNotMatch(first, /sandbox_permissions/u, 'the shortened text follows the host\'s own omission');
  const directory = layer.definitions.find(def => def.name === 'deep_ptc_tools');
  await directory.execute({ action: 'load', names: ['third_party'] }, { agent: layer.agent, toolStep: layer.toolStep });
  assert.match(await layer.sdk(), /third_party \{"q"/u, 'loading discloses the exact schema');
  assert.deepEqual(layer.warnings, []);
});

test('0.4: a sandbox that starts or stops confining is followed, and foreign SDK text is left alone', async t => {
  const runtime = { programFormat: 'scoped-repl', sandboxMode: 'workspace-write' };
  const layer = await compatibilityLayer(t, runtime);
  assert.doesNotMatch(await layer.sdk(), /third_party/u);
  runtime.sandboxMode = undefined;
  const open = await layer.sdk();
  assert.doesNotMatch(open, /third_party/u);
  assert.match(open, /sandbox_permissions/u);
  assert.equal(await layer.sdk('rewritten by another plugin'), 'rewritten by another plugin');
});
