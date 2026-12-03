// The model balance section of the Deep PTC panel: the model the main agent is using with what is
// left on its key, and every other route behind a toggle. It asks the plugin's own route
// (lib/balance-routes.mjs) and never sees a key.
export function createBalance({ React, h, tf }) {
  const API = '/deep-ptc/balance';
  // The providers are asked every five minutes, and again whenever the list is opened.
  const POLL_MS = 5 * 60_000;
  // A countdown in the line has to move without a new reading.
  const TICK_MS = 30_000;

  function duration(ms) {
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    if (minutes < 1) return '<1m';
    if (minutes < 60) return minutes + 'm';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + 'h' + (minutes % 60) + 'm';
    return Math.floor(hours / 24) + 'd' + (hours % 24) + 'h';
  }

  function money(currency, amount) {
    const value = Number.isFinite(amount) ? amount : 0;
    const digits = Math.abs(value) > 0 && Math.abs(value) < 0.01 ? 4 : 2;
    const sign = value < 0 ? '-' : '';
    const fixed = Math.abs(value).toFixed(digits);
    return currency === 'CNY' ? sign + '¥' + fixed : currency === 'USD' ? sign + '$' + fixed : currency + ' ' + sign + fixed;
  }

  const windowLabel = (id, t) => id === 'week' ? t('balanceWeek') : id === 'month' ? t('balanceMonth') : id;

  function windowText(window, now, t) {
    const left = tf(t, 'balanceLeft', { window: windowLabel(window.id, t), percent: window.remainingPercent });
    return Number.isFinite(window.resetsAt) ? left + ' · ' + tf(t, 'balanceResetsIn', { time: duration(window.resetsAt - now) }) : left;
  }

  /** The windows in display order: the 5-hour one first, then the rest. */
  const ordered = reading => [...reading.windows].sort((left, right) => (right.id === '5h') - (left.id === '5h'));

  // Why a row has no reading, by the status the route returned.
  const WHY = { unsupported: 'balanceUnsupported', nokey: 'balanceNoKey', refused: 'balanceRefused' };

  /** What a row shows in its value column: the main window or the money, else why there is none. */
  function valueText(row, now, t) {
    if (row === undefined) return '—';
    if (row.status !== 'ok') return t(WHY[row.status] ?? 'balanceFailed');
    return row.reading.kind === 'balance' ? row.reading.balances.map(entry => money(entry.currency, entry.amount)).join(' / ') : windowText(ordered(row.reading)[0], now, t);
  }

  function providerRow(row, now, t) {
    const windows = row.status === 'ok' && row.reading.kind === 'window' ? ordered(row.reading).slice(1) : [];
    return h('li', { key: row.id },
      h('div', { className: 'dpt-balance-line', title: row.name },
        h('span', { className: 'dpt-balance-name' }, row.name),
        h('span', { className: 'dpt-balance-value', 'data-tone': row.status === 'ok' ? undefined : 'warn' }, valueText(row, now, t))),
      row.models.length ? h('p', { className: 'dpt-balance-models' }, row.models.map(model => model.name).join('、')) : null,
      windows.length ? h('p', { className: 'dpt-balance-extra' }, windows.map(window => windowText(window, now, t)).join(' · ')) : null,
      row.status !== 'ok' && row.message ? h('p', { className: 'dpt-balance-extra', title: row.message }, row.message) : null);
  }

  function BalanceSection({ sessionId, t }) {
    const [state, setState] = React.useState({ data: undefined, failed: false });
    const [open, setOpen] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [now, setNow] = React.useState(() => Date.now());
    const generation = React.useRef(0);

    const load = React.useCallback(async refresh => {
      const current = ++generation.current;
      setBusy(true);
      try {
        if (typeof fetch !== 'function') throw new Error('no fetch');
        const query = new URLSearchParams();
        if (typeof sessionId === 'string' && sessionId !== '') query.set('session', sessionId);
        if (refresh) query.set('refresh', '1');
        const response = await fetch(API + '?' + query.toString());
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (current === generation.current) setState({ data, failed: false });
      } catch {
        if (current === generation.current) setState(previous => ({ data: previous.data, failed: true }));
      } finally {
        if (current === generation.current) setBusy(false);
      }
    }, [sessionId]);

    React.useEffect(() => {
      generation.current += 1;
      void load(false);
      const poll = setInterval(() => { void load(false); }, POLL_MS);
      return () => { generation.current += 1; clearInterval(poll); };
    }, [load]);

    React.useEffect(() => {
      const tick = setInterval(() => setNow(Date.now()), TICK_MS);
      return () => clearInterval(tick);
    }, []);

    // Opening the list is a request to see the present state, so it asks the providers again.
    const toggle = () => { setOpen(!open); if (!open) void load(true); };
    const data = state.data;
    const rows = Array.isArray(data?.providers) ? data.providers : [];
    const current = data?.current;
    const currentRow = current === undefined ? undefined : rows.find(row => row.id === current.provider);
    const line = data === undefined ? h('p', { className: 'dpt-side-note', role: 'status', 'data-tone': state.failed ? 'error' : undefined }, t(state.failed ? 'balanceFailed' : 'balanceLoading'))
      : current === undefined ? h('p', { className: 'dpt-side-note' }, t('balanceNone'))
        : h('div', { className: 'dpt-balance-line', title: current.model },
          h('span', { className: 'dpt-balance-name' }, current.model),
          h('span', { className: 'dpt-balance-value', 'data-tone': currentRow?.status === 'ok' ? undefined : 'warn' }, valueText(currentRow, now, t)));
    return h('section', { className: 'dpt-side-section dpt-side-balance', 'aria-label': t('balanceTitle') },
      h('div', { className: 'dpt-side-label' }, h('span', null, t('balanceTitle')),
        h('span', { className: 'dpt-side-tail' },
          h('button', { type: 'button', className: 'dpt-link', onClick: () => { void load(true); }, disabled: busy, title: t('balanceRefresh') }, t(busy ? 'balanceRefreshing' : 'balanceRefresh')),
          h('button', { type: 'button', className: 'dpt-link dpt-side-count', 'aria-expanded': open, onClick: toggle }, t(open ? 'balanceHide' : 'balanceShow')))),
      line,
      open && rows.length ? h('ul', { className: 'dpt-files' }, ...rows.map(row => providerRow(row, now, t))) : null,
      state.failed && data !== undefined ? h('p', { className: 'dpt-side-note', role: 'status', 'data-tone': 'error' }, t('balanceFailed')) : null);
  }

  return { BalanceSection };
}
