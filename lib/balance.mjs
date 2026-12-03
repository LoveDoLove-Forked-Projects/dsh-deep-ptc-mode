// Model balance and quota: which provider a route belongs to, where its usage lives, and how a
// response reads. Pure: no host service and no I/O; lib/balance-host.mjs does the asking.
//
// Two kinds of reading:
//   window   a plan's rate-limit window: how much is left, and when it resets;
//   balance  money left on a pay-as-you-go account.
// A provider that serves both, from different keys or routes, has one probe per reading; the host
// tries them in order and keeps the first that reads. A probe that is not meant for the key in hand
// says so by throwing Refused, and the next one gets its turn.
//
// A module of its own on purpose: after a live update, modules of the previous version may still be
// in memory (scripts/check-live-update.mjs), so new names never join an existing file.

/** The provider answered, and this key or route is not what it serves. */
export class Refused extends Error {}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const num = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : undefined; }
  return undefined;
};

const clampPercent = value => Math.max(0, Math.min(100, value));

/** Epoch seconds or milliseconds, or a date string, as milliseconds. */
const epoch = value => {
  if (typeof value === 'string' && value.trim() !== '') { const parsed = Date.parse(value); if (Number.isFinite(parsed)) return parsed; }
  const number = num(value);
  if (number === undefined || number <= 0) return undefined;
  return number < 1e12 ? number * 1000 : number;
};

const text = value => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, 160);

// International hosts bill in dollars; the Chinese ones in yuan. No response names a currency.
const usdHost = host => /(?:^|\.)(?:minimax\.io|moonshot\.ai|kimi\.ai|z\.ai)$/u.test(host);

const windowOf = (id, remainingPercent, resetsAt) => ({
  id,
  remainingPercent: Math.round(remainingPercent),
  ...resetsAt === undefined ? {} : { resetsAt },
});

const balanceOf = (currency, amount) => ({ kind: 'balance', balances: [{ currency, amount }] });

// ---- MiniMax -----------------------------------------------------------------------------------
// An M Plan key reads the plan's windows; a pay-as-you-go key (sk-api-...) reads the account
// balance. The official CLI routes by that prefix. Both endpoints answer HTTP 200 with the failure
// inside base_resp, so the envelope decides.

const minimaxEnvelope = json => {
  const code = num(json?.base_resp?.status_code);
  if (code === undefined || code === 0) return;
  throw new Refused('MiniMax answered ' + code + ': ' + (text(json.base_resp.status_msg) || 'no plan or balance for this key'));
};

function minimaxWindow(bucket, prefix, id, endField) {
  // Status 3 is "unlimited", which the lowest tiers also report for what the plan does not include.
  if (num(bucket[prefix + 'status']) === 3) return undefined;
  let percent = num(bucket[prefix + 'remaining_percent']);
  if (percent === undefined) {
    // Older responses carry no percentage, and there the count is what is left.
    const total = num(bucket[prefix + 'total_count']);
    const count = num(bucket[prefix + 'usage_count']);
    if (total !== undefined && total > 0 && count !== undefined) percent = (count / total) * 100;
  }
  if (percent === undefined) return undefined;
  // A weekly boost can lift the window above its base; the official CLI shows up to 200 %.
  const boost = id === 'week' ? num(bucket.weekly_boost_permille) : undefined;
  const scaled = boost !== undefined && boost > 0 ? Math.min(200, percent * boost / 1000) : percent;
  return windowOf(id, id === 'week' ? scaled : clampPercent(scaled), epoch(bucket[endField]));
}

function readMinimaxPlan(json) {
  minimaxEnvelope(json);
  const buckets = Array.isArray(json?.model_remains) ? json.model_remains.filter(isRecord) : [];
  // "general" is the bucket the text models share; the others are speech, image and video.
  const bucket = buckets.find(row => row.model_name === 'general')
    ?? buckets.find(row => num(row.current_interval_remaining_percent) !== undefined) ?? buckets[0];
  if (bucket === undefined) throw new Refused('MiniMax reported no plan quota for this key');
  const windows = [minimaxWindow(bucket, 'current_interval_', '5h', 'end_time'), minimaxWindow(bucket, 'current_weekly_', 'week', 'weekly_end_time')].filter(Boolean);
  if (windows.length === 0) throw new Refused('MiniMax reported no plan window for this key');
  return { kind: 'window', windows };
}

function readMinimaxBalance(json, { host }) {
  minimaxEnvelope(json);
  const amount = num(json?.available_amount);
  if (amount === undefined) throw new Refused('MiniMax reported no balance for this key');
  return balanceOf(usdHost(host) ? 'USD' : 'CNY', amount);
}

// ---- DeepSeek ----------------------------------------------------------------------------------

