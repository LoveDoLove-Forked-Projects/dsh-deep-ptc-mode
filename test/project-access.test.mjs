import assert from 'node:assert/strict';
import test from 'node:test';
import { join, resolve } from 'node:path';
import { MAX_LINKED_PROMPT, blankAccess, foldAccess, linkedPromptText, linkedRoots, parseAccess, readsPath, relationOf, workspaceFamily } from '../lib/project/project-access.mjs';
import { blankDoc, writeCard } from '../lib/project/project-cards.mjs';

const base = resolve('/dpt-family');
const at = (...parts) => join(base, ...parts);
const host = paths => ({ get: name => name === 'workspaceRegistry' ? { list: () => paths.map(path => ({ path, title: '', sessionIds: [] })) } : undefined });

test('the family reaches the topmost workspace and its same-folder neighbours, nothing else', () => {
  const ctx = host([at('top'), at('top', 'app'), at('top', 'app', 'child'), at('top', 'lib'), at('beside'), resolve('/elsewhere', 'x')]);
  const family = workspaceFamily(ctx, at('top', 'app'));
  assert.equal(family.self, at('top', 'app'));
  assert.deepEqual(family.nodes.map(node => node.path).sort(), [at('beside'), at('top'), at('top', 'app'), at('top', 'app', 'child'), at('top', 'lib')].sort());
  assert.equal(family.nodes.find(node => node.path === at('top', 'app', 'child')).parent, at('top', 'app'));
  assert.equal(relationOf(family, at('top')), 'parent');
  assert.equal(relationOf(family, at('top', 'lib')), 'sibling');
  assert.equal(relationOf(family, at('top', 'app', 'child')), 'child');
  assert.equal(relationOf(family, at('beside')), 'related');
  assert.equal(workspaceFamily({}, at('top')), undefined, 'no registry, no family');
});

test('own cards always; nested by default unless excluded or switched off; others only when ticked', () => {
  const family = workspaceFamily(host([at('p'), at('p', 'c'), at('p', 'c', 'g'), at('s')]), at('p'));
  assert.deepEqual(linkedRoots(family, blankAccess()), [at('p', 'c'), at('p', 'c', 'g')]);
  assert.deepEqual(linkedRoots(family, { include: [at('s')], exclude: [at('p', 'c')], noChildren: false }), [at('p', 'c', 'g'), at('s')]);
  assert.deepEqual(linkedRoots(family, { include: [at('p', 'c', 'g')], exclude: [], noChildren: true }), [at('p', 'c', 'g')]);
  assert.equal(readsPath(family, { include: [], exclude: [at('p')], noChildren: true }, at('p')), true, 'the own workspace cannot be turned off');
});

test('access records are validated and replace the previous choice', () => {
  assert.equal(parseAccess({ include: 'x' }), undefined);
  assert.equal(parseAccess({ noChildren: 'yes' }), undefined);
  assert.deepEqual(parseAccess({ include: ['a', 'a', 3], noChildren: true }), { include: ['a'], exclude: [], noChildren: true });
  const state = foldAccess({ cards: [] }, { data: { include: ['a'] } });
  assert.deepEqual(state.access, { include: ['a'], exclude: [], noChildren: false });
  assert.equal(foldAccess(state, { data: null }), state, 'a malformed record changes nothing');
});

test('linked cards are read-only, labelled by relation and bounded as a whole', () => {
  const doc = text => writeCard(blankDoc(), { title: 'Rules', items: [text] }, '2026-12-01T00:00:00.000Z').doc;
  const text = linkedPromptText([{ root: at('p'), title: 'parent-app', relation: 'parent', doc: doc('PARENT RULE') }, { root: at('e'), title: 'empty', relation: 'child', doc: blankDoc() }]);
  assert.match(text, /^# Linked project cards/u);
  assert.match(text, /## parent-app \(.+PROJECT-CARDS\.md\) — parent workspace/u);
  assert.match(text, /PARENT RULE/u);
  assert.equal(text.includes('empty'), false, 'a workspace without cards adds nothing');
  assert.equal(linkedPromptText([]), '');
  let large = blankDoc();
  for (let index = 0; index < 40; index++) large = writeCard(large, { title: 'Card ' + index, items: Array.from({ length: 10 }, (_, item) => 'x'.repeat(150) + item) }).doc;
  const many = linkedPromptText(Array.from({ length: 5 }, (_, index) => ({ root: at('w' + index), title: 'w' + index, relation: 'child', doc: large })));
  assert.ok(many.length <= MAX_LINKED_PROMPT + 1000, `bounded (${many.length})`);
  assert.match(many, /read that file|Not shown for length/u);
});
