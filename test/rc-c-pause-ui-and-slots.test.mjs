// 2.9.0 C-module tests: Task pause/resume UI against B's deepPtcTask projection,
// duplicate-click & stale-receipt prevention, main/sidecar/sidebar/subagent/legacy/ordinary-PTC
// coverage, narrow-screen (375px) & desktop layout, RC frontend slot & style isolation checks,
// and UI skill / example verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';

import { build as buildClient } from '../scripts/build-client.mjs';
import { LEDGER_EVENT, blankLedger, foldLedger, records } from '../lib/interaction/ledger-state.mjs';
import { readQuestionInput } from '../lib/cards/card-questions.mjs';

function makeFixture({
  formValue = { taskSystem: true, deepGroup: true, conversationCards: true, questionCards: true },
  executeImpl,
  width = 1200,
} = {}) {
  let plugin;
  const slots = new Map();
  const commands = [];
  const prompts = [];
  const snapshot = { status: 'ready', writable: true, revision: 1, value: { ...formValue } };
  const form = { getSnapshot: () => snapshot, subscribe: () => () => {}, async mutate() { return true; } };
  const { bundle, problems } = buildClient();
  assert.deepEqual(problems, [], 'client bundle builds with zero hidden-dependency problems');

  const parent = { getBoundingClientRect: () => ({ top: 0, right: width, bottom: 800, width, height: 800 }) };
  const region = {
    parentElement: parent, isConnected: true,
    getBoundingClientRect: parent.getBoundingClientRect,
    getAttribute: () => 's1', closest: () => null, querySelector: () => null,
    toggleAttribute() {}, removeAttribute() {}, style: { setProperty() {}, removeProperty() {} },
    contains: node => node === region,
  };
  const doc = {
    body: { hasAttribute: () => false, toggleAttribute() {}, removeAttribute() {}, appendChild() {} },
    head: { appendChild() {} },
    createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    querySelector: () => null,
    querySelectorAll: sel => sel === '[data-conversation-region="chat"]' ? [region] : [],
    addEventListener() {}, removeEventListener() {},
  };

  vm.runInNewContext(bundle, {
    window: {
      __ModuleLoader__: {
        load: def => {
          plugin = def.factory(name => name === 'react-dom' ? { createPortal: node => node } : React);
        },
      },
      innerWidth: width, innerHeight: 800, addEventListener() {}, removeEventListener() {},
    },
    document: doc,
    setInterval, clearInterval, setTimeout, clearTimeout, URLSearchParams,
    requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout,
    localStorage: { getItem: () => null, setItem() {} },
  });

  const ctx = {
    uiConversation: { events: { register() {} } },
    locale: {
      bind: () => (key, values) => values ? `${key}${JSON.stringify(values)}` : key,
      register() {},
      getSnapshot: () => ({ revision: 0 }),
      subscribe: () => () => {},
    },
    effect: fn => fn(),
    get: () => undefined,
    configForms: { get: () => form, whileServed: (_n, fn) => fn() },
    sidebarRightTabs: { register: () => () => {} },
    remote: {
      commands: {
        async execute(sessionId, line, attachments) {
          commands.push({ sessionId, line, attachments });
          if (executeImpl) return executeImpl(sessionId, line, attachments);
          return { ok: true, value: { result: { kind: 'success', text: 'ok' } } };
        },
      },
      session: {
        async prompt(req) { prompts.push(req); return { ok: true }; },
      },
    },
    slots: {
      inject: (_name, cb) => cb(),
      register: (slot, render) => {
        slots.set(`${slot.name}#${slot.id ?? slot.key}`, { slot, render });
        return () => slots.delete(`${slot.name}#${slot.id ?? slot.key}`);
      },
    },
  };
  ctx.inject = (_deps, cb) => cb(ctx);
  plugin.apply(ctx);
  return { slots, commands, prompts, bundle };
}

