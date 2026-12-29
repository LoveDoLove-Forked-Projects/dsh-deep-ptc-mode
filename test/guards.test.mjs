// Guards for structural changes: the live-update rules, the contract comparison, the client
// dictionaries, and where per-conversation state lives (the 2.6.9 ownership audit, TEST_REPORT.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { bridgeHomes, bridgeProblems, conflicts, libSources } from '../scripts/check-live-update.mjs';
import { contractDifferences } from '../scripts/contract.mjs';
import { Config } from '../lib/index.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('a module in a folder under lib/ is checked like a flat one, relative to its own folder', () => {
  const old = { 'cards.mjs': ['CARD_TOOL'] };
  assert.deepEqual(conflicts(old, { 'cards/runtime.mjs': "import { brandNew } from '../cards.mjs';\n" }), ['cards/runtime.mjs: brandNew from cards.mjs']);
  assert.deepEqual(conflicts(old, { 'cards/runtime.mjs': "import { CARD_TOOL } from '../cards.mjs';\n" }), []);
  assert.deepEqual(conflicts(old, { 'index.mjs': "export { brandNew } from './cards.mjs';\n" }), ['index.mjs: brandNew from cards.mjs']);
  assert.ok(Object.keys(libSources()).includes('index.mjs'), 'flat files keep their bare name');
});

test('a runtime bridge may not move to another file or gain a second definition (live update keeps one object per path)', () => {
  const recorded = { cardsRuntime: 'cards-context.mjs' };
  assert.deepEqual(bridgeProblems(recorded, { 'cards-context.mjs': 'export const cardsRuntime = {};\n' }), []);
  assert.deepEqual(bridgeProblems(recorded, { 'cards-context.mjs': "export { cardsRuntime } from './cards/runtime.mjs';\n", 'cards/runtime.mjs': 'export const cardsRuntime = {};\n' }),
    ['cardsRuntime must stay defined in cards-context.mjs']);
  assert.deepEqual(bridgeProblems(recorded, { 'cards-context.mjs': 'export const cardsRuntime = {};\n', 'x.mjs': 'export const cardsRuntime = {};\n' }),
    ['cardsRuntime is defined in cards-context.mjs, x.mjs']);
});

test('every runtime bridge is recorded where this release defines it', () => {
  const recorded = json('../scripts/runtime-bridges.json');
  const homes = bridgeHomes();
  assert.deepEqual(Object.keys(recorded).sort(), Object.keys(homes).sort(), 'record new bridges with check-live-update --record');
  assert.deepEqual(bridgeProblems(recorded), []);
});

test('the contract allows new exported constants but no changed or missing one, and compares the rest exactly', () => {
  const recorded = { platform: 'win32', exports: { 'a.mjs:X': 1 }, projections: [{ key: 'deepPtcSleep', stateVersion: 2 }] };
  assert.deepEqual(contractDifferences(recorded, { platform: 'win32', exports: { 'a.mjs:X': 1, 'b.mjs:Y': 2 }, projections: [{ key: 'deepPtcSleep', stateVersion: 2 }] }), []);
  assert.deepEqual(contractDifferences(recorded, { platform: 'win32', exports: {}, projections: [{ key: 'deepPtcSleep', stateVersion: 2 }] }), ['export a.mjs:X is gone']);
  assert.deepEqual(contractDifferences(recorded, { platform: 'win32', exports: { 'a.mjs:X': 2 }, projections: [{ key: 'deepPtcSleep', stateVersion: 3 }] }), [
    'export a.mjs:X changed',
    'projections: missing {"key":"deepPtcSleep","stateVersion":2}',
    'projections: unexpected {"key":"deepPtcSleep","stateVersion":3}',
  ]);
  assert.deepEqual(contractDifferences(recorded, { platform: 'linux', exports: { 'a.mjs:X': 1 }, projections: [] }), [], 'registrations follow the platform they were recorded on');
});

