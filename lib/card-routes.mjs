// The plugin's own routes for cards.
//
// Two jobs, both about #69: a sentence about a card that never appears should not cost the turn.
//  - The conversation view reports that it drew a card, which ends the bounded delivery phase of a
//    wait (lib/card-wait.mjs). Nothing else in the plugin can know a card reached the screen.
//  - A view whose session projection stopped advancing can ask for the current brief directly instead
//    of waiting for a frame that may never come; the fallback card refreshes through this route.
//
// A route of its own, next to the notice, sound and skill routes: the plugin's HTTP surface stays split
// by purpose, and this module waits for a web server that mounts after the plugin.
import { readJsonBody as readJson, sendJson as json } from './http-json.mjs';

export const CARDS_RECEIVED_PATH = '/deep-ptc/cards/received';
export const BRIEF_VIEW_PATH = '/deep-ptc/brief/view';
const MAX_FIELD = 200;

const methodNotAllowed = (res, allow) => { res.writeHead(405, { Allow: allow }); res.end(); };

/**
 * @param service - `{ received(sessionId, key), viewBrief(sessionId) -> view | undefined }`.
 */
export function installCardRoutes(ctx, service, { logger = ctx.logger } = {}) {
  const server = ctx.get?.('webServer');
  if (typeof server?.register !== 'function') return () => {};
  const disposers = [];
  const warn = (message, error) => logger?.warn?.(message, error?.message);

  disposers.push(server.register({ kind: 'exact', path: CARDS_RECEIVED_PATH, handler: (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    // The view fires this once per card: treat a failed report as best effort, never as an error page.
    readJson(req).then(body => {
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.slice(0, MAX_FIELD) : '';
      const key = typeof body?.key === 'string' ? body.key.slice(0, MAX_FIELD) : '';
      if (sessionId === '') return json(res, 400, { error: 'sessionId is required' });
      try { service.received(sessionId, key); } catch (error) { warn('Deep PTC: a card receipt failed (%s)', error); }
      json(res, 200, { ok: true });
    }).catch(error => {
      warn('Deep PTC: a card receipt was unreadable (%s)', error);
      try { json(res, 400, { error: 'bad request' }); } catch { /* already closed */ }
    });
  } }));

  disposers.push(server.register({ kind: 'exact', path: BRIEF_VIEW_PATH, handler: (req, res) => {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
    let sessionId = '';
    try { sessionId = new URL(req.url ?? '/', 'http://localhost').searchParams.get('sessionId') ?? ''; } catch { /* empty */ }
    if (sessionId === '') return json(res, 400, { error: 'sessionId is required' });
    let view;
    try { view = service.viewBrief(sessionId.slice(0, MAX_FIELD)); } catch (error) { warn('Deep PTC: a brief view read failed (%s)', error); }
    if (view === undefined) return json(res, 404, { error: 'unknown session' });
    return json(res, 200, { ok: true, view });
  } }));

  return () => { for (const dispose of disposers) { try { dispose?.(); } catch { /* already gone */ } } };
}
