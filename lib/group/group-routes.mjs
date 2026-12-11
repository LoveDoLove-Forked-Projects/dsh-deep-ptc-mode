// HTTP + SSE routes mounted on DSH's webServer for the Deep Group client UI.

import { readJsonBody, sendJson } from '../core/http-json.mjs';

export const GROUP_CLIS_PATH = '/deep-ptc/group/clis';
export const GROUP_STATE_PATH = '/deep-ptc/group/state';
export const GROUP_STREAM_PATH = '/deep-ptc/group/stream';
export const GROUP_ACTION_PATH = '/deep-ptc/group/action';

const MAX_ID = 200;
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;
const methodNotAllowed = (res, allow) => { res.writeHead(405, { Allow: allow }); res.end(); };

/**
 * Install Deep Group HTTP and SSE endpoints on `ctx.webServer`.
 * @param service - `{ enabled(), manager, sessionOf(sessionId) }`.
 */
export function installGroupRoutes(ctx, service, { logger = ctx.logger } = {}) {
  const server = ctx.get?.('webServer');
  if (typeof server?.register !== 'function') return () => {};
  const disposers = [];
  const sseClients = new Set();

  // Deep Group is an optional leaf feature: its routes must never throw into the host webServer. If the
  // manager is unavailable (core layer failed to start) or a probe errors, degrade to a graceful payload
  // so the client shows "not detected" and every other route/feature keeps working.
  const managerOf = () => { try { return service.manager; } catch { return undefined; } };
  const clisPayload = refresh => {
    const manager = managerOf();
    if (!manager) return { ok: true, enabled: service.enabled(), clis: [] };
    try { return { ok: true, enabled: service.enabled(), clis: manager.listClis(refresh) }; }
    catch (error) { logger?.warn?.('Deep Group clis probe failed: %s', error?.message ?? error); return { ok: true, enabled: service.enabled(), clis: [] }; }
  };
  const statePayload = sessionId => {
    const manager = managerOf();
    if (!manager) return { ok: true, enabled: service.enabled(), state: undefined };
    try { return { ok: true, enabled: service.enabled(), state: manager.snapshotOf(sessionId) }; }
    catch (error) { logger?.warn?.('Deep Group state failed: %s', error?.message ?? error); return { ok: true, enabled: service.enabled(), state: undefined }; }
  };

  disposers.push(server.register({
    kind: 'exact',
    path: GROUP_CLIS_PATH,
    handler: (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const refresh = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, clisPayload(refresh));
    },
  }));

  disposers.push(server.register({
    kind: 'exact',
    path: GROUP_STATE_PATH,
    handler: (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (!validId(sessionId)) return sendJson(res, 400, { ok: false, error: 'invalid sessionId' });
      return sendJson(res, 200, statePayload(sessionId));
    },
  }));

  disposers.push(server.register({
    kind: 'exact',
    path: GROUP_STREAM_PATH,
    handler: (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const sessionId = url.searchParams.get('sessionId') ?? '';
      if (!validId(sessionId)) return sendJson(res, 400, { ok: false, error: 'invalid sessionId' });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      const write = payload => {
        try { res.write(`data: ${JSON.stringify(payload)}\n\n`); } catch { /* disconnected */ }
      };
      const manager = managerOf();
      write({ type: 'state', snapshot: statePayload(sessionId).state });
      const unsubscribe = manager ? manager.subscribe(sessionId, write) : () => {};
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 20_000);
      ping.unref?.();
      const close = () => {
        clearInterval(ping);
        try { unsubscribe(); } catch { /* already gone */ }
        sseClients.delete(close);
        try { res.end(); } catch { /* already closed */ }
      };
      sseClients.add(close);
      req.on('close', close);
    },
  }));

  disposers.push(server.register({
    kind: 'exact',
    path: GROUP_ACTION_PATH,
    handler: (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      readJsonBody(req, 512 * 1024).then(async body => {
        if (!service.enabled()) return sendJson(res, 403, { ok: false, error: 'Deep Group is disabled in settings.' });
        const sessionId = body?.sessionId;
        if (!validId(sessionId)) return sendJson(res, 400, { ok: false, error: 'invalid sessionId' });
        const session = service.sessionOf(sessionId);
        if (!session) return sendJson(res, 404, { ok: false, error: 'session not active' });
        const op = body?.op;

        if (op === 'wake') {
          const state = await service.manager.wake(session, body.member);
          return sendJson(res, 200, { ok: true, state });
        }
        if (op === 'sleep') {
          const state = await service.manager.sleep(session, body.member);
          return sendJson(res, 200, { ok: true, state });
        }
        if (op === 'send') {
          // Dispatch asynchronously so the HTTP call returns quickly while SSE streams tokens live.
          const pending = service.manager.sendToCli(session, body.member, body.text, { role: 'user', from: 'user' });
          pending.catch(error => logger?.warn?.('Deep Group send to %s failed: %s', body.member, error?.message ?? error));
          return sendJson(res, 202, { ok: true, accepted: true, state: service.manager.snapshotOf(sessionId) });
        }
        if (op === 'interrupt') {
          service.manager.interrupt(session, body.member);
          return sendJson(res, 200, { ok: true, state: service.manager.snapshotOf(sessionId) });
        }
        if (op === 'clear') {
          const state = await service.manager.clearThread(session, body.member);
          return sendJson(res, 200, { ok: true, state });
        }
        if (op === 'send_card') {
          const result = await service.manager.sendGroupCard(session, body.from || 'user', body);
          return sendJson(res, 200, { ok: true, result, state: service.manager.snapshotOf(sessionId) });
        }
        if (op === 'delegate') {
          const result = await service.manager.delegateTask(session, body.from || 'user', body);
          return sendJson(res, 200, { ok: true, result, state: service.manager.snapshotOf(sessionId) });
        }
        if (op === 'decide') {
          const state = await service.manager.decideDelegation(session, body.cardId, body.decision);
          return sendJson(res, 200, { ok: true, state });
        }
        if (op === 'reply_card') {
          const result = await service.manager.replyCard(session, body.from || 'user', body);
          return sendJson(res, 200, { ok: true, result, state: service.manager.snapshotOf(sessionId) });
        }
        if (op === 'auth') {
          const state = await service.manager.setAuthorization(session, body.from, body.to, body.allow);
          return sendJson(res, 200, { ok: true, state });
        }
        return sendJson(res, 400, { ok: false, error: `Unknown Deep Group action: ${op}` });
      }).catch(error => {
        logger?.warn?.('Deep Group route error: %s', error?.message ?? error);
        try { sendJson(res, 400, { ok: false, error: String(error?.message ?? error) }); } catch { /* closed */ }
      });
    },
  }));

  return () => {
    for (const close of [...sseClients]) close();
    for (const dispose of disposers) { try { dispose?.(); } catch { /* already gone */ } }
  };
}
