import test from 'node:test';
import assert from 'node:assert/strict';
import { installContextModules, syncModules } from '../lib/context-modules.mjs';
import { readModule, specs } from '../lib/context-history.mjs';

function fixture() {
  const log = [{ type: 'system/message' }], nodes = [0];
  return {
    currentBatchPublication: undefined, header: { agentPreset: 'deep-ptc' },
    surface: { nodes }, eventAt: seq => log[seq], deriveEventMessage: event => event.data,
    get seq() { return log.length; },
    append(batch) {
      for (const [type, data, opts] of batch) {
        const seq = log.length;
        log.push({ seq, type, data, ...opts });
        if (opts.surfaceOp === 'append') nodes.push(seq);
        else nodes[nodes.indexOf(opts.surfaceOp.startSeq)] = seq;
      }
    },
    text() { return nodes.slice(1).map(i => log[i].data.content[0].text).join('\n'); },
  };
}

test('only the changed module moves, old text stays available and revocation withdraws the body', () => {
  const s = fixture();
  const p = { text: 'P_BODY', paths: ['home'] };
  syncModules(s, { p, t: { text: 'T_OLD' } });
  syncModules(s, { p, t: { text: 'T_OLD' } });
  assert.equal(s.seq, 3);
  syncModules(s, { p, t: { text: 'T_NEW' } });
  assert.ok(s.surface.nodes.includes(1));
  assert.match(s.text(), /ref=t2/u);
  assert.doesNotMatch(s.text(), /T_OLD/u);
  assert.equal(readModule(s, 't', { ref: 't2' }).text, 'T_OLD');
  syncModules(s, {});
  assert.doesNotMatch(s.text(), /T_NEW|P_BODY/u);
  syncModules(s, { p });
  assert.equal(s.text().split('P_BODY').length, 2);
});

test('mixed snapshots preserve unrelated content and leave one hint per distinct version', () => {
  const s = fixture();
  for (const note of ['alpha', 'beta', 'gamma']) {
    const sections = [{ name: 'host', text: note }, { name: specs.t.name, text: 'OLD_BODY' }];
    const text = `<system-reminder>\nThe following information describes your current session:\n\n${note}\n\nOLD_BODY\n</system-reminder>`;
    s.append([['user/message', { source: { kind: 'runtime-context', form: 'snapshot', sections },
      content: [{ type: 'text', text }] }, { surfaceOp: 'append' }]]);
  }
  syncModules(s, { t: { text: 'NEW_BODY' } });
  assert.match(s.text(), /alpha.*beta.*gamma/su);
  assert.doesNotMatch(s.text(), /OLD_BODY/u);
  assert.equal(s.text().split('ref=t').length, 2);
  assert.equal(readModule(s, 't', { ref: 't1' }).text, 'OLD_BODY');
  const n = s.seq;
  syncModules(s, { t: { text: 'NEW_BODY' } });
  assert.equal(s.seq, n);
});

test('unknown framing and messages projected by other plugins are left alone', () => {
  const s = fixture();
  const source = { kind: 'runtime-context', form: 'snapshot', sections: [{ name: specs.t.name, text: 'old' }] };
  for (const text of ['custom framing', '<system-reminder>\nThe following information describes your current session:\n\nold\n</system-reminder>']) {
    s.append([['user/message', { source, content: [{ type: 'text', text }] }, { surfaceOp: 'append' }]]);
  }
  s.deriveEventMessage = event => event.seq === 2 ? { ...event.data } : event.data;
  syncModules(s, {});
  assert.equal(s.seq, 3);
});

test('typed, session-local history checks current linked access and pages Unicode without loss', () => {
  const s = fixture(), paths = ['home', 'sibling'];
  const text = '字'.repeat(5999) + '🐈</system-reminder>';
  syncModules(s, { p: { text, paths } });
  assert.equal(s.text().split('</system-reminder>').length, 2);
  const read = offset => readModule(s, 'p', { ref: 'p1', offset }, paths);
  const page = read(0);
  assert.equal(page.text + read(page.nextOffset).text, text);
  assert.throws(() => read(-1));
  for (const ref of ['p0', 't1', 'p01', 'p99999999999999999']) assert.throws(() => readModule(s, 'p', { ref }, paths));
  assert.throws(() => readModule(s, 'p', { ref: 'p1' }, ['home']));
  assert.throws(() => readModule(s, 'p', { ref: 'p1' }, paths.toReversed()));
  assert.throws(() => readModule(fixture(), 'p', { ref: 'p1' }, paths));
});

test('only a committed, surviving and unmodified record permits an inline pointer', async () => {
  const session = fixture();
  let hook;
  const modules = installContextModules({ on: (_, fn) => { hook = fn; } });
  modules.register('t', () => ({ text: 'body' }));
  const update = () => hook({ agent: { session } }, () => 'config');
  const inline = () => modules.inline('t', session, 'body');
  delete session.currentBatchPublication;
  await update();
  assert.equal(inline(), 'body');
  session.currentBatchPublication = undefined;
  assert.equal(await update(), 'config');
  assert.notEqual(inline(), 'body');
  assert.equal(modules.inline('t', session, 'changed before admission'), 'changed before admission');
  session.deriveEventMessage = () => ({});
  assert.equal(inline(), 'body');
  session.surface.nodes.pop();
  session.append = () => { throw new Error('batch rejected'); };
  await update();
  assert.equal(inline(), 'body');
});
