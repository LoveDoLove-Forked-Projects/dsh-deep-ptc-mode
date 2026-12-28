// The Team progress view in the browser client: counts, filters, the user's own actions, one
// request per click, and no "vnull" when the task has no version (U01).
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { createTeamView } from '../src/client/team-view.js';
import { createDictionaries } from '../src/client/i18n.js';
import { TEAM_EVENT, blankTeam, foldTeam, teamView } from '../lib/team/team-state.mjs';
import { planOp, BUILTIN_MEMBERS } from '../lib/team/team-ops.mjs';

const zh = createDictionaries().zh;
const t = key => zh[key] ?? '';
const tf = (tt, key, values) => String(tt(key)).replace(/\{(\w+)\}/gu, (_, k) => String(values?.[k] ?? ''));

function teamWith(steps) {
  let state = blankTeam();
  let now = Date.now() - 60_000;
  for (const [actor, input] of steps) {
    const who = { id: actor, kind: BUILTIN_MEMBERS[actor]?.kind ?? 'external', scopes: ['read', 'report', 'request', 'review', 'plan'] };
    const planned = planOp(state, who, input, { now: (now += 1000), teamId: 'tm-test', inspected: {} });
    assert.ok(!planned.error, JSON.stringify(planned.error));
    if (planned.record) state = foldTeam(state, { type: TEAM_EVENT, data: planned.record });
  }
  return state;
}

function render(team) {
  const posts = [];
  let release;
  globalThis.fetch = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    await new Promise(resolve => { release = resolve; });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const { TeamProgressView } = createTeamView({ React, h: React.createElement, tf, useGroupState: () => ({ state: { team } }), MEMBER_NAME: { user: '你', dsh: 'Deep PTC', codex: 'Codex', claude: 'Claude Code' } });
  let view;
  act(() => { view = Renderer.create(React.createElement(TeamProgressView, { sessionId: 's1', t })); });
  return { view, posts, release: () => release?.() };
}

const textOf = node => node == null ? '' : typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : (node.children ?? []).map(textOf).join('');

test('only awake members appear as leader choices and a help decision targets one request', async () => {
  const team = { ...teamView(blankTeam()), leader: 'dsh', leaderRev: 7, task: {status:'confirmed',version:2},
    execution:{state:'ready'}, roster:[{ id:'codex', awake:true, eligible:true }, {id:'claude', awake:false, eligible:false}],
    help: [{id:'H1',from:'dsh',to:'codex',status:'pending',title:'Review',body:'Please check the API'}] };
  const { view, posts, release } = render(team);
  try {
    const select = view.root.findAllByType('select').find(s => s.findAllByType('option').some(o => o.children.includes(zh.teamPeer)));
    assert.deepEqual(select.findAllByType('option').map(o=>o.props.value),['','user','dsh','codex']);
    const approve = view.root.findByProps({ children: zh.teamAllowHelp });
    await act(async () => { void approve.props.onClick(); });
    assert.equal(posts[0].body.op,'help.decide');
    assert.equal(posts[0].body.id,'H1');
    assert.equal(posts[0].body.allow,true);
    await act(async () => release());
  } finally { view.unmount(); }
});

const state = teamWith([
  ['user', { op: 'init', teamId: 'tm-test' }],
  ['user', { op: 'item.create', title: '修复窄屏恢复按钮，标题很长很长很长很长很长很长很长很长很长很长很长很长', owner: 'codex', reviewers: ['user'] }],
  ['codex', { op: 'claim', itemId: 'W1', expectRev: 1 }],
  ['codex', { op: 'progress', itemId: 'W1', done: '复现完成', next: '尚未修改代码' }],
  ['codex', { op: 'deliver', itemId: 'W1', expectRev: 3, summary: '修复按钮裁切', git: false }],
  ['user', { op: 'item.create', title: '接口文档', owner: 'claude' }],
  ['claude', { op: 'claim', itemId: 'W2', expectRev: 1 }],
  ['claude', { op: 'block', itemId: 'W2', expectRev: 2, on: 'codex', what: '等接口定稿' }],
  ['claude', { op: 'request', kind: 'decision', to: ['user'], title: '是否保留旧接口？' }],
]);

test('counts, latest progress and delivery are shown; no version reads as text, never vnull (U01)', () => {
  const team = teamView(state, { private: true, execution: { state: 'ready' }, task: null });
  const { view } = render(team);
  const text = textOf(view.toJSON());
  assert.match(text, /工作项/u);
  assert.match(text, /无版本/u);
  assert.doesNotMatch(text, /vnull|undefined|NaN/u);
  assert.match(text, /复现完成/u);
  assert.match(text, /已交付，待验收/u);
  assert.match(text, /等你处理（1）/u);
});

