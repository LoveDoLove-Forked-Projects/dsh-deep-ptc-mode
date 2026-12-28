// Deep Group "Team progress" view: who is doing what, who is blocked by what, who waits for the
// user, and which deliveries can be accepted. Data comes from the group snapshot (`state.team`, the
// user's own view, pushed over the existing stream); every change goes through one server route,
// where the browser always acts as the user. A button is disabled while its request is in flight,
// so one click is one request.

import { createCardDrafts } from './card-drafts.js';
import { groupCliNames } from './group-members.js';
import { createSystemPanel } from './group-system.js';

export function createTeamView({ React, h, tf, useGroupState, MEMBER_NAME, drafts = createCardDrafts({ React }), acceptTeam }) {
  const API_TEAM = '/deep-ptc/group/team';
  const FILTERS = ['all', 'mine', 'blocked', 'review'];
  const PHASE_TONE = { blocked: 'warn', changes_requested: 'warn', delivered: 'accent', accepted: 'ok', accepted_merged: 'ok', closed: 'muted', unclaimed: 'muted' };

  async function postTeam(sessionId, body) {
    const response = await fetch(API_TEAM, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, sessionId }) });
    const data = await response.json().catch(() => ({ ok: false, error: { message: `HTTP ${response.status}` } }));
    if (data.view) acceptTeam?.(sessionId,data.view);
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error?.message ?? String(data.error ?? `HTTP ${response.status}`));
      error.code = data.error?.code;
      throw error;
    }
    return data;
  }

  const opId = prefix => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  function ago(at, t) {
    if (!at) return t('teamNever');
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return t('teamJustNow');
    if (s < 3600) return tf(t, 'teamMinutesAgo', { n: Math.round(s / 60) });
    if (s < 86400) return tf(t, 'teamHoursAgo', { n: Math.round(s / 3600) });
    return new Date(at).toLocaleString();
  }

  const nameOf = (team, id) => team?.members?.find(m => m.id === id)?.label || MEMBER_NAME[id] || id;
  const { SystemPanel, ApprovalTray, DecisionButtons } = createSystemPanel({ React, h, tf, useRunner, opId, nameOf, drafts });

  function involvesUser(team, item) {
    // The user opens most items, so authorship alone does not make an item the user's business.
    if (item.owner === 'user' || item.reviewers?.includes('user')) return true;
    if ((item.blockers ?? []).some(b => !b.resolvedAt && b.on === 'user')) return true;
    return (team.requests ?? []).some(r => r.itemId === item.id && r.status === 'open' && (r.to?.includes('user') || r.needsUser));
  }

  function filterItems(team, filter) {
    const items = (team.items ?? []).filter(i => filter === 'all' || !i.closedAt);
    if (filter === 'mine') return items.filter(i => involvesUser(team, i));
    if (filter === 'blocked') return items.filter(i => i.blockedOn?.length || i.phase === 'blocked');
    if (filter === 'review') return items.filter(i => i.phase === 'delivered');
    return items;
  }

  // One action at a time per control: `run(key, fn)` ignores clicks while `busy === key`.
  function useRunner(sessionId) {
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const lock = React.useRef(false);
    const run = async (key, body) => {
      if (lock.current) return undefined;
      lock.current = true;
      setBusy(key);
      setError('');
      try { return await postTeam(sessionId, body); } catch (e) { setError(e.message); return undefined; } finally { lock.current = false; setBusy(''); }
    };
    return { busy, error, run, setError };
  }

  function Stat({ label, value, tone }) {
    return h('div', { className: 'dpt-team-stat', 'data-tone': tone || undefined },
      h('span', { className: 'dpt-team-stat-value' }, String(value)),
      h('span', { className: 'dpt-team-stat-label' }, label));
  }

  function Capacity({ team, row, t, run, busy, now }) {
    const [amount, setAmount] = React.useState('');
    const [unit, setUnit] = React.useState(row.id === 'dsh' ? 'CNY' : 'percent');
    const q = row.quota?.until > now ? row.quota : null;
    const stop = row.quota?.restricted;
    const profile = team.ratings?.[row.id];
    const name = nameOf(team, row.id);
    const change = value => run('quota.set', { op: 'quota.set', member: row.id, value, unit });
    return h('div', { className: 'dpt-capacity' },
      h('div', null, h('b', null, name), ' · ', t(row.awake ? 'teamAwake' : 'teamAsleep'),
        h('div', { className: 'dpt-team-muted' }, profile?.score ? '★ ' + profile.score : t('teamUnrated'), ' · ', t('teamCost_' + (profile?.cost || 'unknown')))),
      h('div', null, stop ? h('span', { 'data-tone':'warn' }, t('gs_freeze'),
        row.quota.retryAt > now ? ' ' + t('gs_at') + ' ' + new Date(row.quota.retryAt).toLocaleString() : null) :
        q ? (q.unit === 'CNY' ? '¥' + q.value.toFixed(2) : q.value + '%') + ' · ' + t('teamCap_' + q.level) : t('teamCapUnknown'),
        ...(q?.windows ?? []).filter(w => w.window).map(w => h('div', {key:w.window, className:'dpt-team-muted'},
          w.window,' · ', w.value, '%', w.resetAt ? ' · ' + t('gs_at') + ' ' + new Date(w.resetAt).toLocaleString() : '')),
        q ? h('div', { className: 'dpt-team-muted' }, t('teamCapSource') + ' ' + (q.source === 'user' ? t('teamCapManual') : q.source) + ' · ' + new Date(q.at).toLocaleTimeString()) : null),
      h('form', { onSubmit: async event => {
        event.preventDefault();
        if (amount && await change(Number(amount))) setAmount('');
      } }, h('input', { type: 'number', min: 0, max: unit === 'percent' ? 100 : undefined, step: 'any', value: amount, placeholder: t('teamQuotaInput'),
        'aria-label': name + ' ' + t('teamQuotaInput'), onChange: e => setAmount(e.target.value) }),
      row.id === 'dsh' ? h('select', { value: unit, 'aria-label': 'DSH · ¥ / %', onChange: e => setUnit(e.target.value) },
        h('option', { value: 'CNY' }, '¥'), h('option', { value: 'percent' }, '%')) : '%',
      h('button', { disabled: !!busy || !amount }, t('teamQuotaUpdate')),
      q ? h('button', { type: 'button', disabled: !!busy, onClick: () => change(null) }, t('teamQuotaClear')) : null));
  }

  function Leadership({ team, member, sessionId, t }) {
    const { busy, error, run, setError } = useRunner(sessionId);
    const briefKey = drafts.key(sessionId, 'team-brief', team?.leaderRev, team?.task?.version);
    const [title, setTitle] = drafts.useField(briefKey, 'title', '');
    const [body, setBody] = drafts.useField(briefKey, 'body', '');
    const [audience, setAudience] = drafts.useField(briefKey, 'audience', '');
    const [briefItem, setBriefItem] = drafts.useField(briefKey, 'item', '');
    const [sign, setSign] = drafts.useField(briefKey, 'sign', false);
    const [now, setNow] = React.useState(Date.now);
    const cards = (team?.briefs ?? []).filter(b => b.expiresAt > now && (!member || !b.recipients || b.recipients.includes(member)));
    const expiry = Math.min(...cards.map(b => b.expiresAt), ...(team?.roster ?? []).map(m => m.quota?.until).filter(at => at > now));
    React.useEffect(() => {
      if (!Number.isFinite(expiry)) return;
      const timer = setTimeout(() => setNow(Date.now()), Math.max(1, expiry - Date.now()));
      return () => clearTimeout(timer);
    }, [expiry]);
    if (!team) return null;
    const leader = team.leader || '';
    const send = (op, fields) => run(op, { op, opId: opId(op), leaderRev: team.leaderRev ?? 0, ...fields });
    const choose = id => send('leader.set', { leader: id });
    const ready = team.task?.status === 'confirmed' && team.execution?.state === 'ready';
    const choices = [...new Set(['', 'user', leader, ...(team.roster?.filter(m => m.eligible).map(m => m.id) ?? ['dsh'])])];
    return h('section', { className: 'dpt-lead', 'aria-label': t('teamLead') },
      h('div', { className: 'dpt-lead-row' },
        member ? (leader === member ? h('strong', null, t('teamLead') + ' · ' + nameOf(team, member)) :
          h('button', { type: 'button', disabled: !!busy, title: t('teamLeadHint'), onClick: () => choose(member) }, t('teamLeadThis'))) :
          h('label', null, t('teamLead'), ' ', h('select', { value: leader, disabled: !!busy, onChange: e => choose(e.target.value) },
            ...choices.map(id => h('option', { key: id, value: id }, !id ? t('teamPeer') : id === 'user' ? t('teamSelf') : nameOf(team,id))))),
        h('span', { className: 'dpt-team-muted' }, member ? (ready ? '✓ v' + team.task.version : t('teamPlanning')) : t('teamLeadHint'))),
      !member || leader === member ? h('p', { className: 'dpt-team-muted' }, t('teamTaskGuide')) : null,
      ...(team.help ?? []).filter(h => h.status === 'pending' && !member).map(request =>
        h('article', { key: request.id, className: 'dpt-team-waiting' },
          h('strong', null, t('teamHelp'), ' · ', nameOf(team,request.from), ' → ', nameOf(team,request.to)),
          h('p', null, request.title), h('p', null, request.body),
          h(DecisionButtons,{team,sessionId,help:request,t}))),
      !member && team.roster ? h('details', { className: 'dpt-capacities' },
        h('summary', null, t('teamCapacity'), ' · ', team.roster.filter(m => m.awake).map(m => nameOf(team,m.id)).join(', ')),
        h('p', { className: 'dpt-team-muted' }, t('teamCapHint')),
        ...team.roster.map(row => h(Capacity, { key: row.id, team, row, t, run, busy, now })),
        h('button', { type: 'button', disabled: !!busy, onClick: async () => {
          const result = await run('quota.refresh', { op: 'quota.refresh', member: 'dsh' });
          if (result && !result.result?.available) setError(t('teamQuotaUnavailable'));
        } }, t('teamRefreshDS'))) : null,
      error ? h('p', { role: 'alert' }, error) : null,
      cards.length || (!member && leader === 'user' && ready) ? h('div', { className: 'dpt-lead-briefs' },
        h('strong', null, t('teamBriefs')),
        ...cards.map(b => h('article', { key: b.id },
          h('b', null, b.title), h('small', null, ' · ' + nameOf(team, b.source.id) + ' · ' + t('teamBriefExpiry') + ' ' + new Date(b.expiresAt).toLocaleString()),
          h('p', null, b.body),
          b.recipients ? h('div',{className:'dpt-team-muted'},[b.id,'v' + b.rev,b.item,
            b.purpose && t('gs_' + b.purpose), t('gs_' + b.delivery),
            b.recipients.map(id => nameOf(team,id) + (b.receipts?.[id] ? ' ✓' : '')).join(', '),
            b.receipt === 'each' ? t('gs_signed') + ' ' + Object.keys(b.receipts ?? {}).length + '/' + b.recipients.length : ''].filter(Boolean).join(' · ')) : null,
          h('button', { disabled: !!busy, onClick: () => send('brief.withdraw', { id: b.id, expectRev: b.rev }) }, t('teamWithdraw')))),
        !member && leader === 'user' && ready ? h('form', { onSubmit: async event => {
          event.preventDefault();
          if (await send('brief.publish', { title, body, taskVersion: team.task.version,
            ...(audience ? { recipients:[audience] } : {}), ...(briefItem ? {item:briefItem, delivery:'withWork'} : {}),
            receipt:sign ? 'each' : 'none' })) drafts.clear(briefKey);
        } }, h('input', { value: title, required: true, maxLength: 100, placeholder: t('teamBriefTitle'), onChange: e => setTitle(e.target.value) }),
        h('textarea', { value: body, required: true, maxLength: 2400, placeholder: t('teamBriefBody'), onChange: e => setBody(e.target.value) }),
        h('label',null,t('gs_member'),' ', h('select',{value:audience,onChange:e=>setAudience(e.target.value)},
          h('option',{value:''},t('gs_everyone')),...(team.roster ?? []).filter(r => !r.id.startsWith('x-')).map(r =>
            h('option',{key:r.id,value:r.id},nameOf(team,r.id))))),
        h('label',null,t('gs_only'),' ',h('select',{value:briefItem,onChange:e=>setBriefItem(e.target.value)},
          h('option',{value:''},t('gs_board')),...(team.items ?? []).filter(i => !i.closedAt && i.taskVersion === team.task.version)
            .map(i => h('option',{key:i.id,value:i.id},i.id + ' ' + i.title)))),
        h('label',null,h('input',{type:'checkbox',checked:sign,onChange:e=>setSign(e.target.checked)}), t('gs_needsAck')),
        h('button', { disabled: !!busy }, t('teamBriefPost'))) : null) : null);
  }

  function Delivery({ delivery, t }) {
    if (!delivery) return null;
    const git = delivery.git;
    const facts = [];
    facts.push(`v${delivery.version ?? 1}`);
    facts.push(t(`teamDelivery_${delivery.status}`) || delivery.status);
    if (git?.commit) facts.push(`@${git.commit.slice(0, 10)}`);
    if (git?.branch) facts.push(git.branch);
    if (Array.isArray(git?.files)) facts.push(tf(t, 'teamFiles', { n: git.files.length }));
    const tests = Array.isArray(delivery.tests) ? delivery.tests : [];
    return h('div', { className: 'dpt-team-delivery' },
      h('span', null, facts.join(' · ')),
      delivery.summary ? h('span', null, delivery.summary) : null,
      git?.dirtyCount > 0 ? h('span', { 'data-tone': 'warn' }, tf(t, 'teamDirty', { n: git.dirtyCount })) : null,
      git?.objects === 'missing' ? h('span', { 'data-tone': 'warn' }, t('teamObjectsMissing')) : null,
      git && git.baseOk === false ? h('span', { 'data-tone': 'warn' }, t('teamBaseMismatch')) : null,
      tests.length ? h('span', { className: 'dpt-team-muted' }, tf(t, 'teamTests', { text: tests.map(x => `${x.name} ${t(`teamTest_${x.result}`) || x.result}`).join('；') })) : null);
  }

  function GitSetup({ team, sessionId, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const [repo, setRepo] = React.useState('');
    const [path, setPath] = React.useState('');
    const [member, setMember] = React.useState('codex');
    const [receipt, setReceipt] = React.useState('');
    const repos = team.repos ?? [];
    const members = team.members ?? [];
    const ids = [...new Set([...Object.keys(groupCliNames()), ...members.filter(m => m.paired && !m.revoked).map(m => m.id)])];
    const lease = members.find(m => m.id === member)?.lease;
    const send = async op => {
      setReceipt('');
      const adding = op === 'repo.add';
      const result = await run(op, { op, opId: opId('git'), ...(adding ? { path: repo.trim() } :
        { member, ...(op === 'lease.set' ? { path: path.trim() } : {}) }) });
      if (!result) return;
      if (adding) setRepo(''); else setPath('');
      setReceipt(t(adding ? 'teamRepoAdded' : op === 'lease.set' ? 'teamBound' : 'teamUnbound'));
    };
    const field = (label, value, update) => h('input', {
      className: 'dpt-team-input dpt-team-grow', 'aria-label': t(label), placeholder: t(label),
      value, disabled: !!busy, onChange: e => update(e.target.value),
    });
    const button = (op, label, off) => h('button', { type: 'button', className: 'dpt-btn',
      'data-dpt-git': op, disabled: !!busy || off, onClick: () => { void send(op); } },
      t(busy === op ? 'teamWorking' : label));
    return h('details', { className: 'dpt-team-git' },
      h('summary', null, t('teamGitSetup')),
      h('p', { className: 'dpt-team-muted' }, t('teamGitHelp')),
      repos.length > 0 ? h('ul', null, repos.map(r => h('li', { key: r.id }, r.label, ' · ', r.path ?? r.id))) : null,
      h('div', { className: 'dpt-team-actions' }, field('teamRepoPath', repo, setRepo),
        button('repo.add', 'teamRepoAdd', !repo.trim())),
      repos.length > 0 ? h(React.Fragment, null,
        h('p', { className: 'dpt-team-muted' }, t('teamLeaseHelp')),
        h('div', { className: 'dpt-team-actions' },
          h('select', { className: 'dpt-team-input', 'aria-label': t('teamGitMember'),
            disabled: !!busy, value: member, onChange: e => { setMember(e.target.value); setPath(''); setReceipt(''); } },
          ids.map(id => h('option', { key: id, value: id }, nameOf(team, id)))),
          field('teamTreePath', path, setPath), button('lease.set', 'teamBind', !path.trim() || !ids.includes(member))),
        lease ? h('div', { className: 'dpt-team-actions' },
          h('code', null, lease.path ?? lease.label, ' · ', lease.branch || lease.head?.slice(0, 10)),
          button('lease.clear', 'teamUnbind', false)) : null) : null,
      error ? h('div', { role: 'alert', className: 'dpt-dg-error' }, error) : null,
      receipt ? h('div', { role: 'status' }, receipt) : null);
  }

  function GitChecks({ item, delivery, sessionId, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const [target, setTarget] = React.useState('');
    const probe = (op, label) => h('button', { type: 'button', className: 'dpt-btn', 'data-dpt-git': op,
      disabled: !!busy || !target.trim(), onClick: () => { void run(op, { op, itemId: item.id,
        expectRev: item.rev, deliveryId: delivery.id, target: target.trim(), opId: opId('verify') }); } },
    t(busy === op ? 'teamWorking' : label));
    const trial = item.trial?.deliveryId === delivery.id ? item.trial : undefined;
    const merge = item.merge?.deliveryId === delivery.id ? item.merge : undefined;
    const ref = row => [row.target, row.targetCommit?.slice(0, 10)].filter(Boolean).join(' @');
    return h('div', { className: 'dpt-team-git' },
      h('strong', null, t('teamGitChecks')),
      h('code', null, delivery.git.commit),
      h('p', { className: 'dpt-team-muted' }, t('teamGitReadOnly')),
      h('div', { className: 'dpt-team-actions' },
        h('input', { className: 'dpt-team-input dpt-team-grow', 'aria-label': t('teamTarget'),
          placeholder: t('teamTarget'), disabled: !!busy, value: target, onChange: e => setTarget(e.target.value) }),
        probe('trial.record', 'teamTrial'), probe('merge.record', 'teamCheckMerge')),
      error ? h('div', { role: 'alert', className: 'dpt-dg-error' }, error) : null,
      trial ? h('div', { role: 'status' }, ref(trial), ' · ', t('teamTrial_' + trial.outcome),
        trial.detail ? h('div', null, trial.detail) : null,
        ['conflicts','overlap','binary','renames','deletes'].map(key => trial[key]?.length
          ? h('div', { key }, t('teamPaths_' + key), ' · ', trial[key].join(', ')) : null)) : null,
      merge ? h('div', { role: 'status' }, ref(merge), ' · ', t('teamMerge_' + merge.state),
        merge.detail ? h('div', null, merge.detail) : null) : null,
      delivery.git.files?.length ? h('details', null, h('summary', null, t('teamChangedFiles')),
        h('ul', null, delivery.git.files.map((f, i) => h('li', { key: i }, f.status, ' ',
          f.from ? f.from + ' → ' : '', f.path)))) : null);
  }

  function ItemRow({ team, item, sessionId, open, onToggle, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const latest = item.latest;
    const delivery = item.deliveries?.at(-1);
    const reviewKey = drafts.key(sessionId, 'team-review', item.id, delivery?.id);
    const [note, setNote] = drafts.useField(reviewKey, 'note', '');
    const outdated = team.task?.status === 'confirmed' && (item.staleInputs || !!item.taskVersion && team.task.version !== item.taskVersion);
    const canReview = delivery?.status === 'submitted' && !outdated;
    const events = (team.events ?? []).filter(e => e.itemId === item.id).slice(-20);
    const requests = (team.requests ?? []).filter(r => r.itemId === item.id);
    const review = async verdict => {
      if (await run(`review-${verdict}`, { op: 'review', itemId: item.id, expectRev: item.rev, deliveryId: delivery.id, commit: delivery.git?.commit, verdict, text: note, opId: opId('rv') })) drafts.clear(reviewKey);
    };
    const phaseLabel = outdated ? t('gs_stale') : t(`teamPhase_${item.phase}`) || item.phase;
    return h('li', { className: 'dpt-team-item', 'data-phase': item.phase, 'data-open': open ? '' : undefined },
      h('button', { type: 'button', className: 'dpt-team-item-head', 'aria-expanded': open, onClick: onToggle },
        h('span', { className: 'dpt-team-id' }, item.id),
        h('span', { className: 'dpt-team-title', title: item.title }, item.title),
        h('span', { className: 'dpt-team-phase', 'data-tone': PHASE_TONE[item.phase] || undefined }, phaseLabel)),
      h('div', { className: 'dpt-team-item-meta' },
        h('span', null, tf(t, 'teamOwner', { name: nameOf(team, item.owner) })),
        item.reviewers?.length ? h('span', null, tf(t, 'teamReviewers', { names: item.reviewers.map(r => nameOf(team, r)).join('、') })) : null,
        h('span', { className: 'dpt-team-muted' }, tf(t, 'teamUpdated', { when: ago(item.updatedAt, t) }))),
      ...(item.children ?? []).map(c => h('div', { key: c.id, className: 'dpt-team-muted' },
        nameOf(team, c.parent), ' › ', c.id, ' · ', c.title, ' · ', c.finishedAt ? '✓ ' + c.summary : '…')),
      outdated ? h('button', { disabled: !!busy, onClick: () => run('rebind', { op: 'item.update', itemId: item.id,
        expectRev: item.rev, taskVersion: team.task.version, rebind:true, opId: opId('rebind') }) }, t('teamRebind')) : null,
      latest ? h('div', { className: 'dpt-team-latest' },
        latest.done ? h('div', null, h('b', null, t('teamDone')), ' ', latest.done) : null,
        latest.next ? h('div', null, h('b', null, t('teamNext')), ' ', latest.next) : null,
        latest.needs?.length ? h('div', null, h('b', null, t('teamNeeds')), ' ', latest.needs.map(n => `${nameOf(team, n.who)}：${n.what}`).join('；')) : null,
        !latest.done && !latest.next && latest.text ? h('div', null, latest.text) : null)
        : h('div', { className: 'dpt-team-muted' }, t('teamNoProgress')),
      item.dependsOn?.length ? h('div', { className: 'dpt-team-muted' }, tf(t, 'teamDependsOn', { ids: item.dependsOn.join(', ') })) : null,
      item.blockedOn?.length ? h('div', { 'data-tone': 'warn' }, tf(t, 'teamBlockedOn', { what: (item.blockers ?? []).filter(b => !b.resolvedAt).map(b => `${nameOf(team, b.on)}：${b.what}`).join('；') })) : null,
      h(Delivery, { delivery, t }),
      item.merge?.state && item.merge.deliveryId === delivery?.id ? h('div', { className: 'dpt-team-muted' }, t(`teamMerge_${item.merge.state}`) || item.merge.state) : null,
      open ? h('div', { className: 'dpt-team-detail' },
        delivery?.git ? h(GitChecks, { key: sessionId + ':' + delivery.id, item, delivery, sessionId, t }) : null,
        canReview ? h('div', { className: 'dpt-team-actions' },
          h('input', { className: 'dpt-team-input', value: note, placeholder: t('teamReviewNote'), onChange: e => setNote(e.target.value) }),
          h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: Boolean(busy), onClick: () => { void review('pass'); } }, busy === 'review-pass' ? t('teamWorking') : t('teamAccept')),
          h('button', { type: 'button', className: 'dpt-btn', disabled: Boolean(busy) || !note.trim(), onClick: () => { void review('changes'); } }, t('teamRequestChanges'))) : null,
        requests.length ? h('ul', { className: 'dpt-team-requests' }, requests.map(r => h(RequestRow, { key: r.id, team, request: r, sessionId, t }))) : null,
        h('ol', { className: 'dpt-team-timeline' }, events.length ? events.map(e => h('li', { key: e.seq },
          h('span', { className: 'dpt-team-muted' }, `#${e.seq} ${ago(e.at, t)}`), ' ',
          h('b', null, nameOf(team, e.actor)), ' ', e.text || e.op)) : h('li', { className: 'dpt-team-muted' }, t('teamNoEvents'))),
        error ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error) : null) : null);
  }

  function RequestRow({ team, request, sessionId, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const replyKey = drafts.key(sessionId, 'team-request', request.id, request.version);
    const [text, setText] = drafts.useField(replyKey, 'text', '');
    const mine = request.recipients?.user && request.status === 'open' && !['done'].includes(request.recipients.user.state);
    const answer = async state => {
      if (await run(state, { op: 'respond', requestId: request.id, state, text, version: request.version, opId: opId('rs') })) drafts.clear(replyKey);
    };
    const receipts = Object.entries(request.recipients ?? {}).map(([who, r]) => `${nameOf(team, who)}：${t(`teamReceipt_${r.state}`) || r.state}`).join(' · ');
    return h('li', { className: 'dpt-team-request', 'data-mine': mine ? '' : undefined },
      h('div', null, h('b', null, `${request.id} `), `${t(`teamKind_${request.kind}`) || request.kind} · ${nameOf(team, request.from)} → `, request.to?.map(x => nameOf(team, x)).join('、'), request.version ? ` · v${request.version}` : ''),
      h('div', null, request.title),
      request.body ? h('div', { className: 'dpt-team-muted' }, request.body) : null,
      h('div', { className: 'dpt-team-muted' }, receipts),
      (request.replies ?? []).slice(-3).map((reply, i) => h('div', { key: i, className: 'dpt-team-reply' }, `${nameOf(team, reply.by)}：${reply.text || t(`teamReceipt_${reply.state}`)}`)),
      mine ? h('div', { className: 'dpt-team-actions' },
        h('input', { className: 'dpt-team-input', value: text, placeholder: t('teamReplyPlaceholder'), onChange: e => setText(e.target.value) }),
        h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: Boolean(busy), onClick: () => { void answer('done'); } }, t('teamRespondDone')),
        h('button', { type: 'button', className: 'dpt-btn', disabled: Boolean(busy), onClick: () => { void answer('acknowledged'); } }, t('teamRespondAck')),
        h('button', { type: 'button', className: 'dpt-btn', disabled: Boolean(busy) || !text.trim(), onClick: () => { void answer('changes_requested'); } }, t('teamRespondChanges'))) : null,
      error ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error) : null);
  }

  function Members({ team, sessionId, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const [form, setForm] = React.useState({ id: 'x-', label: '' });
    const [paired, setPaired] = React.useState(null);
    const pair = async () => {
      const res = await run('pair', { op: 'pair', id: form.id.trim(), label: form.label.trim() || form.id.trim() });
      if (res?.result) { setPaired(res.result); setForm({ id: 'x-', label: '' }); }
    };
    const shown = (team.members ?? []).filter(m => m.id !== 'user');
    return h('section', { className: 'dpt-team-members' },
      h('h3', null, t('teamMembers')),
      h('ul', null, shown.map(m => h('li', { key: m.id, 'data-online': m.online ? '' : undefined, 'data-revoked': m.revoked ? '' : undefined },
        h('span', { className: 'dpt-team-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'dpt-team-member-name' }, m.label || nameOf(team, m.id)),
        h('span', { className: 'dpt-team-muted' }, m.revoked ? t('teamRevoked') : m.online ? t('teamOnline') : tf(t, 'teamOffline', { when: ago(m.lastSeenAt || m.lastOpAt, t) })),
        m.lease ? h('span', { className: 'dpt-team-muted', title: m.lease.path || '' }, `${m.lease.label} · ${m.lease.branch || 'detached'}`) : null,
        m.paired && !m.revoked ? h('button', { type: 'button', className: 'dpt-btn', disabled: Boolean(busy), onClick: () => { void run(`revoke-${m.id}`, { op: 'member.revoke', id: m.id, opId: opId('mr') }); } }, t('teamRevoke')) : null))),
      h('div', { className: 'dpt-team-actions' },
        h('input', { className: 'dpt-team-input', value: form.id, 'aria-label': t('teamPairId'), placeholder: 'x-name', onChange: e => setForm({ ...form, id: e.target.value }) }),
        h('input', { className: 'dpt-team-input', value: form.label, 'aria-label': t('teamPairLabel'), placeholder: t('teamPairLabel'), onChange: e => setForm({ ...form, label: e.target.value }) }),
        h('button', { type: 'button', className: 'dpt-btn', disabled: Boolean(busy) || !/^x-[a-z0-9][a-z0-9-]{1,30}$/u.test(form.id.trim()), onClick: () => { void pair(); } }, busy === 'pair' ? t('teamWorking') : t('teamPair'))),
      paired ? h('div', { className: 'dpt-team-paired', role: 'status' },
        tf(t, 'teamPairedHint', { id: paired.memberId }),
        h('code', null, paired.pairingFile)) : null,
      error ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error) : null);
  }

  function NewItem({ team, sessionId, t }) {
    const { busy, error, run } = useRunner(sessionId);
    const owners = team.roster ? ['user', ...team.roster.filter(m => m.eligible).map(m => m.id)]
      : (team.members ?? []).filter(m => !m.revoked).map(m => m.id);
    const [title, setTitle] = React.useState('');
    const [owner, setOwner] = React.useState('dsh');
    const [reviewer, setReviewer] = React.useState('');
    const create = async () => {
      const res = await run('create', { op: 'item.create', title: title.trim(), owner, reviewers: reviewer ? [reviewer] : [], opId: opId('ic') });
      if (res) setTitle('');
    };
    return h('div', { className: 'dpt-team-actions dpt-team-new' },
      h('input', { className: 'dpt-team-input dpt-team-grow', value: title, placeholder: t('teamNewItem'), onChange: e => setTitle(e.target.value) }),
      h('select', { className: 'dpt-team-input', value: owner, 'aria-label': t('teamOwnerPick'), onChange: e => setOwner(e.target.value) }, owners.map(id => h('option', { key: id, value: id }, nameOf(team, id)))),
      h('select', { className: 'dpt-team-input', value: reviewer, 'aria-label': t('teamReviewerPick'), onChange: e => setReviewer(e.target.value) },
        h('option', { value: '' }, t('teamNoReviewer')), owners.filter(id => id !== owner).map(id => h('option', { key: id, value: id }, nameOf(team, id)))),
      h('button', { type: 'button', className: 'dpt-btn dpt-btn-primary', disabled: Boolean(busy) || !title.trim(), onClick: () => { void create(); } }, busy ? t('teamWorking') : t('teamCreate')),
      error ? h('div', { className: 'dpt-dg-error', role: 'alert' }, error) : null);
  }

  function TeamProgressView({ sessionId, useProjection, t }) {
    const { state } = useGroupState(sessionId, useProjection);
    let fallback;
    try { fallback = typeof useProjection === 'function' ? useProjection('deepPtcTeam') : undefined; } catch { fallback = undefined; }
    const candidate = state?.team ?? (fallback && typeof fallback === 'object' ? fallback : null);
    const team = candidate?.sessionId && candidate.sessionId !== sessionId ? null : candidate;
    const [filter, setFilter] = React.useState('all');
    const [open, setOpen] = React.useState(() => new Set());
    if (!team) return h('div', { className: 'dpt-team dpt-team-empty' }, t('teamLoading'));
    const items = filterItems(team, filter);
    const counts = team.counts ?? {};
    const exec = team.execution?.state;
    const version = Number.isSafeInteger(team.task?.version) && team.task.version > 0 ? `v${team.task.version}` : t('teamNoVersion');
    const userRequests = (team.requests ?? []).filter(r => r.status === 'open' && r.recipients?.user && !['done', 'acknowledged'].includes(r.recipients.user.state));
    const toggle = id => setOpen(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    return h('div', { className: 'dpt-team', 'data-dpt-team': '' },
      h(Leadership, { key: sessionId, team, sessionId, t }),
      h(SystemPanel, { key: 'system-' + sessionId, team, sessionId, t }),
      h('div', { className: 'dpt-team-stats' },
        h(Stat, { label: t('teamStatItems'), value: counts.items ?? 0 }),
        h(Stat, { label: t('teamStatVersion'), value: version }),
        h(Stat, { label: t('teamStatExec'), value: exec === 'paused' ? t('teamPaused') : exec === 'waiting' ? t('teamWaiting') : t('teamRunning'), tone: exec === 'paused' ? 'warn' : '' }),
        h(Stat, { label: t('teamStatBlockers'), value: counts.blockers ?? 0, tone: counts.blockers ? 'warn' : '' }),
        h(Stat, { label: t('teamStatUser'), value: counts.pendingUser ?? 0, tone: counts.pendingUser ? 'accent' : '' }),
        h(Stat, { label: t('teamStatReview'), value: counts.awaitingReview ?? 0, tone: counts.awaitingReview ? 'accent' : '' })),
      exec === 'paused' ? h('div', { className: 'dpt-team-note', role: 'status' }, t('teamPausedNote')) : null,
      userRequests.length ? h('section', { className: 'dpt-team-waiting' },
        h('h3', null, tf(t, 'teamWaitingYou', { count: userRequests.length })),
        h('ul', { className: 'dpt-team-requests' }, userRequests.map(r => h(RequestRow, { key: r.id, team, request: r, sessionId, t })))) : null,
      h('div', { className: 'dpt-team-filters', role: 'tablist' }, FILTERS.map(f => h('button', {
        key: f, type: 'button', role: 'tab', className: 'dpt-team-filter', 'aria-selected': filter === f, onClick: () => setFilter(f),
      }, t(`teamFilter_${f}`)))),
      h(NewItem, { key: 'new-' + sessionId, team, sessionId, t }),
      h(GitSetup, { key: 'git-' + sessionId, team, sessionId, t }),
      items.length
        ? h('ul', { className: 'dpt-team-items' }, items.map(item => h(ItemRow, { key: sessionId + ':' + item.id, team, item, sessionId, open: open.has(item.id), onToggle: () => toggle(item.id), t })))
        : h('div', { className: 'dpt-team-empty' }, t(filter === 'all' ? 'teamEmpty' : 'teamEmptyFilter')),
      h(Members, { key: 'members-' + sessionId, team, sessionId, t }),
      h('div', { className: 'dpt-team-muted dpt-team-foot' }, tf(t, 'teamFoot', { seq: team.seq ?? 0 })));
  }

  return { TeamProgressView, Leadership, ApprovalTray };
}
