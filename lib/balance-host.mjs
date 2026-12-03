// The host side of the model balance: which routes exist, where their keys live, and the asking.
// lib/balance.mjs knows the providers; this file reads the Host's llm, configuration and credential
// services and calls the providers. No key leaves this file: the panel receives readings, and a
// failure arrives as a short message with anything key-shaped removed.
//
// A module of its own on purpose: after a live update, modules of the previous version may still be
// in memory (scripts/check-live-update.mjs), so new names never join an existing file.

import { importHost } from './host.mjs';
import { Refused, quotaProbes, readQuota } from './balance.mjs';

const REQUEST_MS = 8000;
const ROUTE_MS = 30_000;     // how long the route list (providers, models, endpoints) is kept
const READING_MS = 60_000;   // how long a reading is kept before a poll asks the provider again
const MAX_MODELS = 200;
const SCAN = 200;            // how far back in a conversation the current model is looked for
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

let brands;
/** The host's credential brands; undefined when the installed Harness has no credentials package. */
async function credentialBrands() {
  brands ??= importHost('@deepseek-ai/dsh-credentials')
    .then(module => ({ ref: module.credentialRef, key: module.credentialKey, segment: module.isCredentialKeySegment }))
    .catch(() => undefined);
  return brands;
}

const clean = message => String(message ?? '').replace(/\bsk-[\w-]{4,}/gu, 'sk-…').replace(/\s+/gu, ' ').trim().slice(0, 200);

const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };

/** Every provider route the configuration declares, merged from the layers the Host composes. */
function providerProfiles(rows) {
  const profiles = new Map();
  for (const row of rows) {
    for (const layer of [row?.inherited?.providers, row?.override?.providers]) {
      if (layer === null || typeof layer !== 'object') continue;
      for (const [id, profile] of Object.entries(layer)) {
        if (profile === null || typeof profile !== 'object') continue;
        profiles.set(id, { ...(profiles.get(id) ?? {}), ...profile });
      }
    }
  }
  return profiles;
}

// Official provider plugins keep their credential reference in their own configuration, not in a
// pi-ai profile: the package name says which route its apiKeyEnv authenticates.
const OFFICIAL_KEY_PLUGINS = new Map([['@deepseek-ai/dsh-llm-deepseek-api-key', 'deepseek-official']]);

/** The credential reference each official key plugin authenticates its route with. */
function officialKeyEnvs(rows) {
  const envs = new Map();
  for (const row of rows) {
    const provider = OFFICIAL_KEY_PLUGINS.get(row?.entry?.options?.name);
    const env = row?.override?.apiKeyEnv ?? row?.inherited?.apiKeyEnv;
    if (provider !== undefined && typeof env === 'string') envs.set(provider, env);
  }
  return envs;
}

/** The routes the Host can call: their models, their endpoint and where a key would come from. */
async function readRoutes(ctx) {
  const llm = ctx.get?.('llm');
  if (typeof llm?.listProviders !== 'function') return [];
  const [providers, catalog] = await Promise.all([
    Promise.resolve(llm.listProviders()).catch(() => []),
    typeof llm.listConfigurableProviders === 'function' ? Promise.resolve(llm.listConfigurableProviders()).catch(() => []) : [],
  ]);
  const rows = ctx.get?.('configEditor')?.configuration?.() ?? [];
  const profiles = providerProfiles(rows);
  const official = officialKeyEnvs(rows);
  const defaults = new Map((Array.isArray(catalog) ? catalog : []).filter(row => typeof row?.provider === 'string').map(row => [row.provider, row]));
  const routes = [];
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (typeof provider?.id !== 'string' || provider.id === '') continue;
    const profile = { ...profiles.get(provider.id) };
    if (typeof profile.apiKeyEnv !== 'string' && official.has(provider.id)) profile.apiKeyEnv = official.get(provider.id);
    const entry = defaults.get(provider.id);
    const baseURL = typeof profile?.baseURL === 'string' && profile.baseURL !== '' ? profile.baseURL : entry?.defaultBaseURL;
    let models = [];
    try { models = await llm.listModels(provider.id); } catch { /* a route that lists nothing shows no models */ }
    routes.push({
      id: provider.id,
      name: String(profile?.displayName ?? provider.name ?? provider.id),
      baseURL: typeof baseURL === 'string' ? baseURL : undefined,
      models: (Array.isArray(models) ? models : []).slice(0, MAX_MODELS).filter(row => typeof row?.id === 'string').map(row => ({ id: row.id, name: String(row.name ?? row.id) })),
      profile, entry,
    });
  }
  return routes;
}

/**
 * The key a route authenticates with, in the order the adapter itself looks: the profile's
 * credential reference, a sign-in stored for the route, then the names pi-ai discovers ambiently.
 */