const baseTask = (overrides = {}) => ({
  status: 'confirmed',
  current: 4,
  rev: 19,
  title: 'Ship DeepPTC 2.9.0 RC',
  paused: false,
  versions: [{
    v: 4,
    items: [
      { id: 'G1', section: 'goal', text: 'Ship DeepPTC 2.9.0 RC' },
      { id: 'A1', section: 'acceptance', text: 'Verify pause and resume controls' },
    ],
  }],
  progress: {},
  ...overrides,
});

const waitingCards = () => {
  let ledger = foldLedger(blankLedger(), { type: 'turn/start', seq: 1, data: { turn: 1 } });
  const q = readQuestionInput({
    title: 'Pick next step',
    questions: [{ id: 'q', prompt: 'Continue or wait?', options: [{ value: 'wait', label: '等我测' }, { value: 'continue', label: '继续' }] }],
  }).card;
  ledger = foldLedger(ledger, { type: LEDGER_EVENT, seq: 2, data: records.show(ledger, 'q1', q) });
  return ledger;
};

const jsonOf = view => JSON.stringify(view.toJSON());
const textOf = node => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');

// ---------------------------------------------------------------------------------------------------
// 1. Pause/Resume interaction, 4 distinct states, duplicate-click & stale-receipt protection
// ---------------------------------------------------------------------------------------------------

test('a pending revision keeps cancellation accessible for an unfinished sleep task', async () => {
  const f = makeFixture({});
  const dock = f.slots.get('conversation.input.dock#deep-ptc-task');
  const task = baseTask({ status: 'pending' });
  const render = taskOpen => React.createElement(dock.render, { ...dock.slot.inject('s1'),
    useProjection: key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcTask' ? task
      : key === 'deepPtcSleep' ? { on: true, phase: 'idle', taskOpen } : undefined });
  let view;
  await act(async () => { view = Renderer.create(render(true)); });
  try {
    assert.equal(view.root.findByProps({ 'data-dpt-task-op': 'request-drop' }).props.disabled, false);
    await act(async () => view.update(render(false)));
    assert.equal(view.toJSON(), null);
  } finally { await act(async () => view.unmount()); }
});

