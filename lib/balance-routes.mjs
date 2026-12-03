// The plugin's own HTTP route for the model balance: /deep-ptc/balance.
//
// The side panel is a web view in the desktop app as well, so it asks the host here. The answer
// holds readings only; keys stay in the host process (lib/balance-host.mjs).
//
// A module of its own on purpose: after a live update, modules of the previous version may still be
// in memory (scripts/check-live-update.mjs), so new names never join an existing file.

import { sendJson as json } from './http-json.mjs';

const PREFIX = '/deep-ptc/balance';

async function serve(service, enabled, req, res, url) {
  if (req.method !== 'GET' || (url.pathname !== PREFIX && url.pathname !== PREFIX + '/')) return json(res, 404, { error: 'not found' });
  if (!enabled()) return json(res, 200, { enabled: false });
  const sessionId = url.searchParams.get('session') ?? undefined;
  const snapshot = await service.snapshot({ sessionId, refresh: url.searchParams.get('refresh') === '1' });
  return json(res, 200, { enabled: true, ...snapshot });
}

/**
 * @param options - enabled (the setting getter) and service (lib/balance-host.mjs).
 * @returns the disposer of the route.
 */
export function installBalanceRoutes(ctx, { enabled, service, logger = ctx.logger } = {}) {
  const server = ctx.get?.('webServer');
  if (typeof server?.register !== 'function') return () => {};
  const handler = (req, res) => {
    serve(service, enabled, req, res, new URL(req.url ?? '/', 'http://localhost')).catch(error => {
      logger?.warn?.('Deep PTC: balance route failed (%s)', error.message);
      if (!res.headersSent) json(res, 500, { error: 'balance route failed' });
      else res.destroy();
    });
  };
  return server.register({ kind: 'prefix', path: PREFIX, handler });
}

export { PREFIX as BALANCE_ROUTE_PREFIX };
