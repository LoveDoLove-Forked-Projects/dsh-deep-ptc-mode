export function createNoticeOpen() {
  // The desktop notice answers in the host process; this bridge turns its "continue" request into an
  // ordinary UI navigation. Only the desktop main document listens: a remote browser must not jump.
  function localPage() {
    try {
      const page = globalThis.location;
      // Older desktop builds and local web builds use a loopback HTTP page.
      if (page?.hostname === 'localhost' || page?.hostname === '127.0.0.1' || page?.hostname === '::1') return true;
      // Current Desktop serves its main window from the privileged application scheme. The product
      // API is exposed only to that main frame; the protocolVersion-only fallback of a subframe is not enough.
      return page?.protocol === 'dsh-app:' && page?.hostname === 'app'
        && typeof globalThis.dshDesktop?.fileActions?.save === 'function';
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