async function readKey(ctx, route, tools) {
  const credentials = ctx.get?.('credentials');
  if (typeof credentials?.resolve !== 'function' || tools?.ref === undefined) return undefined;
  const fromEnv = async name => {
    if (typeof name !== 'string' || !ENV_NAME.test(name)) return undefined;
    try { return (await credentials.resolve(tools.ref(name)))?.value; } catch { return undefined; }
  };
  const named = await fromEnv(route.profile?.apiKeyEnv);
  if (named) return named;
  if (typeof credentials.readRecord === 'function' && typeof tools.key === 'function' && tools.segment?.(route.id) === true) {
    try {
      const record = await credentials.readRecord(tools.key('llm-pi-ai', route.id));
      if (record?.kind === 'api-key' && typeof record.key === 'string' && record.key !== '') return record.key;
    } catch { /* no stored sign-in for this route */ }
  }
  for (const name of route.entry?.nativeAuth?.env ?? []) { const value = await fromEnv(name); if (value) return value; }
  return undefined;
}

/** The model of a conversation's latest model message. */
function modelOf(session) {
  const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : [];
  for (let index = nodes.length - 1; index >= Math.max(0, nodes.length - SCAN); index--) {
    let event;
    try { event = session.eventAt(nodes[index]); } catch { continue; }
    if (event?.type !== 'assistant/message') continue;
    const source = event.data?.source ?? event.data?.message?.source;
    if (source?.kind === 'model' && typeof source.provider === 'string' && typeof source.model === 'string') return { provider: source.provider, model: source.model };
  }
  return undefined;
}

/** The model the main agent is using: the conversation's own, or the Host default before it has one. */
function currentModel(ctx, sessionId) {
  const agents = ctx.get?.('agents');
  let session = typeof sessionId === 'string' && typeof agents?.get === 'function' ? agents.get(sessionId)?.session : undefined;
  // A subagent conversation shows the model of the main agent that owns it.
  for (let depth = 0; depth < 8; depth++) {
    const parent = session?.header?.parentSession;
    if (typeof parent !== 'string' || parent === '') break;
    const owner = agents.get(parent)?.session;
    if (owner === undefined) break;
    session = owner;
  }
  const used = modelOf(session);
  if (used !== undefined) return used;
  const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.();
  return typeof selection?.provider === 'string' && typeof selection?.model === 'string' ? { provider: selection.provider, model: selection.model } : undefined;
}

async function ask(url, key, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: 'Bearer ' + key, accept: 'application/json' } });
  if (response.status === 401 || response.status === 403) throw new Refused('the provider refused this key (HTTP ' + response.status + ')');
  if (!response.ok) throw new Error('the provider answered HTTP ' + response.status);
  try { return JSON.parse(await response.text()); } catch { throw new Error('the provider answered with something other than JSON'); }
}

/** One route's reading: the first probe that answers for this key, or why none did. */
async function readRoute(route, key, options) {
  const plan = quotaProbes({ provider: route.id, baseURL: route.baseURL, key });
  if (plan === undefined || plan.probes.length === 0) return { status: 'unsupported' };
  if (typeof key !== 'string' || key === '') return { status: 'nokey' };
  let refused;
  for (const probe of plan.probes) {
    try {
      const json = await ask(probe.url, key, options.fetchImpl, options.timeoutMs);
      return { status: 'ok', family: plan.family, reading: readQuota(probe.id, json, { host: hostOf(probe.url), now: options.now() }) };
    } catch (error) {
      if (!(error instanceof Refused)) return { status: 'error', message: clean(error?.message ?? error) };
      refused ??= error;
    }
  }
  return { status: 'refused', message: clean(refused?.message) };
}

/**
 * The balance reader the panel's route asks.
 * @param options - fetchImpl, timeoutMs, routeMs, readingMs and now, for tests and slow hosts; brands
 *   (credentialRef, credentialKey, isCredentialKeySegment) default to the installed Harness's own.
 */
export function createBalanceService(ctx, { fetchImpl = globalThis.fetch, timeoutMs = REQUEST_MS, routeMs = ROUTE_MS, readingMs = READING_MS, now = () => Date.now(), brands = undefined } = {}) {
  let routeCache;
  const readings = new Map();
  return {
    /**
     * @param query - sessionId (the conversation on screen) and refresh (ask the providers again).
     * @returns current (provider and model of the main agent) and providers, one row per route with
     *   its models and its status: ok (with reading), unsupported, nokey, refused or error.
     */
    async snapshot({ sessionId, refresh = false } = {}) {
      const at = now();
      if (refresh || routeCache === undefined || at - routeCache.at >= routeMs) routeCache = { at, promise: readRoutes(ctx) };
      let routes;
      try { routes = await routeCache.promise; } catch { routeCache = undefined; routes = []; }
      const tools = brands === undefined ? await credentialBrands() : brands;
      const providers = await Promise.all(routes.map(async route => {
        const key = await readKey(ctx, route, tools);
        const cached = readings.get(route.id);
        const promise = !refresh && cached !== undefined && at - cached.at < readingMs
          ? cached.promise
          : readRoute(route, key, { fetchImpl, timeoutMs, now }).then(result => ({ ...result, checkedAt: now() }));
        readings.set(route.id, { at, promise });
        return { id: route.id, name: route.name, models: route.models, ...(await promise) };
      }));
      return { current: currentModel(ctx, sessionId), providers, checkedAt: now() };
    },
  };
}
