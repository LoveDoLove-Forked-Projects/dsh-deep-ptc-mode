// The skill card in the composer dock: shown only while a compaction asks which loaded skills stay.
// Each skill has a switch; Confirm sends the choice. The turn waits for it once the card is on screen.
export function createSkillCard({ React, h, tf, commandText, SkillSwitch, projectionValue, useCardReceipts }) {
  const SKILL_ROWS = 4;

  const SkillIcon = () => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M3.5 2.75h6.25L12.5 5.5v7.75H3.5z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
    h('path', { d: 'M9.5 2.75V5.75h3M5.75 8.5h4.5M5.75 10.75h3', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }));

  // Deep PTC's own skills carry a summary in the display language; other skills show the catalog text.
  function skillSummary(row, t) {
    if (!row.name.startsWith('deep-ptc-')) return row.description ?? '';
    const key = 'skillDesc:' + row.name;
    const localized = t(key);
    return typeof localized === 'string' && localized !== '' && localized !== key ? localized : row.description ?? '';
  }

  function SkillCard({ sessionId, state, setSkill, setAll, decide, t }) {
    const [busy, setBusy] = React.useState(false);
    const [expanded, setExpanded] = React.useState(false);
    const id = state.decision.id;
    // The receipt tells the waiting turn that the question reached the screen.
    const ref = useCardReceipts(sessionId, ['skills:' + id]);
    async function run(action) {
      setBusy(true);
      try { await action(); } catch { /* the projection is authoritative */ } finally { setBusy(false); }
    }
    const closing = state.skills.filter(row => !row.enabled).length;
    const rows = expanded ? state.skills : state.skills.slice(0, SKILL_ROWS);
    return h('section', { ref, className: 'dpt-card dpt-skills', 'aria-label': t('skillTitle') },
      h('header', { className: 'dpt-card-head' }, h(SkillIcon),
        h('div', { className: 'dpt-card-titles' },
          h('span', { className: 'dpt-card-title' }, t('skillTitle')),
          h('span', { className: 'dpt-card-sub' }, tf(t, 'skillLoaded', { count: state.skills.length }),
            closing ? h(React.Fragment, null, ' · ', h('span', { 'data-tone': 'warn' }, tf(t, 'skillClosing', { count: closing }))) : null)),
        h('div', { className: 'dpt-card-actions' },
          h('button', { type: 'button', className: 'dpt-btn', disabled: busy || closing === 0, 'aria-busy': busy,
            onClick: () => { void run(() => setAll(true)); } }, t('skillKeepAll')),
          h('button', { type: 'button', className: 'dpt-btn', disabled: busy || closing === state.skills.length, 'aria-busy': busy,
            onClick: () => { void run(() => setAll(false)); } }, t('skillCloseAll')),
          h('button', { type: 'button', className: 'dpt-btn', 'data-primary': '', disabled: busy, 'aria-busy': busy,
            onClick: () => { void run(() => decide(id)); } }, t('skillConfirm')))),
      h('ul', { className: 'dpt-skill-list' }, ...rows.map(row => h('li', { key: row.name, className: 'dpt-skill', 'data-off': row.enabled ? undefined : '' },
        h('div', { className: 'dpt-skill-text' },
          h('span', { className: 'dpt-skill-name' }, h('span', null, row.name)),
          h('span', { className: 'dpt-skill-desc', title: skillSummary(row, t) || t('skillNoDescription') }, skillSummary(row, t) || t('skillNoDescription'))),
        h(SkillSwitch, { on: row.enabled, disabled: busy, label: row.name, onChange: value => { void run(() => setSkill(row.name, value)); } })))),
      h('footer', { className: 'dpt-card-foot' }, h('span', null, t('skillHint')),
        state.skills.length > SKILL_ROWS ? h('button', { type: 'button', className: 'dpt-link', onClick: () => setExpanded(!expanded) },
          expanded ? t('skillShowLess') : tf(t, 'skillShowAll', { count: state.skills.length })) : null));
  }

  function SkillDock(props) {
    // Registered for every session; only the main Deep PTC conversation reads the skill projection.
    let preset;
    try { preset = props.useProjection('agentPreset'); } catch { return null; }
    const delegated = projectionValue(props.useProjection, 'deepPtcCards')?.delegated;
    if (preset !== 'deep-ptc' || delegated) return null;
    return h(SkillQuestion, props);
  }

  // A component of its own so the projection hook runs on every render of a Deep PTC dock.
  function SkillQuestion(props) {
    // Projection failures are not caught: a silent null would make a broken card look like "no question".
    const state = props.useProjection('deepPtcSkills');
    if (!state?.decision?.open || !Array.isArray(state.skills) || state.skills.length === 0) return null;
    return h(SkillCard, { ...props, state });
  }

  // The skill switches run a host command, and the host logs every command. The log keeps it; the
  // conversation shows nothing for a success and a short line for a failure.
  function SkillCommandRow({ node, t }) {
    const outcome = node?.outcome;
    if (outcome?.kind === 'error') return h('div', { className: 'dpt-command-error', role: 'status' }, commandText(outcome.text, t));
    return h('span', { hidden: true, 'data-dpt-hidden-command': SKILL_COMMAND_NAME });
  }

  const SKILL_COMMAND_NAME = 'deep-ptc-skill-state';

  function runSkillCommand(child, sessionId, payload) {
    const execute = child.remote?.commands?.execute;
    if (typeof execute !== 'function') return Promise.resolve({ ok: false, error: { message: 'unavailable' } });
    // The remote command API takes the full line plus attachments. The JSON payload is command input.
    return execute(sessionId, `/${SKILL_COMMAND_NAME} ` + JSON.stringify(payload), []);
  }

  return { SkillDock, SkillCommandRow, SKILL_COMMAND_NAME, runSkillCommand, skillSummary };
}