test('TaskDock distinguishes waiting, paused (hold), stopped (paused), and active confirmed task; guards duplicate clicks and stale receipts', async () => {
  let resolveCmd;
  const f = makeFixture({
    executeImpl: () => new Promise(resolve => { resolveCmd = resolve; }),
  });
  const dock = f.slots.get('conversation.input.dock#deep-ptc-task');
  assert.ok(dock, 'deep-ptc-task slot registered');
  assert.ok(f.slots.get('conversation.chat.commandview#deep-ptc-task-control'), 'quiet command view registered');

  const renderDock = (task, cards, preset = 'deep-ptc', sessionId = 's1') => React.createElement(dock.render, {
    ...dock.slot.inject(sessionId),
    useProjection: key => key === 'agentPreset' ? preset : key === 'deepPtcTask' ? task : key === 'deepPtcCards' ? cards : undefined,
  });

  let view;
  // A) Active confirmed task -> shows taskExecActive + Pause button
  await act(async () => { view = Renderer.create(renderDock(baseTask())); });
  try {
    assert.match(jsonOf(view), /taskExecActive/u);
    assert.equal(view.root.findAllByProps({ 'data-dpt-task-op': 'pause' }).length, 1);

    // B) Waiting for user answer -> shows taskExecWaiting
    await act(async () => { view.update(renderDock(baseTask(), waitingCards())); });
    assert.match(jsonOf(view), /taskExecWaiting/u);
    assert.match(jsonOf(view), /taskWaitingHint/u);

    // C) Legacy stopped (paused: true, no hold) -> shows taskExecStopped, distinct from persistent hold
    await act(async () => { view.update(renderDock(baseTask({ paused: true, hold: undefined }))); });
    assert.match(jsonOf(view), /taskExecStopped/u);
    assert.match(jsonOf(view), /taskStoppedHint/u);
    assert.equal(view.root.findAllByProps({ 'data-dpt-task-op': 'resume' }).length, 0, 'legacy stop does not show hold Resume');

    // D) Persistent hold -> shows taskExecPaused, hold.reason, source, taskInForce, and Resume button
    const heldTask = baseTask({ paused: true, hold: { reason: '等待用户测试', source: 'card' } });
    await act(async () => { view.update(renderDock(heldTask)); });
    assert.match(jsonOf(view), /taskExecPaused/u);
    assert.match(jsonOf(view), /等待用户测试/u);
    assert.match(jsonOf(view), /taskHoldSource_card/u);
    assert.match(jsonOf(view), /taskInForce/u);
    const resumeBtn = view.root.findByProps({ 'data-dpt-task-op': 'resume' });
    assert.equal(resumeBtn.props.disabled, false);

    // Double-clicking Resume synchronously sends ONLY ONE /deep-ptc-task-control command
    await act(async () => {
      resumeBtn.props.onClick();
      resumeBtn.props.onClick();
    });
    assert.equal(f.commands.length, 1, 'duplicate click must not fire twice');
    assert.equal(f.prompts.length, 0, 'never sends ordinary chat prompt as resume');
    assert.equal(f.commands[0].sessionId, 's1');
    assert.ok(f.commands[0].line.startsWith('/deep-ptc-task-control '));
    assert.deepEqual(JSON.parse(f.commands[0].line.slice('/deep-ptc-task-control '.length)), {
      op: 'resume', sessionId: 's1', rev: 19, via: 'panel',
    });
    assert.equal(view.root.findByProps({ 'data-dpt-task-op': 'resume' }).props.disabled, true);

    // Command succeeds, but stale projection (rev 18) arrives -> stays pending until real receipt arrives
    await act(async () => {
      resolveCmd({ ok: true, value: { result: { kind: 'success', text: 'resumed' } } });
    });
    await act(async () => {
      view.update(renderDock(baseTask({ rev: 18, paused: true, hold: { reason: '等待用户测试', source: 'card' } })));
    });
    assert.equal(view.root.findByProps({ 'data-dpt-task-op': 'resume' }).props['aria-busy'], 'true', 'stale rev 18 does not clear pending');

    // Authoritative projection receipt (rev 20, hold cleared) -> UI transitions to active
    await act(async () => {
      view.update(renderDock(baseTask({ rev: 20, paused: false, hold: undefined })));
    });
    assert.match(jsonOf(view), /taskExecActive/u);
    assert.equal(view.root.findByProps({ 'data-dpt-task-op': 'pause' }).props.disabled, false);

    // E) was-confirmed + hold -> Resume disabled with reconfirmation hint
    await act(async () => {
      view.update(renderDock(baseTask({ status: 'was-confirmed', rev: 21, paused: true, hold: { reason: '等待用户测试', source: 'card' } })));
    });
    assert.equal(view.root.findByProps({ 'data-dpt-task-op': 'resume' }).props.disabled, true);
    assert.match(jsonOf(view), /taskReconfirmBeforeResume/u);

    // F) Server returns B's structured [dpt:task-control:stale] code -> maps via code, never parses prose
    const staleFixture = makeFixture({
      executeImpl: async () => ({ ok: true, value: { result: { kind: 'error', text: '[dpt:task-control:stale] version mismatch' } } }),
    });
    const staleDock = staleFixture.slots.get('conversation.input.dock#deep-ptc-task');
    let staleView;
    await act(async () => {
      staleView = Renderer.create(React.createElement(staleDock.render, {
        ...staleDock.slot.inject('s1'),
        useProjection: key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcTask' ? heldTask : undefined,
      }));
    });
    try {
      await act(async () => staleView.root.findByProps({ 'data-dpt-task-op': 'resume' }).props.onClick());
      assert.match(jsonOf(staleView), /taskControlErr_stale/u, 'maps [dpt:task-control:stale] to localized error');
    } finally {
      await act(async () => staleView.unmount());
    }

    // G) B-C2: option/button with effect:"pause" shows display-only tag and never sends effect in command payload
    const cardFixture = makeFixture();
    const cardSlot = cardFixture.slots.get('conversation.chat.node#deep-ptc-cards');
    const ledger = {
      v: 1, turn: 1, seq: 2,
      versions: [{
        id: 'c1', rev: 1, group: 'g1', anchor: 'g1', kind: 'card', phase: 'open', title: 'Test handoff',
        blocks: [{ type: 'choice', name: 'go', label: 'Next', options: [
          { value: 'wait', label: 'Wait for me', effect: 'pause' },
          { value: 'next', label: 'Proceed' },
        ] }],
        actions: [{ id: 'ok', label: 'Submit', reply: 'Picked', effect: 'pause' }],
      }],
    };
    let cardView;
    await act(async () => {
      cardView = Renderer.create(React.createElement(cardSlot.render, {
        ...cardSlot.slot.inject('s1'),
        node: { data: { anchor: 'g1' } },
        useProjection: key => key === 'deepPtcCards' ? ledger : undefined,
      }));
    });
    try {
      assert.match(jsonOf(cardView), /cardEffectPause/u, 'shows display-only pause indicator');
      const waitOpt = cardView.root.findAll(n => n.type === 'button' && n.props.role === 'radio')[0];
      await act(async () => waitOpt.props.onClick());
      const submitBtn = cardView.root.findByProps({ className: 'dpt-cc-btn' });
      await act(async () => submitBtn.props.onClick());
      assert.equal(cardFixture.commands.length, 1);
      const sentPayload = JSON.parse(cardFixture.commands[0].line.slice('/deep-ptc-card-act '.length));
      assert.equal(sentPayload.effect, undefined, 'client never self-reports effect to server');
    } finally {
      await act(async () => cardView.unmount());
    }
  } finally {
    await act(async () => view.unmount());
  }
});

