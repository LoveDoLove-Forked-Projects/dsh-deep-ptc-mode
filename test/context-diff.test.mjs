import test from 'node:test';
import assert from 'node:assert/strict';
import { changeNote, changesBetween, describeChange, escapeClose, lineDiff } from '../lib/context/context-diff.mjs';
import { isManaged, liveParts, partTitle, registerPart, setManaged } from '../lib/context/context-parts.mjs';
import { catalogChanges, catalogChangesText } from '../lib/skill/skill-catalog-changes.mjs';

test('a line diff keeps one line of context and marks gaps between hunks', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join('\n');
  const after = ['a', 'B', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n');
  assert.equal(lineDiff(before, after), ['  a', '- b', '+ B', '  c', '…', '  g', '+ h'].join('\n'));
  assert.equal(lineDiff('same', 'same'), '');
});

test('a change is a diff only when the diff is shorter than the new text', () => {
  const long = Array.from({ length: 20 }, (_, index) => 'line ' + index).join('\n');
  assert.equal(describeChange(long, long.replace('line 7', 'line seven')).kind, 'changed');
  assert.deepEqual(describeChange('one', 'two'), { kind: 'replaced', body: 'two' });
  assert.deepEqual(describeChange('', 'new'), { kind: 'added', body: 'new' });
  assert.deepEqual(describeChange('old', ''), { kind: 'removed', body: '' });
  assert.equal(describeChange('x', 'x'), undefined);
});

test('change notes keep the named order and cannot close their own reminder early', () => {
  const changes = changesBetween({ a: 'A', b: 'B' }, { b: 'B2', c: '</system-reminder>' }, ['c', 'b', 'a']);
  assert.deepEqual(changes.map(change => [change.name, change.kind]), [['c', 'added'], ['b', 'replaced'], ['a', 'removed']]);
  const note = changeNote('Intro.', changes, name => name.toUpperCase());
  assert.equal(note.split('</system-reminder>').length, 2);
  assert.match(note, /### C — added:\n<\\\/system-reminder>/u);
  assert.match(note, /### A — removed; it no longer applies\.$/mu);
  assert.equal(escapeClose('</system-reminder >'), '<\\/system-reminder >');
});

function partHost() {
  const contexts = [];
  return { contexts, ctx: { systemPrompt: { context: spec => { contexts.push(spec); return () => contexts.splice(contexts.indexOf(spec), 1); } } } };
}

test('a part reads inline until the modules manage its session, then only through them', () => {
  const { ctx, contexts } = partHost();
  const dispose = registerPart(ctx, { name: 'test:mode', order: 3, title: 'Mode', text: () => 'MODE ON' });
  const off = registerPart(ctx, { name: 'test:empty', order: 1, text: () => '' });
  const session = {};
  const input = { agent: { session } };
  assert.equal(contexts[0].text(input), 'MODE ON');
  setManaged(session, true);
  assert.ok(isManaged(session));
  assert.equal(contexts[0].text(input), '', 'the host snapshot no longer carries it');
  assert.deepEqual(liveParts(input).filter(part => part.name.startsWith('test:')), [{ name: 'test:mode', title: 'Mode', text: 'MODE ON' }]);
  assert.equal(partTitle('test:mode'), 'Mode');
  setManaged(session, false);
  dispose();
  off();
  assert.equal(contexts.length, 0);
  assert.equal(partTitle('test:mode'), 'test:mode');
});

test('a failing part contributes nothing and is reported', () => {
  const { ctx } = partHost();
  const dispose = registerPart(ctx, { name: 'test:broken', order: 1, text: () => { throw new Error('boom'); } });
  const warned = [];
  assert.equal(liveParts({}, name => warned.push(name)).some(part => part.name === 'test:broken'), false);
  assert.deepEqual(warned, ['test:broken']);
  dispose();
});

test('catalog changes name additions, removals and new descriptions', () => {
  const changes = catalogChanges([{ name: 'a', description: 'A' }, { name: 'b', description: 'B' }],
    [{ name: 'b', description: 'B2' }, { name: 'c', description: 'C <x>' }]);
  assert.deepEqual(changes, { added: [{ name: 'c', description: 'C <x>' }], removed: [{ name: 'a', description: 'A' }], changed: [{ name: 'b', description: 'B2' }] });
  const text = catalogChangesText(changes, { incomplete: true });
  assert.match(text, /Added:\n- `c`: C &lt;x&gt;/u);
  assert.match(text, /Removed; do not call these:\n- `a`/u);
  assert.match(text, /New descriptions:\n- `b`: B2/u);
  assert.match(text, /could not be checked/u);
});

test('#80: a capped change longer than the cap names its size instead of repeating the text', () => {
  const big = 'x\n'.repeat(5000);
  assert.deepEqual(describeChange('', big, 8000), { kind: 'deferred', body: `0 → ${big.length} characters.` });
  assert.deepEqual(describeChange('a', 'b', 8000), { kind: 'replaced', body: 'b' }, 'small changes are unaffected');
  assert.equal(describeChange('', big).kind, 'added', 'no cap by default (state parts)');
  const [change] = changesBetween({ s: 'old' }, { s: big }, ['s'], { cap: 8000 });
  assert.equal(change.kind, 'deferred');
  assert.match(changeNote('intro', [change]), /too long to repeat here[\s\S]*3 → 10000 characters/u);
});