function readDeepSeekBalance(json) {
  const rows = Array.isArray(json?.balance_infos) ? json.balance_infos.filter(isRecord) : [];
  const balances = rows.map(row => ({ currency: String(row.currency ?? '').toUpperCase() || 'CNY', amount: num(row.total_balance) }))
    .filter(row => row.amount !== undefined);
  if (balances.length === 0) throw new Refused('DeepSeek reported no balance for this key');
  return { kind: 'balance', balances };
}

// ---- Kimi --------------------------------------------------------------------------------------
// The open platform reports money; Kimi Code reports the plan's windows.

function readKimiBalance(json, { host }) {
  const code = num(json?.code);
  if (code !== undefined && code !== 0) throw new Refused('Kimi answered ' + code + ': ' + (text(json?.error?.message ?? json?.message) || 'no balance for this key'));
  const amount = num(json?.data?.available_balance);
  if (amount === undefined) throw new Refused('Kimi reported no balance for this key');
  return balanceOf(usdHost(host) ? 'USD' : 'CNY', amount);
}

function kimiWindowId(item, index) {
  const window = isRecord(item.window) ? item.window : {};
  const duration = num(window.duration ?? item.duration);
  const unit = String(window.timeUnit ?? item.timeUnit ?? '').toUpperCase();
  if (duration === undefined) return 'limit-' + (index + 1);
  if (unit.startsWith('MINUTE')) return duration % 60 === 0 ? duration / 60 + 'h' : duration + 'm';
  if (unit.startsWith('HOUR')) return duration + 'h';
  if (unit.startsWith('DAY')) return duration + 'd';
  return duration + 's';
}

function kimiWindow(row, id, now) {
  const limit = num(row.limit);
  let used = num(row.used);
  const remaining = num(row.remaining);
  if (used === undefined && remaining !== undefined && limit !== undefined) used = limit - remaining;
  if (limit === undefined || limit <= 0 || used === undefined) return undefined;
  const at = epoch(row.reset_at ?? row.resetAt ?? row.reset_time ?? row.resetTime);
  const inSeconds = num(row.reset_in ?? row.resetIn ?? row.ttl);
  return windowOf(id, clampPercent(((limit - used) / limit) * 100), at ?? (inSeconds !== undefined && inSeconds > 0 ? now + inSeconds * 1000 : undefined));
}

function readKimiCode(json, { now }) {
  const windows = [];
  if (isRecord(json?.usage)) { const summary = kimiWindow(json.usage, 'week', now); if (summary !== undefined) windows.push(summary); }
  for (const [index, item] of (Array.isArray(json?.limits) ? json.limits : []).entries()) {
    if (!isRecord(item)) continue;
    const row = kimiWindow(isRecord(item.detail) ? item.detail : item, kimiWindowId(item, index), now);
    if (row !== undefined) windows.push(row);
  }
  if (windows.length === 0) throw new Refused('Kimi reported no usage window for this key');
  return { kind: 'window', windows };
}

// ---- GLM (Zhipu and Z.ai) ----------------------------------------------------------------------
// A Coding Plan key reads the plan's windows; a pay-as-you-go key reads the account report the
// consoles use. The report is not in the public API reference: it is tried only after the windows.

function glmWindowId(row) {
  const unit = num(row.unit);
  const number = num(row.number) ?? 1;
  if (unit === 3) return number + 'h';
  if (unit === 4) return number + 'd';
  if (unit === 5) return number === 1 ? 'month' : number + 'mo';
  if (unit === 6) return number === 1 ? 'week' : number + 'w';
  return 'plan';
}

function readGlmPlan(json) {
  if (json?.success === false) throw new Refused('GLM answered: ' + (text(json?.msg) || 'no plan quota for this key'));
  const rows = Array.isArray(json?.data?.limits) ? json.data.limits.filter(isRecord) : [];
  const windows = rows.filter(row => row.type === 'TOKENS_LIMIT' || row.type === 'CREDIT_LIMIT').map(row => {
    // The percentage is what is used.
    let used = num(row.percentage);
    const limit = num(row.usage);
    const current = num(row.currentValue);
    if (used === undefined && limit !== undefined && limit > 0 && current !== undefined) used = (current / limit) * 100;
    return used === undefined ? undefined : windowOf(glmWindowId(row), clampPercent(100 - used), epoch(row.nextResetTime));
  }).filter(Boolean);
  if (windows.length === 0) throw new Refused('GLM reported no plan window for this key');
  return { kind: 'window', windows };
}

function readGlmBalance(json, { host }) {
  const code = num(json?.code);
  if (code !== undefined && code !== 200) throw new Refused('GLM answered ' + code + ': ' + (text(json?.msg) || 'no balance for this key'));
  const amount = num(json?.data?.availableBalance);
  if (amount === undefined) throw new Refused('GLM reported no balance for this key');
  return balanceOf(usdHost(host) ? 'USD' : 'CNY', amount);
}

// ---- The providers -----------------------------------------------------------------------------

