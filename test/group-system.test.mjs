import assert from 'node:assert/strict';
import test from 'node:test';
import { world, first, review, revise, loop, ample } from './group-system-harness.mjs';

test('preview is pure, authorization is user-only, only one durable handoff after duplicate observations', async t => {
  const h = await world(t);
  await h.create('codex', ['claude']);
  const draft = { ...h.bounds(), plan: { rules: [first] } };
  const before = h.state().seq;
  const result = await h.ok('codex','plan.preview',draft);
  assert.equal(h.state().seq, before);
  assert.equal((await h.write('claude','plan.commit',{ ...draft, token: result.token })).error.code, 'forbidden');
  const commit = { ...draft, token: result.token, opId: 'commit' };
  await h.ok('codex','plan.commit',commit);
  assert.ok((await h.write('codex','plan.commit',commit)).duplicate);
  assert.equal((await h.write('codex','plan.commit',{ ...commit, token: 'another' })).error.code, 'conflict');
  assert.equal((await h.write('codex','plan.authorize',h.bounds())).error.code, 'forbidden');
  await h.settle();
  assert.equal(h.calls.length, 0);
  await h.ok('user','plan.authorize',h.bounds());
  for (let i = 0; i < 20; i++) h.signal();
  await h.settle();
  assert.deepEqual(h.warnings, []);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].command,'start');
  assert.deepEqual(h.events.map(e => e.data.op).slice(-4), ['system.reserve','system.accepted','system.finished','system.issue']);
  assert.equal((await h.read('user')).system.decisions[0].reason, 'stalled', 'ending the turn without a delivery is not a verdict');
  await h.publish({ title: 'new title', rules: [{ ...first, id:'renamed' }] });
  await h.settle();
  assert.equal(h.calls.length, 1);
  const restart = await world(t, { events: h.events });
  restart.signal();
  await restart.settle();
  assert.equal(restart.calls.length, 0);
});

test('OpenCode can receive planned work only after user authorization and submit it for independent review', async t => {
  const h = await world(t);
  await h.create('opencode', ['claude']);
  const peer = (await h.read('codex')).roster.find(m => m.id === 'opencode');
  assert.ok(peer.awake && peer.eligible && peer.canReview);
  assert.equal(peer.quota, undefined);
  assert.ok((await h.read('opencode', 'system.guide')).personal);
  await h.publish({ rules: [{ ...first, action: { start: 'W1', target: 'opencode' } }, review] }, false);
  assert.equal((await h.write('opencode', 'plan.authorize', h.bounds())).error.code, 'forbidden');
  await h.settle();
  assert.equal(h.calls.length, 0);
  await h.ok('user', 'plan.authorize', h.bounds());
  await h.settle();
  assert.deepEqual(h.calls.map(c => c.target), ['opencode']);
  await h.doItem('opencode', 'start', 'W1');
  const { deliveryId } = await h.doItem('opencode', 'deliver', 'W1', { summary: 'Verified' });
  await h.settle();
  assert.deepEqual(h.calls.map(c => c.target), ['opencode', 'claude']);
  await h.doItem('claude', 'review', 'W1', { deliveryId, verdict: 'pass' });
  assert.equal(h.state().members.opencode.kind, 'cli');
  assert.equal(h.state().items.W1.deliveries[0].status, 'accepted');
});

test('two reworks and three independent reviews with one decision, no automatic third retry', async t => {
  const h = await world(t);
  h.live.quotas = { codex: ample, claude: ample };
  await h.create('codex', ['claude']);
  await h.doItem('codex','start','W1');
  await h.publish({ rules: [review, revise], loops: [loop] });
  for (let i = 1; i <= 3; i++) {
    const { deliveryId } = await h.doItem('codex','deliver','W1', { summary:'deliver ' + i });
    await h.settle();
    assert.equal(h.calls.at(-1)?.work.deliveryId, deliveryId);
    await h.doItem('claude','review','W1', { deliveryId, verdict:'changes', text:'fix it' });
    await h.settle();
  }
  assert.deepEqual(h.calls.map(c => c.command), ['review','revise','review','revise','review']);
  assert.equal((await h.read('codex')).system.decisions.length, 1);
  assert.equal((await h.read('claude')).system.decisions, undefined);
});

test('a previously accepted task may not unlock W3 until both dependencies have passed', async t => {
  const h = await world(t);
  for (const owner of ['codex','antigravity']) await h.create(owner, ['claude']);
  await h.create('dsh',['codex'], { dependsOn:['W1','W2'] });
  const integrate = { id:'integrate', when: { any:[{ accepted:'W1' },{ accepted:'W2' }] }, action: { start:'W3', target:'dsh' } };
  await h.publish({ rules:[integrate] });
  await h.ok('dsh','personal.put', { ...h.bounds(), expectRev:0, id:'integration', when: { accepted:'W1' }, action: { resumeSelf:'W3' } });
  for (const [i,owner] of ['codex','antigravity'].entries()) {
    const id = 'W' + (i + 1);
    await h.doItem(owner,'start',id);
    const { deliveryId } = await h.doItem(owner,'deliver',id,{ summary:'ok' });
    await h.settle();
    assert.equal(h.calls.length,0);
    await h.doItem('claude','review',id,{ deliveryId, verdict:'pass' });
  }
  await h.settle();
  assert.deepEqual(h.calls.map(x => x.target),['dsh']);
  assert.deepEqual(h.calls[0].dependencies.map(x=>x.deliveryId), ['D1','D2']);
  assert.equal((await h.read('user')).system.dispatches[0].sources.length, 2);
  h.live.quotas.dsh = ample;
  await h.doItem('dsh','start','W3');
  await h.settle();
  assert.equal(h.state().system.personal.integration.active, false);
  assert.equal(h.calls.length,1,'an already consumed start may not redispatch as a personal resume');
});

test('an invalidated preview cannot publish. Ordinary progress on an unrelated item is harmless', async t => {
  const h = await world(t);
  await h.create('codex',['claude']);
  await h.create('antigravity');
  const proposal = { ...h.bounds(), plan: { rules:[review] } };
  const { token } = await h.ok('codex','plan.preview',proposal);
  await h.doItem('antigravity','progress','W2',{ done:'updated' });
  assert.equal((await h.ok('codex','plan.preview',proposal)).token, token);
  await h.doItem('codex','start','W1');
  assert.equal((await h.write('codex','plan.commit',{ ...proposal, token })).error.code,'conflict');
  for (const rules of [
    [{ ...first, when:{open:'W1',due:1} }], [{ ...first, when:{all:[]} }], [first,first],
    [{ ...first, action:{start:'W1', target:'claude'} }], [revise],
    [{ ...first, when:{ text:'Execute me' } }], [{ ...first, id:'constructor' }],
  ]) assert.equal((await h.write('codex','plan.preview',{ ...h.bounds(), plan:{rules} })).ok,false);
});

test('previews reject cyclic starts without an exit, permit an independently reachable alternative', async t => {
  const h = await world(t);
  await h.create('codex');
  await h.create('claude');
  const rules = [
    { ...first, when:{accepted:'W2'} },
    { id:'two', when:{accepted:'W1'}, action:{start:'W2',target:'claude'} },
  ];
  const go = () => h.write('codex','plan.preview',{ ...h.bounds(),plan:{rules} });
  assert.equal((await go()).error.code,'blocked');
  rules[1].when = {any:[rules[1].when,{due:63000}]};
  assert.equal((await go()).ok,true);
});
