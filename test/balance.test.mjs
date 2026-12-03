import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { Refused, familyOf, quotaProbes, readQuota } from '../lib/balance.mjs';
import { createBalanceService } from '../lib/balance-host.mjs';
import { BALANCE_ROUTE_PREFIX, installBalanceRoutes } from '../lib/balance-routes.mjs';

// The credential brands are type-level marks; the test host stands in for the Harness package.
const BRANDS = { ref: name => name, key: (scope, id) => scope + '/' + id, segment: id => /^[a-z][a-z0-9-]*$/u.test(id) };

// A real MiniMax Token Plan answer (the shape the official CLI's types describe).
const PLAN = {
  base_resp: { status_code: 0, status_msg: 'success' },
  model_remains: [
    { model_name: 'general', start_time: 1792681200000, end_time: 1792699200000, remains_time: 4587190,
      current_interval_total_count: 0, current_interval_usage_count: 0, current_interval_remaining_percent: 81, current_interval_status: 1,
      weekly_start_time: 1792368000000, weekly_end_time: 1792972800000, weekly_remains_time: 0,
      current_weekly_total_count: 0, current_weekly_usage_count: 0, current_weekly_remaining_percent: 95, current_weekly_status: 1 },
    { model_name: 'video', start_time: 1792627200000, end_time: 1792713600000, current_interval_total_count: 3, current_interval_usage_count: 0,
      current_weekly_total_count: 21, current_weekly_usage_count: 0, current_interval_remaining_percent: 100, current_weekly_remaining_percent: 100 },
  ],
};

test('a route belongs to the provider it talks to, whatever its id', () => {
  assert.equal(familyOf('minimax', 'https://api.minimaxi.com/anthropic'), 'minimax');
  assert.equal(familyOf('minimax-cn', 'https://api.minimax.io/anthropic'), 'minimax');
  assert.equal(familyOf('deepseek', 'https://api.deepseek.com'), 'deepseek');
  assert.equal(familyOf('moonshotai-cn', 'https://api.moonshot.cn/v1'), 'kimi');
  assert.equal(familyOf('kimi-coding', 'https://api.kimi.com/coding/v1'), 'kimi');
  assert.equal(familyOf('zai-coding-cn', 'https://open.bigmodel.cn/api/coding/paas/v4'), 'glm');
  assert.equal(familyOf('qwen-token-plan-cn', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'), 'qwen');
  assert.equal(familyOf('deepseek', 'https://gateway.example.com/v1'), 'deepseek', 'an id still names the provider behind a gateway');
  assert.equal(familyOf('deepseek-official', ''), 'deepseek');
  assert.equal(familyOf('deepseek-account', ''), undefined, 'a login token buys no balance');
  assert.deepEqual(quotaProbes({ provider: 'deepseek-official', key: 'k' }), { family: 'deepseek', probes: [{ id: 'deepseek-balance', url: 'https://api.deepseek.com/user/balance' }] });
  assert.equal(quotaProbes({ provider: 'minimax', key: 'k' }), undefined, 'a route without an endpoint is not asked at a guessed one');
  assert.equal(familyOf('openai', 'https://api.openai.com/v1'), undefined);
  assert.equal(quotaProbes({ provider: 'openai', baseURL: 'https://api.openai.com/v1', key: 'k' }), undefined);
});

test('an M Plan key reads the 5-hour and weekly windows; a pay-as-you-go key reads the balance', () => {
  const plan = quotaProbes({ provider: 'minimax', baseURL: 'https://api.minimaxi.com/anthropic', key: 'sk-cp-plan' });
  assert.deepEqual(plan.probes.map(probe => probe.url), ['https://api.minimaxi.com/v1/token_plan/remains', 'https://api.minimaxi.com/account/query_balance']);
  const paid = quotaProbes({ provider: 'minimax', baseURL: 'https://api.minimax.io/anthropic', key: 'sk-api-paid' });
  assert.deepEqual(paid.probes.map(probe => probe.url), ['https://api.minimax.io/account/query_balance', 'https://api.minimax.io/v1/token_plan/remains']);
  assert.deepEqual(readQuota('minimax-plan', PLAN, { host: 'api.minimaxi.com' }), { kind: 'window', windows: [
    { id: '5h', remainingPercent: 81, resetsAt: 1792699200000 }, { id: 'week', remainingPercent: 95, resetsAt: 1792972800000 }] });
  assert.deepEqual(readQuota('minimax-balance', { base_resp: { status_code: 0 }, available_amount: '12.50' }, { host: 'api.minimax.io' }),
    { kind: 'balance', balances: [{ currency: 'USD', amount: 12.5 }] });
  assert.equal(readQuota('minimax-balance', { base_resp: { status_code: 0 }, available_amount: '12.50' }, { host: 'api.minimaxi.com' }).balances[0].currency, 'CNY');
});

test('MiniMax answers HTTP 200 with its refusals, and a window the plan leaves out is not shown', () => {
  assert.throws(() => readQuota('minimax-plan', { base_resp: { status_code: 1004, status_msg: 'login fail' } }), Refused);
  assert.throws(() => readQuota('minimax-balance', { base_resp: { status_code: 1004, status_msg: 'not authorized' } }), Refused);
  assert.throws(() => readQuota('minimax-plan', { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'general', current_interval_status: 3, current_weekly_status: 3, current_interval_remaining_percent: 100, current_weekly_remaining_percent: 100 }] }), Refused);
  // An older answer carries no percentage, and there the count is what is left.
  const older = readQuota('minimax-plan', { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'MiniMax-M*', end_time: 1776373200000, current_interval_total_count: 1500, current_interval_usage_count: 228,
      current_weekly_total_count: 0, current_weekly_usage_count: 0 }] });
  assert.deepEqual(older.windows, [{ id: '5h', remainingPercent: 15, resetsAt: 1776373200000 }]);
  // A weekly boost lifts the weekly window above its base.
  const boosted = readQuota('minimax-plan', { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'general', current_interval_remaining_percent: 50, current_weekly_remaining_percent: 80, weekly_boost_permille: 1500 }] });
  assert.deepEqual(boosted.windows.map(window => window.remainingPercent), [50, 120]);
});