const PROBES = {
  'minimax-plan': { url: ({ origin }) => origin + '/v1/token_plan/remains', read: readMinimaxPlan },
  'minimax-balance': { url: ({ origin }) => origin + '/account/query_balance', read: readMinimaxBalance },
  'deepseek-balance': { url: ({ origin }) => origin + '/user/balance', read: readDeepSeekBalance },
  'kimi-balance': { url: ({ origin }) => origin + '/v1/users/me/balance', read: readKimiBalance },
  'kimi-code': { url: ({ baseURL }) => baseURL.replace(/\/+$/u, '') + '/usages', read: readKimiCode },
  'glm-plan': { url: ({ origin }) => origin + '/api/monitor/usage/quota/limit', read: readGlmPlan },
  'glm-balance': { url: ({ origin }) => origin + '/api/biz/account/query-customer-account-report', read: readGlmBalance },
};

const FAMILIES = [
  { id: 'minimax', hosts: /(?:^|\.)(?:minimax\.io|minimax\.cn|minimax\.chat|minimaxi\.com)$/u, ids: /^(?:minimax|minimax-cn)$/u,
    probes: ({ key }) => typeof key === 'string' && key.startsWith('sk-api-') ? ['minimax-balance', 'minimax-plan'] : ['minimax-plan', 'minimax-balance'] },
  // The official DeepSeek plugin names its API-key route deepseek-official and keeps no endpoint in
  // the profile; its account route (deepseek-account) signs in with a login token, which no balance
  // endpoint takes, so that id stays out.
  { id: 'deepseek', hosts: /(?:^|\.)deepseek\.com$/u, ids: /^deepseek(?:-official)?$/u, origin: 'https://api.deepseek.com', probes: () => ['deepseek-balance'] },
  { id: 'kimi', hosts: /(?:^|\.)(?:moonshot\.cn|moonshot\.ai|kimi\.com|kimi\.ai)$/u, ids: /^(?:kimi|kimi-coding|moonshotai|moonshotai-cn)$/u,
    probes: ({ baseURL }) => /\/coding\//u.test(baseURL) ? ['kimi-code'] : ['kimi-balance'] },
  { id: 'glm', hosts: /(?:^|\.)(?:bigmodel\.cn|z\.ai)$/u, ids: /^(?:zai|zai-coding-cn|zhipu|glm|bigmodel)$/u, probes: () => ['glm-plan', 'glm-balance'] },
  // Qwen has no endpoint a model key can read: the account balance is Alibaba Cloud's billing API,
  // which needs an AccessKey of its own, and the Token Plan's quota has no published path.
  { id: 'qwen', hosts: /(?:^|\.)(?:dashscope\.aliyuncs\.com|maas\.aliyuncs\.com)$/u,
    ids: /^(?:qwen|dashscope)(?:-token-plan(?:-cn|-individual)?)?$/u, probes: () => [] },
];

/**
 * The provider family a route belongs to: by the host it talks to, else by its route id.
 * @returns the family id, or undefined for a provider this module does not know.
 */
export function familyOf(provider, baseURL) {
  let host = '';
  try { host = new URL(baseURL).hostname; } catch { /* an unparseable endpoint leaves the id to decide */ }
  const byHost = host === '' ? undefined : FAMILIES.find(family => family.hosts.test(host));
  const family = byHost ?? FAMILIES.find(candidate => candidate.ids.test(String(provider ?? '')));
  return family?.id;
}

/**
 * The probes to try for one route, in order.
 * @param route - provider, baseURL and key.
 * @returns the family and its probes, each with an id and a URL; the list is empty when the family
 *   has nothing to ask, and undefined when the route has no usable endpoint.
 */
export function quotaProbes({ provider, baseURL, key } = {}) {
  const family = FAMILIES.find(candidate => candidate.id === familyOf(provider, baseURL));
  if (family === undefined) return undefined;
  // A route with no endpoint of its own is asked at the family's public origin, when it has one.
  const url = typeof baseURL === 'string' && baseURL !== '' ? baseURL : family.origin;
  let endpoint;
  try { endpoint = new URL(url); } catch { return undefined; }
  const context = { baseURL: url, origin: endpoint.origin, host: endpoint.hostname, key };
  return { family: family.id, probes: family.probes(context).map(id => ({ id, url: PROBES[id].url(context) })) };
}

/**
 * Read one probe's answer.
 * @param id - The probe id from quotaProbes.
 * @param json - The parsed response body.
 * @param context - host and now.
 * @returns kind 'window' with windows (id, remainingPercent, resetsAt) or kind 'balance' with
 *   balances (currency, amount).
 * @throws Refused when the answer holds no reading for this key.
 */
export function readQuota(id, json, context = {}) {
  const probe = PROBES[id];
  if (probe === undefined) throw new Refused('unknown probe ' + id);
  return probe.read(isRecord(json) ? json : {}, { host: String(context.host ?? ''), now: Number.isFinite(context.now) ? context.now : Date.now() });
}
