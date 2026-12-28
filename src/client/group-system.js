import { groupCliNames } from './group-members.js';

// Browser control surface. Authority and evaluation always live in the host.
export function createSystemPanel({ React, h, tf, useRunner, opId, nameOf, drafts }) {
  const builtins = [...Object.keys(groupCliNames()), 'dsh'];
  const marker = (t, key) => t('gs_' + key) || key;
  function expression(expr, t) {
    const [key, arg] = Object.entries(expr ?? {})[0] ?? [];
    const label = marker(t, key);
    if (key === 'all' || key === 'any') return label + ' (' + arg.map(x => expression(x,t)).join(' · ') + ')';
    if (key === 'due') return label + ' ' + new Date(arg).toLocaleString();
    if (key === 'accepted') return arg + ' · ' + t('teamPhase_accepted');
    return typeof arg === 'object' ? label + ' ' + Object.values(arg).join(' · ') : arg + ' · ' + label;
  }
  const badge = (t, reason) => h('span', { className:'dpt-gs-badge',
    'data-tone': ['active','ready','finished'].includes(reason) ? 'ok' :
      /quota|limit|uncertain|changed|blocked|expired|stale|asleep|unavailable|budget/u.test(reason) ? 'warn' : '' }, marker(t,reason));

  function Plan({ team, plan, entries, t, compact = false }) {
    const name = id => id === 'dsh' ? 'DSH' : nameOf(team,id);
    return h('div', { className:'dpt-gs-grid' },
      h('div', { className:'dpt-gs-meta' },
        h('strong', null, plan.title || t('gs_plan')),
        compact ? h('span',null,tf(t,'gs_ruleCount',{count:plan.rules.length})) : null,
        h('span', null, t('gs_capacity'), ' ', plan.maxStarts),
        h('span', null, t('gs_perMember'), ' ', plan.maxPerMember),
        h('span', null, t('gs_personalMax'), ' ', plan.maxResumes),
        plan.onStall ? h('span', null, t('gs_onStall')) : null),
      h('ol', { className:'dpt-gs-path' }, ...plan.rules.map(rule => {
        const item = team.items.find(i => i.id === rule.itemId);
        const policy = plan.quotaPolicy[rule.target];
        const status = entries.find(e => e.id === rule.id);
        return h('li', { key: rule.id },
          h('div', { className:'dpt-gs-step' },
            h('span', { className:'dpt-team-muted' }, rule.itemId, ' · ', item?.title),
            h('span', null, t('gs_when'), ' · ', rule.when.open === rule.itemId ? t('gs_open') : expression(rule.when,t)),
            item?.dependsOn?.length && !(item.dependsOn.length === 1 && rule.when.accepted === item.dependsOn[0])
              ? h('span', { className:'dpt-team-muted' }, t('gs_dependency'),' ',item.dependsOn.join(' + ')) : null),
          h('span', { className:'dpt-gs-arrow', 'aria-hidden':true }, '→'),
          h('div', { className:'dpt-gs-step' },
            h('strong', null, name(rule.target), ' · ', marker(t,rule.op)),
            rule.backup ? h('span',null,t('gs_fallbackReviewer'),' · ',name(rule.backup)) : null,
            h('div', { className:'dpt-team-muted dpt-gs-limits' },
              h('span',null,t('gs_each'),' ',rule.limit), h('span',null,t('gs_unknown'), ' ',policy?.whenUnknown?.[rule.id] ?? 0)),
            policy?.whenLow?.includes(rule.id) ? h('span', { 'data-tone':'warn' },t('gs_low')) : null,
            status && status.target !== rule.target ? h('span', { 'data-tone':'accent' }, t('gs_actual'),' · ',name(status.target)) : null),
          status ? badge(t,status.reason) : null);
      })));
  }

  // A single host-owned decision, rendered in the conversation and on the board.
  // Never open a second ledger wait (it would block plan.authorize itself).
  function decisionId(sessionId,team,help) {
    const plan=team.system?.plan;
    return drafts.key(sessionId,'team-decision',team.teamId,team.leaderRev,team.task?.version,
      help ? 'help' : 'plan',help?.id ?? plan?.rev,help?.at ?? plan?.at);
  }

  function DecisionButtons({ sessionId, team, help, t }) {
    const { run, error } = useRunner(sessionId);
    const key = decisionId(sessionId,team,help);
    const pending = drafts.usePending(key);
    const plan = team.system?.plan;
    const ready = team.execution?.state === 'ready' && team.task?.status === 'confirmed';
    const durable = help || team.system?.durable;
    const decide = async allow => {
      if (!key || !drafts.begin(key)) return;
      try {
        const op = help ? 'help.decide' : allow ? 'plan.authorize' : 'plan.reject';
        await run(op,{ op, opId:opId(op), leaderRev:team.leaderRev, taskVersion:team.task?.version,
          ...(help ? {id:help.id,allow} : {expectRev:plan.rev}) });
      } finally { drafts.release(key); }
    };
    return h('div',{className:'dpt-gs-decision'},
      error ? h('div',{role:'alert',className:'dpt-dg-error'},error) : null,
      !ready || !durable ? h('span',{role:'status',className:'dpt-team-muted'},t(!ready ? 'gs_paused' : 'gs_error')) : null,
      h('div',{className:'dpt-team-actions'},
        h('button',{type:'button',className:'dpt-btn dpt-btn-primary',disabled:pending || !ready || !durable,
          onClick:()=>decide(true)}, t(help ? 'teamAllowHelp' : 'gs_authorize')),
        h('button',{type:'button',className:'dpt-btn',disabled:pending,onClick:()=>decide(false)},
          t(help ? 'teamRefuseHelp' : 'gs_reject'))));
  }

  function RequestCard({ sessionId, team, help, t, choices, select }) {
    const sys=team.system, plan=sys?.plan;
    const key=decisionId(sessionId,team,help);
    const [later, setLater]=drafts.useField(key,'later',false);
    const sender=help?.from ?? plan.by;
    const who=sender === 'user' ? t('projectYou') : sender === 'dsh' ? 'DSH' : nameOf(team,sender);
    const title=help?.title || plan?.title || t('gs_plan');
    const heading=help ? t('teamHelp') : t('gs_request');
    return h('section',{className:'dpt-gs dpt-gs-card', 'data-dpt-authorization':help ? 'help':'plan',
      'aria-label':heading, 'data-collapsed':later ? '' : undefined},
      h('div',{className:'dpt-gs-head'},
        h('span',{className:'dpt-wait-dot','aria-hidden':true}),
        h('strong',{'aria-live':'polite'},who,' · ',heading),
        help ? null : h('span',{className:'dpt-gs-badge'},'v',plan.rev),
        choices.length > 1 ? h('select',{'aria-label':t('gs_pending'),value:key,onChange:e=>select(e.target.value)},
          ...choices.map((c,i)=>h('option',{key:c.key,value:c.key},(i+1)+' / '+choices.length+' · '+t(c.help?'teamHelp':'gs_plan')))) : null,
        h('button',{type:'button',className:'dpt-gs-later','aria-expanded':!later,onClick:()=>setLater(!later)},t(later?'gs_reopen':'gs_later'))),
      later ? null : h('div',{className:'dpt-gs-scroll'},
        help ? h('div',{className:'dpt-gs-grid'},h('strong',null,who,' → ',nameOf(team,help.to),' · ',title),
          h('p',null,help.body),h('p',{className:'dpt-team-muted'},t('gs_adviceOnly'))) :
          h(React.Fragment,null,h(Plan,{team,plan,entries:sys.entries,t,compact:true}),
            h('p',{className:'dpt-team-muted'},t('gs_cardScope')))),
      later ? null : h(DecisionButtons,{key,sessionId,team,help,t}));
  }

  function ApprovalTray({ sessionId, team, t }) {
    const [selected,select]=React.useState();
    if (!sessionId || !team || team.sessionId !== sessionId) return null;
    const sys=team.system, plan=sys?.plan;
    const current = binding => binding && binding.taskVersion === team.task?.version && binding.leaderRev === team.leaderRev;
    const choices=[];
    if (sys?.status === 'pending' && plan?.status === 'pending' && sys.planRev === plan.rev &&
      current(plan.scope) && plan.scope.sessionId === sessionId && plan.scope.teamId === team.teamId &&
      plan.scope.leader === team.leader && [team.leader,'user'].includes(plan.by)) {
      choices.push({key:decisionId(sessionId,team)});
    }
    for (const help of team.help ?? []) {
      if (help.status === 'pending' && current(help) && help.from === team.leader) {
        choices.push({key:decisionId(sessionId,team,help),help});
      }
    }
    const choice=choices.find(c=>c.key===selected) ?? choices[0];
    if (!choice) return null;
    return h(RequestCard,{key:choice.key,sessionId,team,t,help:choice.help,choices,select});
  }

  // Default plan from the existing board. Preview and commit are separate, and
  // commit never grants permission. A changed preview cannot be authorized here.
  function Builder({ team, send, busy, t }) {
    const [rework, setRework] = React.useState(0);
    const [unknown, setUnknown] = React.useState(1);
    const [preview, setPreview] = React.useState();
    const rules = [], loops = [], quotaPolicy = {};
    for (const item of team.items) {
      if (item.closedAt || item.taskVersion !== team.task.version || !builtins.includes(item.owner) ||
          ['accepted','accepted_merged'].includes(item.phase)) continue;
      const id = item.id;
      const reviewer = item.reviewers.find(r => builtins.includes(r) && r !== item.owner);
      if (!item.startedAt) rules.push({ id:'run-' + id, when:item.dependsOn.length
        ? { all:item.dependsOn.map(accepted => ({ accepted })) } : { open:id }, action:{ start:id, target:item.owner } });
      if (reviewer) rules.push({ id:'check-' + id, when:{ submitted:id }, action:{ review:id, target:reviewer }, limit:1 + rework });
      if (rework && reviewer) {
        const loop = 'loop-' + id;
        rules.push({ id:'fix-' + id, when:{ changesRequested:id }, action:{ revise:id, target:item.owner }, loop });
        loops.push({ id:loop, item:id, limit:rework, onExhausted:'leaderDecision' });
      }
    }
    for (const r of rules) {
      const policy = quotaPolicy[r.action.target] ??= { whenUnknown:{} };
      policy.whenUnknown[r.id] = unknown;
    }
    const select = (label, value, set) => h('label', null, t(label), ' ',
      h('select', { disabled:!!busy, value, onChange:e => { setPreview(undefined); set(Number(e.target.value)); } },
        ...[0,1,2,3].map(n => h('option', { key:n, value:n },n))));
    const plan = { rules, loops, quotaPolicy };
    return h('details', { className:'dpt-gs-build' },
      h('summary', null,t('gs_controls')), h('p', { className:'dpt-team-muted' }, t('gs_previewHint')),
      h('div', { className:'dpt-team-actions' },select('gs_limit',rework,setRework),select('gs_unknownLimit',unknown,setUnknown),
        h('button', { type:'button', disabled:!!busy || !rules.length, onClick:async () => {
          const response = await send('plan.preview', { plan });
          if (response) setPreview({ ...response.result, request:plan });
        } }, t('gs_preview'))),
      !rules.length ? h('span', { className:'dpt-team-muted' }, t('gs_fallback')) : null,
      preview ? h('div', { className:'dpt-gs-grid' }, h(Plan,{ team, t, plan:preview.plan, entries:preview.entries }),
        h('button', { type:'button', disabled:!!busy, onClick:async () => {
          const pending = await send('plan.commit', { plan:preview.request, token:preview.token });
          if (pending) setPreview(undefined);
        } },t(preview.plan.status === 'active' ? 'gs_apply' : 'gs_publish'))) : null);
  }

  function SystemPanel({ sessionId, team, t }) {
    const { busy, run, error } = useRunner(sessionId);
    const [checking, setChecking] = React.useState('');
    const sys = team.system;
    if (!sys || !sys.plan && !builtins.includes(team.leader) && !sys.dispatches?.length) return null;
    const ready = team.task?.status === 'confirmed' && team.execution?.state === 'ready';
    const name = id => nameOf(team,id);
    const send = (op, fields = {}) => run(op, { op, opId:opId(op), expectRev:sys.planRev,
      taskVersion:team.task?.version, leaderRev:team.leaderRev, ...fields });
    const btn = (key, fn, off = false, main = false) => h('button', { type:'button', key, disabled:!!busy || off,
      className:main ? 'dpt-btn dpt-btn-primary' : 'dpt-btn', onClick:fn }, t('gs_' + key));
    const pending = sys.status === 'pending';
    const asks = team.requests.filter(r => r.proposedTo && r.status === 'open');
    const uncertain = sys.dispatches.filter(d => ['uncertain','failed'].includes(d.stage));
    return h('section', { className:'dpt-gs', 'aria-label':'Group System' },
      h('div', { className:'dpt-gs-head' },
        h('strong', null, 'Group System'), badge(t,sys.status),
        sys.plan ? h('span', { className:'dpt-team-muted' }, 'v', sys.planRev, ' · ', t('gs_remaining'), ' ', sys.usage.total, '/', sys.plan.maxStarts) : null),
      sys.plan ? h(Plan, { team,plan:sys.plan,entries:sys.entries,t }) : h('span',{ className:'dpt-team-muted' }, t('gs_guide')),
      sys.load?.length ? h('details',null,h('summary',null,t('gs_policy')),
        ...sys.load.map(row => {
          const member=team.roster?.find(m=>m.id === row.member);
          return h('div',{className:'dpt-gs-meta',key:row.member},
            h('strong',null,name(row.member)),
            h('span',null,t(member?.quota ? 'teamCap_' + member.quota.level : 'teamCapUnknown')),
            h('span',null,t('gs_remaining'),' ',row.starts),
            h('span',{'data-tone':row.overBudget ? 'warn' : ''},t('gs_planned'),' ',row.maximum),
            h('span',null,t('gs_review'),' ≤ ',row.reviews),
            row.backups.length ? h('span',null,t('gs_fallbackReviewer'),' ',row.backups.join(', ')) : null,
            row.reserved.length ? h('span',null,t('gs_low'),' ',row.reserved.join(', ')) : null,
            row.overBudget ? h('span',{'data-tone':'warn'},t('gs_overBudget')) : null);
        })) : null,
      pending ? h('p',null,t(sys.durable ? 'gs_disclaimer' : 'gs_error')) : null,
      pending ? h(DecisionButtons,{key:decisionId(sessionId,team),sessionId,team,t}) :
        sys.status === 'active' ? h('div', { className:'dpt-team-actions' },btn('revoke', () => send('plan.revoke'))) : null,
      ready && builtins.includes(team.leader) && !pending ?
        h(Builder, { key:sys.planRev + ':' + team.leaderRev + ':' + team.task.version, team, send, busy, t }) : null,
      ...asks.map(r => h('article', { key:r.id, className:'dpt-team-request' },
        h('strong',null,t('gs_ask'),' · ',name(r.from),' → ',r.proposedTo.map(name).join(', ')),h('p',null,r.title), h('p',null,r.body),
        h('div', { className:'dpt-team-actions' }, ...[['allow','accept'],['hold','defer'],['reject','decline']].map(([label,decision]) =>
          btn(label, () => send('request.route', {requestId:r.id,expectRev:r.rev,decision}), decision === 'accept' && !ready))))),
      ...uncertain.map(d => h('article', { key:d.key, className:'dpt-team-waiting' },
        h('strong', null, t('gs_unresolved'),' · ',name(d.target),' · ',d.itemId), h('p', null,t('gs_blockedHint')),
        h('div', { className:'dpt-team-actions' }, ...[['notSent','not_sent'],['handled','handled']].map(([label,result]) => {
          const action = d.attemptId + result;
          return btn(label, () => setChecking(action));
        }), checking.startsWith(d.attemptId) ? btn('confirm', async () => {
          if (await send('dispatch.resolve',{key:d.key,attemptId:d.attemptId,result:checking.slice(d.attemptId.length)})) setChecking('');
        },false,true) : null))),
      ...(sys.decisions ?? []).map(d => h('div', { key:d.id, className:'dpt-team-actions' },
        badge(t,d.reason),name(d.target),' · ',d.itemId,btn('done', () => send('decision.close',{id:d.id,reason:'User reviewed'})))),
      sys.personal.length || sys.waits.length ? h('details',null,
        h('summary',null,t('gs_personal'),' · ', sys.personal.filter(r => r.current && r.active).length),
        ...sys.waits.filter(w => w.waiting).map(w => h('div', {key:w.id},name(w.id),' · ',t('gs_wait'))),
        ...sys.personal.filter(r => r.current && r.active).map(r => h('div',{key:r.id,className:'dpt-team-actions'},
          name(r.target), expression(r.when,t),' → ', r.text || r.itemId,
          r.delivered ? badge(t,'done') : r.due ? badge(t,'ready') : null,
          h('span',{className:'dpt-team-muted'},name(r.by), ' · v',r.rev,r.note ? ' · ' + r.note : ''),btn('disable', () =>
            send('personal.cancel',{id:r.id,expectRev:r.rev,reason:'User cancelled'}))))) : null,
      sys.dispatches.length ? h('details',null,h('summary',null,t('gs_log')),
        ...sys.dispatches.map(d => h('div',{ key:d.attemptId,className:'dpt-gs-meta' },
          h('time',null,new Date(d.at).toLocaleTimeString()),name(d.target),' · ',d.itemId,marker(t,d.op),
          badge(t,d.stage), h('span', {className:'dpt-team-muted'}, [d.proof.delivery,...d.proof.dependencies.map(x => x[1]),...d.sources].filter(Boolean).join(' · '))))) : null,
      error ? h('div',{role:'alert',className:'dpt-dg-error'},error) : null);
  }
  return { SystemPanel, ApprovalTray, DecisionButtons };
}