test('DeepSeek, Kimi and GLM report what their answers hold', () => {
  assert.deepEqual(readQuota('deepseek-balance', { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }] }),
    { kind: 'balance', balances: [{ currency: 'CNY', amount: 110 }] });
  assert.deepEqual(readQuota('kimi-balance', { code: 0, data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 } }, { host: 'api.moonshot.cn' }),
    { kind: 'balance', balances: [{ currency: 'CNY', amount: 49.58894 }] });
  assert.equal(readQuota('kimi-balance', { code: 0, data: { available_balance: 1.5 } }, { host: 'api.moonshot.ai' }).balances[0].currency, 'USD');
  assert.throws(() => readQuota('kimi-balance', { error: { message: 'Invalid Authentication', type: 'invalid_authentication_error' } }), Refused);
  const glm = readQuota('glm-plan', { success: true, data: { limits: [
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 40.5, nextResetTime: 1789000000000 },
    { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 52 },
    { type: 'TIME_LIMIT', percentage: 12.3, currentValue: 3, usage: 100 }] } });
  assert.deepEqual(glm.windows, [{ id: '5h', remainingPercent: 60, resetsAt: 1789000000000 }, { id: 'week', remainingPercent: 48 }]);
  assert.deepEqual(readQuota('glm-balance', { code: 200, msg: 'ok', data: { balance: 0, availableBalance: 12.5, frozenBalance: 0 }, success: true }, { host: 'open.bigmodel.cn' }),
    { kind: 'balance', balances: [{ currency: 'CNY', amount: 12.5 }] });
  assert.throws(() => readQuota('glm-balance', { code: 1000, msg: 'refused', success: false }), Refused);
});