test('filters: blocked and to-accept show only their items', () => {
  const { view } = render(teamView(state, { private: true }));
  const tabs = view.root.findAll(n => n.props.role === 'tab');
  act(() => tabs.find(n => textOf(n) === '阻塞').props.onClick());
  let titles = view.root.findAll(n => n.props.className === 'dpt-team-title').map(n => textOf(n));
  assert.deepEqual(titles, ['接口文档']);
  act(() => tabs.find(n => textOf(n) === '待验收').props.onClick());
  titles = view.root.findAll(n => n.props.className === 'dpt-team-title').map(n => textOf(n));
  assert.equal(titles.length, 1);
  assert.match(titles[0], /修复窄屏/u);
  act(() => tabs.find(n => textOf(n) === '与我有关').props.onClick());
  titles = view.root.findAll(n => n.props.className === 'dpt-team-title').map(n => textOf(n));
  assert.equal(titles.length, 1, 'the user reviews W1; W2 has no request about it to the user');
});

test('accepting a delivery sends one request however often it is clicked; paused shows the note', async () => {
  const team = teamView(state, { private: true, execution: { state: 'paused' } });
  const { view, posts, release } = render(team);
  assert.match(textOf(view.toJSON()), /Deep PTC 已暂停/u);
  const head = view.root.findAll(n => n.props.className === 'dpt-team-item-head')[0];
  act(() => head.props.onClick());
  const accept = () => view.root.findAll(n => n.type === 'button' && textOf(n) === '验收通过')[0];
  await act(async () => { accept().props.onClick(); });
  const busy = view.root.findAll(n => n.type === 'button' && textOf(n) === '处理中…')[0];
  assert.equal(busy.props.disabled, true);
  await act(async () => { busy.props.onClick?.(); });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.op, 'review');
  assert.equal(posts[0].body.verdict, 'pass');
  assert.equal(posts[0].body.deliveryId, 'D1');
  assert.ok(posts[0].body.opId);
  assert.equal('from' in posts[0].body, false, 'the browser never names its actor');
  await act(async () => { release(); });
});

test('Git setup authorizes a local repository, binds an existing worktree and clears the lease', async () => {
  const team = teamView(state, { private: true });
  team.repos = [{ id:'rp-a', label:'样本', path:'/sample' }];
  team.members.find(m => m.id==='codex').lease = {label:'work',branch:'dev',path:'/sample/work'};
  const { view, posts, release } = render(team);
  const click = async op => {
    const button = view.root.findByProps({'data-dpt-git':op});
    assert.equal(button.props.disabled, false);
    const count = posts.length;
    await act(async () => { button.props.onClick(); button.props.onClick(); });
    assert.equal(posts.length, count + 1);
    await act(async () => { release(); });
    const {body} = posts.at(-1);
    assert.ok(body.opId);
    assert.equal(body.sessionId, 's1');
    assert.equal(body.op, op);
    return body;
  };
  const fill = (key, value) => act(() => view.root.findByProps({'aria-label':t(key)}).props.onChange({target:{value}}));
  fill('teamRepoPath',' /sample ');
  assert.equal((await click('repo.add')).path,'/sample');
  fill('teamTreePath','/sample/work');
  const bind = await click('lease.set');
  assert.equal(bind.member,'codex');
  assert.equal(bind.path,'/sample/work');
  assert.equal((await click('lease.clear')).member,'codex');
  const select = view.root.findByProps({'aria-label':t('teamGitMember')});
  assert.ok(select.findByProps({value:'opencode'}));
  fill('teamGitMember','opencode');
  fill('teamTreePath','/sample/open-work');
  assert.equal((await click('lease.set')).member,'opencode');
});

test('the Git check buttons pin the displayed delivery, revision and target, and show conflicts', async () => {
  const team = teamView(state,{private:true});
  const item=team.items.find(i=>i.id==='W1'), delivery=item.deliveries.at(-1);
  delivery.git={commit:'c'.repeat(40),files:[{status:'M',path:'src/a.js'}]};
  item.trial={deliveryId:delivery.id,target:'main',outcome:'conflicts',conflicts:['src/a.js']};
  const {view,posts,release}=render(team);
  act(()=>view.root.findAllByProps({className:'dpt-team-item-head'})[0].props.onClick());
  assert.match(textOf(view.toJSON()),/试合并存在冲突/u);
  const field=view.root.findByProps({'aria-label':t('teamTarget')});
  act(()=>field.props.onChange({target:{value:'main'}}));
  for(const op of ['trial.record','merge.record']){
    await act(async()=>{view.root.findByProps({'data-dpt-git':op}).props.onClick();});
    const {body}=posts.at(-1);
    assert.deepEqual([body.op,body.itemId,body.deliveryId,body.expectRev,body.target],[op,item.id,delivery.id,item.rev,'main']);
    await act(async()=>{release();});
  }
});
