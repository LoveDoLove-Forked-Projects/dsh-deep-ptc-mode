export function createNoticeOpen() {
  // The desktop notice answers in the host process; this bridge turns its "continue" request into an
  // ordinary UI navigation. Only the local desktop page listens: a remote browser must not jump.
  function localPage() {
    try {
      const host = globalThis.location?.hostname;
      return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch { return false; }
  }
  function installOpenBridge(child, { setting, workspace }) {
    if (typeof EventSource !== 'function' || !localPage()) return;
    if (typeof setting === 'function' && setting('notifyHost') !== 'native') return;
    let source;
    try { source = new EventSource('/deep-ptc/notices/open'); } catch { return; }
    source.onmessage = event => {
      let request;
      try { request = JSON.parse(event.data); } catch { return; }
      const sessionId = request?.sessionId;
      if (typeof sessionId !== 'string' || sessionId === '') return;
      const service = workspace?.();
      if (typeof service?.openSession !== 'function') return;
      try { service.openSession(sessionId); } catch (error) { console.warn('[deep-ptc] could not open the waiting conversation', error); }
    };
    child.effect(() => () => { try { source.close(); } catch { /* already closed */ } }, 'deep-ptc: notice open bridge');
  }
  return { installOpenBridge };
}