test('the zh and en client dictionaries have the same keys', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let plugin;
  let dictionaries;
  const anything = () => new Proxy(function () {}, { get: (_t, prop) => (prop === 'then' || typeof prop === 'symbol' ? undefined : anything()), apply: () => anything() });
  const react = { createElement: () => null, Component: class {}, useSyncExternalStore: () => 0 };
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load: ({ factory }) => { plugin = factory(name => { if (name === 'react') return react; throw new Error(name); }); } } } });
  const ctx = new Proxy({
    locale: { bind: () => key => key, register: (_ns, value) => { dictionaries = value; return () => {}; } },
    effect: run => { try { run(); } catch { /* only the registration matters here */ } },
    inject() {}, slots: { inject() {}, register() {} }, configForms: { get: () => ({}), whileServed: () => () => {} },
  }, { get: (target, prop) => (prop in target ? target[prop] : anything()) });
  try { plugin.apply(ctx); } catch { /* the dictionaries register first */ }
  assert.ok(dictionaries?.zh && dictionaries?.en, 'the client registers its dictionaries');
  const zh = Object.keys(dictionaries.zh);
  const en = Object.keys(dictionaries.en);
  assert.deepEqual(zh.filter(key => !(key in dictionaries.en)), [], 'keys only in zh');
  assert.deepEqual(en.filter(key => !(key in dictionaries.zh)), [], 'keys only in en');
});

test('per-conversation state stays in session projections; the profile config holds preferences only (#67, 2.6.9 audit)', () => {
  const contract = json('../scripts/snapshots/contract.json');
  const keys = new Set(contract.projections.map(row => row.key));
  assert.ok(keys.has('deepPtcModel'), 'model consent, thread cursors and grants are per conversation');
  assert.ok(!contract.failures.some(line => line.includes('deep-group-models')), 'the model layer starts on the contract host');
  for (const key of ['deepPtcTask', 'deepPtcBrief', 'deepPtcSleep', 'deepPtcCards', 'deepPtcSkills', 'deepPtcTools', 'deepPtcCreative', 'deepPtcProject', 'deepPtcVirtual', 'deepPtcInterventions', 'deepPtcActivity', 'deepPtcGroup']) {
    assert.ok(keys.has(key), `${key} is a session projection`);
  }
  // A new profile-level key is a design decision: runtime state that belongs to one conversation must
  // not land here (deep creative mode did, #67). pluginLab and taskBrief stay only so older profiles still parse;
  // the feature tree switches (creativeMode … virtualDsh) are preferences (design decision 18).
  assert.deepEqual(Object.keys(Config.dict).sort(), [
    'autoKeepSkills', 'compactToolCatalog', 'conversationCards', 'creativeMode', 'deepGroup', 'deepSleep', 'disabledShellTools', 'environment', 'foregroundSeconds',
    'groupCliPaths', 'groupRatings', 'hostPlatform', 'mobileCards', 'nativeText', 'noticeAnswers', 'notifyCardSound', 'notifyDone', 'notifyDoneSound', 'notifyHost', 'notifyPopup',
    'notifySound', 'notifyVolume', 'pluginLab', 'presetCompat', 'presetFallback', 'presetSupport', 'projectCards',
    'projectProposals', 'questionCards', 'shellChoices', 'shellExecutable', 'smartTasks', 'sounds', 'sshClient', 'sshHosts', 'surface', 'taskBrief',
    'taskSystem', 'toolCompatibility', 'toolOverrides', 'toolPreferences', 'virtualDsh', 'wslDistribution',
  ]);
});

test('Deep PTC prompt pieces stay out of plain PTC conversations where they did before', () => {
  const prompts = readFileSync(new URL('../scripts/snapshots/prompts.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const piece = title => {
    const start = prompts.indexOf(`<!-- piece: ${title} -->\n`);
    assert.ok(start >= 0, title);
    const body = prompts.slice(start).split('\n````text\n')[1];
    return body.slice(0, body.indexOf('\n````\n'));
  };
  for (const name of ['deep-ptc:project-cards', 'deep-ptc:task', 'deep-ptc:conversation-cards', 'deep-ptc:asking']) {
    assert.equal(piece(`Section ${name} (index) — ptc`), '(empty)', `${name} is not shown to a plain PTC conversation`);
    assert.notEqual(piece(`Section ${name} (index) — deep-ptc`), '(empty)', `${name} is shown in Deep PTC`);
  }
});