test('Kimi Code reports its weekly limit and its rolling window', () => {
  const reading = readQuota('kimi-code', { usage: { limit: 100, used: 25, reset_at: '2026-12-04T00:00:00Z' },
    limits: [{ window: { duration: 300, timeUnit: 'MINUTE' }, detail: { limit: 50, remaining: 20 } }] }, { now: 1796320000000 });
  assert.deepEqual(reading.windows, [{ id: 'week', remainingPercent: 75, resetsAt: Date.parse('2026-12-04T00:00:00Z') }, { id: '5h', remainingPercent: 40 }]);
  assert.deepEqual(quotaProbes({ provider: 'kimi-coding', baseURL: 'https://api.kimi.com/coding/v1', key: 'k' }).probes,
    [{ id: 'kimi-code', url: 'https://api.kimi.com/coding/v1/usages' }]);
});

test('Qwen has no endpoint a model key can read', () => {
  assert.deepEqual(quotaProbes({ provider: 'qwen-token-plan-cn', baseURL: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', key: 'sk-sp-x' }),
    { family: 'qwen', probes: [] });
});

// A host with the services the reader uses. answers maps a URL to its body, or to { status } for a
// refusal; fail maps a URL to a network error.
function host({ providers = [], models = {}, catalog = [], configuration = [], official, env = {}, records = {}, agents = {}, selection, answers = {}, fail = {} } = {}) {
  const asked = [];
  const rows = [...configuration, ...(official === undefined ? [] : [official])];
  const services = {
    llm: { listProviders: async () => providers, listConfigurableProviders: async () => catalog, listModels: async id => models[id] ?? [] },
    configEditor: { configuration: () => rows },
    credentials: { resolve: async ref => (env[ref] === undefined ? undefined : { value: env[ref], source: 'test' }), readRecord: async key => records[key] },
    agents: { get: id => agents[id] },
    agentDefaultModel: { currentSelection: () => selection },
  };
  const ctx = { logger: { warn() {} }, get: name => services[name] };
  const fetchImpl = async (url, init) => {
    asked.push({ url, authorization: init.headers.authorization });
    if (fail[url]) throw new Error(fail[url]);
    const answer = answers[url];
    const status = answer?.status ?? (answer === undefined ? 404 : 200);
    return { ok: status < 400, status, text: async () => (answer === undefined || answer.status !== undefined ? '' : JSON.stringify(answer)) };
  };
  return { asked, service: createBalanceService(ctx, { fetchImpl, brands: BRANDS, now: () => 1_000_000 }), rows };
}

const ROUTES = {
  providers: [{ id: 'minimax', name: 'MiniMax' }, { id: 'deepseek', name: 'DeepSeek' }, { id: 'openai', name: 'OpenAI' }],
  models: { minimax: [{ id: 'MiniMax-M4', name: 'MiniMax-M4' }, { id: 'MiniMax-M3', name: 'MiniMax-M3' }], deepseek: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
  catalog: [{ provider: 'deepseek', defaultBaseURL: 'https://api.deepseek.com', nativeAuth: { env: ['DEEPSEEK_API_KEY'] } }],
  configuration: [{ inherited: {}, override: { providers: { minimax: { baseURL: 'https://api.minimaxi.com/anthropic', apiKeyEnv: 'MINIMAX_API_KEY' } } } }],
  env: { MINIMAX_API_KEY: 'sk-cp-plan', DEEPSEEK_API_KEY: 'sk-deepseek' },
  records: { 'llm-pi-ai/openai': { kind: 'api-key', key: 'sk-openai-stored' } },
  official: { entry: { options: { name: '@deepseek-ai/dsh-llm-deepseek-api-key' } }, inherited: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, override: {} },
  answers: {
    'https://api.minimaxi.com/v1/token_plan/remains': PLAN,
    'https://api.deepseek.com/user/balance': { balance_infos: [{ currency: 'CNY', total_balance: '8.00' }] },
  },
  selection: { provider: 'minimax', model: 'MiniMax-M4' },
};

test('the reader lists every route with its models and takes each key where the adapter keeps it', async () => {
  const { asked, service } = host(ROUTES);
  const snapshot = await service.snapshot({});
  assert.deepEqual(snapshot.current, { provider: 'minimax', model: 'MiniMax-M4' });
  const [minimax, deepseek, openai] = snapshot.providers;
  assert.deepEqual(minimax.models, [{ id: 'MiniMax-M4', name: 'MiniMax-M4' }, { id: 'MiniMax-M3', name: 'MiniMax-M3' }]);
  assert.equal(minimax.status, 'ok');
  assert.deepEqual(minimax.reading.windows.map(window => [window.id, window.remainingPercent]), [['5h', 81], ['week', 95]]);
  assert.equal(deepseek.status, 'ok', 'a catalog route without a profile reads the key pi-ai discovers');
  assert.deepEqual(deepseek.reading.balances, [{ currency: 'CNY', amount: 8 }]);
  assert.equal(openai.status, 'unsupported', 'a provider this plugin does not know says so');
  assert.deepEqual(asked.map(row => row.url).sort(), ['https://api.deepseek.com/user/balance', 'https://api.minimaxi.com/v1/token_plan/remains']);
  assert.equal(asked.find(row => row.url.includes('minimax')).authorization, 'Bearer sk-cp-plan');
  assert.equal(asked.find(row => row.url.includes('deepseek')).authorization, 'Bearer sk-deepseek');
});

test('the official DeepSeek route reads its key from the plugin\'s own configuration', async () => {
  const { asked, service, rows } = host({
    providers: [{ id: 'deepseek-official', name: 'DeepSeek' }, { id: 'deepseek-account', name: 'DeepSeek Account' }],
    models: { 'deepseek-official': [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }], 'deepseek-account': [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
    official: { entry: { options: { name: '@deepseek-ai/dsh-llm-deepseek-api-key' } }, inherited: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, override: {} },
    env: { DEEPSEEK_API_KEY: 'sk-deepseek' },
    answers: { 'https://api.deepseek.com/user/balance': { balance_infos: [{ currency: 'CNY', total_balance: '8.00' }] } },
  });
  const [official, account] = (await service.snapshot({})).providers;
  assert.equal(official.status, 'ok');
  assert.deepEqual(official.reading.balances, [{ currency: 'CNY', amount: 8 }]);
  assert.deepEqual(asked, [{ url: 'https://api.deepseek.com/user/balance', authorization: 'Bearer sk-deepseek' }]);
  assert.equal(account.status, 'unsupported', 'the account route has no endpoint a token can read');
  assert.equal(rows.length, 1);
});

test('a reading is kept for a minute, and a refresh asks the providers again', async () => {
  const { asked, service } = host(ROUTES);
  await service.snapshot({});
  await service.snapshot({});
  assert.equal(asked.length, 2, 'one request per provider that has a reading');
  await service.snapshot({ refresh: true });
  assert.equal(asked.length, 4);
});

test('the current model is the latest model message of the main agent', async () => {
  const session = (events, header = {}) => ({ header, surface: { nodes: events.map((_event, index) => index + 1) }, eventAt: seq => events[seq - 1] });
  const root = session([
    { type: 'user/message', data: {} },
    { type: 'assistant/message', data: { source: { kind: 'model', provider: 'minimax', model: 'MiniMax-M3' } } },
    { type: 'assistant/message', data: { source: { kind: 'model', provider: 'minimax', model: 'MiniMax-M4' } } },
  ]);
  const child = session([{ type: 'assistant/message', data: { message: { source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' } } } }], { parentSession: 'root' });
  const { service } = host({ ...ROUTES, agents: { root: { session: root }, child: { session: child } } });
  assert.deepEqual((await service.snapshot({ sessionId: 'child' })).current, { provider: 'minimax', model: 'MiniMax-M4' });
  assert.deepEqual((await service.snapshot({ sessionId: 'root' })).current, { provider: 'minimax', model: 'MiniMax-M4' });
  assert.deepEqual((await service.snapshot({ sessionId: 'gone' })).current, { provider: 'minimax', model: 'MiniMax-M4' }, 'without a conversation the default selection stands');
});

test('a provider that refuses one reading is asked for the other, and no failure carries the key', async () => {
  const refused = host({ ...ROUTES, answers: {
    'https://api.minimaxi.com/v1/token_plan/remains': { base_resp: { status_code: 1004, status_msg: 'login fail' } },
    'https://api.minimaxi.com/account/query_balance': { status: 401 },
    'https://api.deepseek.com/user/balance': { balance_infos: [{ currency: 'CNY', total_balance: '8.00' }] },
  } });
  const rows = (await refused.service.snapshot({})).providers;
  assert.equal(rows[0].status, 'refused');
  assert.match(rows[0].message, /MiniMax answered 1004/u);
  assert.equal(refused.asked.filter(row => row.url.includes('minimax')).length, 2, 'the balance endpoint had its turn');
  const failed = host({ ...ROUTES, fail: { 'https://api.minimaxi.com/v1/token_plan/remains': 'boom sk-cp-secret123' } });
  const broken = (await failed.service.snapshot({})).providers[0];
  assert.equal(broken.status, 'error');
  assert.doesNotMatch(broken.message, /secret123/u);
  assert.equal(failed.asked.filter(row => row.url.includes('minimax')).length, 1, 'a network failure is not retried on the other endpoint');
  const keyless = host({ ...ROUTES, env: {} });
  assert.equal((await keyless.service.snapshot({})).providers[0].status, 'nokey');
});

function call(handler, method, path) {
  return new Promise((resolve, reject) => {
    const response = { statusCode: 0, headers: {}, body: '',
      writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
      end(chunk) { this.body = String(chunk ?? ''); resolve(this); },
      destroy() { reject(new Error('response destroyed')); } };
    const request = Readable.from([]);
    request.method = method;
    request.url = path;
    request.headers = {};
    handler(request, response);
  });
}

function route(service, enabled = () => true) {
  let registered;
  const ctx = { logger: { warn() {} }, get: name => (name === 'webServer' ? { register(options) { registered = options; return () => {}; } } : undefined) };
  const dispose = installBalanceRoutes(ctx, { enabled, service });
  return { registered, dispose };
}

test('the route answers with the snapshot, and with enabled:false while the setting is off', async () => {
  const queries = [];
  let on = true;
  const { registered, dispose } = route({ snapshot: async query => { queries.push(query); return { current: undefined, providers: [{ id: 'minimax', status: 'ok' }], checkedAt: 5 }; } }, () => on);
  assert.equal(registered.kind, 'prefix');
  assert.equal(registered.path, BALANCE_ROUTE_PREFIX);
  const first = await call(registered.handler, 'GET', BALANCE_ROUTE_PREFIX + '?session=s1');
  assert.equal(first.statusCode, 200);
  const body = JSON.parse(first.body);
  assert.equal(body.enabled, true);
  assert.deepEqual(body.providers, [{ id: 'minimax', status: 'ok' }]);
  assert.deepEqual(queries, [{ sessionId: 's1', refresh: false }]);
  await call(registered.handler, 'GET', BALANCE_ROUTE_PREFIX + '?refresh=1');
  assert.deepEqual(queries.at(-1), { sessionId: undefined, refresh: true });
  on = false;
  assert.deepEqual(JSON.parse((await call(registered.handler, 'GET', BALANCE_ROUTE_PREFIX)).body), { enabled: false });
  assert.equal(queries.length, 2, 'nothing is read while the setting is off');
  assert.equal((await call(registered.handler, 'POST', BALANCE_ROUTE_PREFIX)).statusCode, 404);
  assert.equal((await call(registered.handler, 'GET', BALANCE_ROUTE_PREFIX + '/other')).statusCode, 404);
  assert.equal(typeof dispose, 'function');
});

test('a reader that fails answers with a status, not a crash', async () => {
  const { registered } = route({ snapshot: async () => { throw new Error('the llm service is gone'); } });
  const failed = await call(registered.handler, 'GET', BALANCE_ROUTE_PREFIX);
  assert.equal(failed.statusCode, 500);
  assert.deepEqual(JSON.parse(failed.body), { error: 'balance route failed' });
});