// ---------------------------------------------------------------------------------------------------
// 2. Surfaces: Subagent read-only, Legacy session, Ordinary PTC isolation, Sidecar & Narrow screen
// ---------------------------------------------------------------------------------------------------

test('subagents are read-only, ordinary PTC is never polluted, and side panel works on desktop and 375px narrow screen', async () => {
  // Desktop (1200px) & narrow screen (375px)
  for (const width of [1200, 375]) {
    const f = makeFixture({ width });
    const dock = f.slots.get('conversation.input.dock#deep-ptc-task');
    const side = f.slots.get('conversation.composer.dock#deep-ptc-side');
    const groupHeader = f.slots.get('conversation.session.header.actions#deep-ptc-group');

    // Ordinary PTC gets ZERO controls from DeepPTC
    let ptcView;
    await act(async () => {
      ptcView = Renderer.create(React.createElement(React.Fragment, null,
        React.createElement(dock.render, { ...dock.slot.inject('s-ptc'), useProjection: key => key === 'agentPreset' ? 'ptc' : key === 'deepPtcTask' ? baseTask() : undefined }),
        React.createElement(side.render, { ...side.slot.inject('s-ptc'), sessionId: 's-ptc', useProjection: key => key === 'agentPreset' ? 'ptc' : undefined }),
        React.createElement(groupHeader.render, { sessionId: 's-ptc', useProjection: key => key === 'agentPreset' ? 'ptc' : undefined }),
      ));
    });
    try {
      assert.equal(ptcView.toJSON(), null, `ordinary PTC is clean at width ${width}`);
    } finally {
      await act(async () => ptcView.unmount());
    }

    // Subagent task is read-only (no Pause/Resume action buttons)
    let subView;
    await act(async () => {
      subView = Renderer.create(React.createElement(dock.render, {
        ...dock.slot.inject('s-sub'),
        useProjection: key => key === 'agentPreset' ? 'deep-ptc'
          : key === 'deepPtcTask' ? baseTask({ delegated: true, hold: { reason: '主任务暂停', source: 'panel' } })
          : undefined,
      }));
    });
    try {
      assert.equal(subView.root.findAllByProps({ 'data-dpt-task-op': 'resume' }).length, 0);
      assert.equal(subView.root.findAllByProps({ 'data-dpt-task-op': 'pause' }).length, 0);
      assert.match(jsonOf(subView), /taskDelegatedReadonly/u);
    } finally {
      await act(async () => subView.unmount());
    }

    // Side panel (sidebar tab host renders full DeepPtcPanel cleanly at both 1200px and 375px)
    const tabHost = f.slots.get('sidebar.right.pane.tab#dsh-deep-ptc-mode');
    const sideInjected = tabHost.slot.inject('s1');
    let sideView;
    await act(async () => {
      sideView = Renderer.create(React.createElement(side.render, {
        ...side.slot.inject('s1'),
        sessionId: 's1',
        useProjection: key => key === 'agentPreset' ? 'deep-ptc'
          : key === 'deepPtcTask' ? baseTask({ hold: { reason: '等我测完', source: 'card' } })
          : undefined,
        useSessions: sel => sel({}),
        useSessionStatus: sel => sel(new Map()),
      }));
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    try {
      if (width === 1200) {
        // Docked sidecar renders TaskControlBanner with Resume button
        const btn = sideView.root.findByProps({ 'data-dpt-task-op': 'resume' });
        await act(async () => btn.props.onClick());
        assert.equal(f.commands.length, 1, 'sidecar Resume fires one command');
      } else {
        // Narrow screen (375px): sidecar does NOT globally occlude the conversation until user opens capsule
        assert.equal(sideView.root.findAllByProps({ className: 'dpt-sidecar' }).length, 0, 'narrow screen avoids global occlusion');
        // Clicking capsule opens floating peek with TaskControlBanner
        await act(async () => sideView.root.findByProps({ className: 'dpt-capsule' }).props.onClick());
        assert.equal(sideView.root.findAllByProps({ className: 'dpt-sidecar' }).length, 1);
        assert.match(jsonOf(sideView), /等我测完/u);
      }
      assert.equal(typeof sideInjected.runTaskControl, 'function');
    } finally {
      await act(async () => sideView.unmount());
    }
  }
});

// ---------------------------------------------------------------------------------------------------
// 3. /side conversations (side: true + deepPtcCards.own): hide pause/resume, deep sleep & main-task
//    edits, make inherited cards (posted < own) view-only, and keep independent questions interactive.
// ---------------------------------------------------------------------------------------------------

test('/side sessions hide pause/resume, deep sleep, group header, and inherited cards while keeping independent questions live', async () => {
  const f = makeFixture({ width: 1200 });
  const dock = f.slots.get('conversation.input.dock#deep-ptc-task');
  const waitDock = f.slots.get('conversation.input.dock#deep-ptc-waiting');
  const sidePanel = f.slots.get('conversation.composer.dock#deep-ptc-side');
  const groupHeader = f.slots.get('conversation.session.header.actions#deep-ptc-group');
  const cardsSlot = f.slots.get('conversation.chat.node#deep-ptc-cards');

  const sideTask = baseTask({ side: true, paused: true, hold: { reason: '主任务暂停', source: 'card' } });
  const sideCards = {
    v: 1, turn: 2, seq: 15, side: true, own: 10,
    versions: [
      // Inherited card from main conversation before fork (posted 4 < own 10) -> view-only!
      {
        id: 'inherited-q', rev: 1, group: 'g-old', anchor: 'g-old', posted: 4, kind: 'question', phase: 'open',
        title: 'Inherited parent question',
        questions: [{ id: 'p', prompt: 'Parent prompt', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }],
      },
      // Main-task modification card in side conversation -> view-only!
      {
        id: 'side-task-confirm', rev: 2, group: 'g-task', anchor: 'g-task', posted: 11, kind: 'task-confirm', phase: 'open',
        title: 'Modify main task', items: [{ id: 'G1', section: 'goal', text: 'Change main task' }],
      },
      // Independent question posted inside /side after fork (posted 12 >= own 10) -> LIVE!
      {
        id: 'own-q', rev: 3, group: 'g-own', anchor: 'g-own', posted: 12, kind: 'question', phase: 'open',
        title: 'Side independent question',
        questions: [{ id: 's', prompt: 'Pick side option', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] }],
      },
    ],
  };

  const useProjection = key => key === 'agentPreset' ? 'deep-ptc'
    : key === 'deepPtcTask' ? sideTask
    : key === 'deepPtcCards' ? sideCards
    : key === 'deepPtcSleep' ? { on: false, phase: 'off' }
    : undefined;

  let view;
  await act(async () => {
    view = Renderer.create(React.createElement(React.Fragment, null,
      React.createElement(dock.render, { ...dock.slot.inject('s-side'), useProjection }),
      React.createElement(groupHeader.render, { sessionId: 's-side', useProjection }),
      React.createElement(sidePanel.render, { ...sidePanel.slot.inject('s-side'), sessionId: 's-side', useProjection, useSessions: sel => sel({}), useSessionStatus: sel => sel(new Map()) }),
      React.createElement(waitDock.render, { ...waitDock.slot.inject('s-side'), useProjection }),
      React.createElement(cardsSlot.render, { ...cardsSlot.slot.inject('s-side'), node: { data: { anchor: 'g-old' } }, useProjection }),
      React.createElement(cardsSlot.render, { ...cardsSlot.slot.inject('s-side'), node: { data: { anchor: 'g-task' } }, useProjection }),
      React.createElement(cardsSlot.render, { ...cardsSlot.slot.inject('s-side'), node: { data: { anchor: 'g-own' } }, useProjection }),
    ));
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  try {
    const out = jsonOf(view);
    // TaskDock, TaskControlBanner, DeepSleepSection, and DeepGroupHeaderButton are hidden
    assert.equal(view.root.findAllByProps({ className: 'dpt-taskdock' }).length, 0, 'TaskDock hidden in /side');
    assert.equal(view.root.findAllByProps({ 'data-dpt-task-op': 'resume' }).length, 0, 'no resume control in /side');
    assert.equal(view.root.findAllByProps({ 'data-dpt-task-op': 'pause' }).length, 0, 'no pause control in /side');
    assert.equal(view.root.findAllByProps({ className: 'dpt-dg-header' }).length, 0, 'Deep Group header hidden in /side');
    assert.doesNotMatch(out, /sleepSection/u, 'Deep Sleep section hidden in /side');

    // WaitingDock lists ONLY the independent post-fork question (not inherited-q or side-task-confirm)
    const waitRows = view.root.findAll(n => n.type === 'button' && n.props.className === 'dpt-wait-row');
    assert.equal(waitRows.length, 1);
    assert.match(textOf(waitRows[0]), /Side independent question/u);

    // Inherited card & task-confirm card render archived (view-only, no submit buttons); own-q renders live!
    const cards = view.root.findAll(n => (n.type === 'section' || n.type === 'form') && typeof n.props.className === 'string' && n.props.className.includes('dpt-cc'));
    const inheritedCard = cards.find(c => c.props['aria-label'] === 'Inherited parent question');
    const taskConfirmCard = cards.find(c => c.props['aria-label'] === 'Modify main task');
    const ownCard = cards.find(c => c.props['aria-label'] === 'Side independent question');
    assert.equal(inheritedCard.props['data-archived'], 'side-inherited');
    assert.equal(taskConfirmCard.props['data-archived'], 'side-readonly');
    assert.equal(ownCard.props['data-archived'], undefined, 'independent /side question remains live');
  } finally {
    await act(async () => view.unmount());
  }
});

// ---------------------------------------------------------------------------------------------------
// 4. RC slot isolation, CSS checks, and 3 UI Skills / examples verification
// ---------------------------------------------------------------------------------------------------

test('RC slot rules (isolation: isolate, portal data-plugin, no duplicate session panel slots) and 3 UI skills are verified', () => {
  const { bundle, slots } = makeFixture();
  // Contribute one named section, leaving official environment and activity ownership alone.
  const panel = slots.get('conversation.session.panel.section#deep-ptc');
  assert.equal(panel.slot.label(), 'sideTitle');
  assert.equal(typeof panel.slot.inject('main').runVirtual, 'function');
  assert.equal(slots.has('conversation.session.panel.section#environment'), false);
  assert.equal(slots.has('conversation.hero.options#remote-exec-host'), false);

  // RC conversation.view views declare isolation: isolate
  assert.match(bundle, /\.dpt-pv\{[^}]*isolation:isolate/u);
  assert.match(bundle, /\.dpt-dg-chat\{[^}]*isolation:isolate/u);

  // Portaled overlays carry data-plugin for RC @scope readiness
  assert.match(bundle, /className: 'dpt-dg-popover',\s*'data-plugin': 'dsh-deep-ptc-mode'/u);
  assert.match(bundle, /className: 'dpt-dg-menu',\s*'data-plugin': 'dsh-deep-ptc-mode'/u);
  assert.match(bundle, /className: 'dpt-sidecar',\s*'data-plugin': PLUGIN/u);

  // 3 UI Skills & HTML examples updated cleanly
  const webTesting = readFileSync(new URL('../lib/skill/bundled-skills/local-web-testing.md', import.meta.url), 'utf8');
  const frontend = readFileSync(new URL('../lib/skill/bundled-skills/frontend-design.md', import.meta.url), 'utf8');
  const visual = readFileSync(new URL('../lib/skill/bundled-skills/ui-visual-design.md', import.meta.url), 'utf8');
  const statesHtml = readFileSync(new URL('../lib/skill/bundled-skills/examples/frontend-states.html', import.meta.url), 'utf8');
  const tokensHtml = readFileSync(new URL('../lib/skill/bundled-skills/examples/visual-tokens.html', import.meta.url), 'utf8');

  assert.match(webTesting, /networkidle/u);
  assert.match(webTesting, /React 19/u);
  assert.match(frontend, /React 19/u);
  assert.match(frontend, /cordis_inspect/u);
  assert.doesNotMatch(frontend, /Cordis Inspect/u);
  assert.match(visual, /cordis_inspect/u);
  assert.match(visual, /@scope/u);
  assert.match(statesHtml, /aria-busy/u);
  assert.match(statesHtml, /data-ctx="repo-b"/u);
  assert.match(tokensHtml, />已完成</u);
  assert.match(tokensHtml, />运行中</u);
  assert.match(tokensHtml, />失败</u);
});

test('an explicit hold without a task version has a usable control and no null version', async () => {
  const f = makeFixture({});
  const dock = f.slots.get('conversation.input.dock#deep-ptc-task');
  const state = {status:'none', current:null, versions:[], rev:2, hold:{source:'panel',reason:'paused by the user'}};
  let view;
  await act(async () => {
    view = Renderer.create(React.createElement(dock.render, { ...dock.slot.inject('s1'),
      useProjection: key => key === 'agentPreset' ? 'deep-ptc' : key === 'deepPtcTask' ? state : undefined }));
  });
  try {
    const text = textOf(view.toJSON());
    assert.doesNotMatch(text, /taskVersion|vnull|taskChecks|paused by the user/);
    assert.equal(view.root.findAllByProps({'data-dpt-task-op':'resume'}).length,1);
  } finally { await act(async () => view.unmount()); }
});
