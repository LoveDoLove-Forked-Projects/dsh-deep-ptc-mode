// The visual effects: the refined look and its motion while a Deep PTC conversation is on screen,
// the effects switch (remembered per browser, off by default beside appearance plugins), the busy
// glow, the transcript entrance and the composer sparks, and the diagnostics the settings page copies.
// Every rule is scoped by body[data-dpt-ui]; the stylesheet itself is styles.js.
export function createEffects({ PLUGIN, COMPOSER, BUBBLE, SESSIONS }) {
  // ---------------------------------------------------------------------------------------------
  // The visual effects switch. Without an explicit choice the effects are on, unless an appearance
  // plugin restyles the same composer and bubbles. The host's module loader tags every plugin's
  // <style> with data-plugin, so detection reads only that host-guaranteed marker.
  // ---------------------------------------------------------------------------------------------
  const EFFECTS_KEY = `${PLUGIN}:visual-effects`;

  const APPEARANCE_PLUGINS = ['dsh-claude-style', 'dsh-refined-ui'];

  function appearancePlugin() {
    if (typeof document === 'undefined') return undefined;
    return APPEARANCE_PLUGINS.find(name => document.querySelector(`style[data-plugin="${name}"]`) !== null);
  }

  function storedEffects() {
    try {
      const value = localStorage.getItem(EFFECTS_KEY);
      return value === '1' ? true : value === '0' ? false : undefined;
    } catch { return undefined; }
  }

  let effectsChoice = storedEffects();

  const effectListeners = new Set();

  const getEffects = () => effectsChoice ?? appearancePlugin() === undefined;

  const getEffectsChoice = () => effectsChoice;

  function subscribeEffects(listener) {
    effectListeners.add(listener);
    return () => effectListeners.delete(listener);
  }

  function setEffectsChoice(choice) {
    if (effectsChoice === choice) return;
    effectsChoice = choice;
    for (const listener of effectListeners) listener();
  }

  function toggleEffects() {
    const enabled = !getEffects();
    try { localStorage.setItem(EFFECTS_KEY, enabled ? '1' : '0'); } catch { /* use the in-memory preference */ }
    setEffectsChoice(enabled);
  }

  // The standalone dsh-refined-ui draws the same look; never stack both, whatever the switch says.
  const refinedPresent = () => typeof document !== 'undefined' && document.querySelector('style[data-plugin="dsh-refined-ui"]') !== null;

  const uiOn = () => typeof document !== 'undefined' && document.body?.hasAttribute('data-dpt-ui');

  const BUSY = { on: false, was: false, timer: 0 };

  // How long the effects stay on after the last Deep PTC conversation leaves the screen. A page
  // switch is not a decision: the state is re-read after the grace before anything is torn down.
  const OFF_GRACE_MS = 400;

  function applyBusy() {
    if (typeof document === 'undefined') return;
    const busy = uiOn() && BUSY.on;
    document.body.toggleAttribute('data-dpt-busy', busy);
    if (BUSY.was && !busy && uiOn()) {
      const card = document.querySelector(COMPOSER);
      if (card) {
        card.setAttribute('data-dpt-done', '');
        clearTimeout(BUSY.timer);
        BUSY.timer = setTimeout(() => card.removeAttribute('data-dpt-done'), 1000);
      }
    }
    BUSY.was = busy;
  }

  function watchActiveSession() {
    if (typeof document === 'undefined') return () => {};
    let stopVisuals;
    function disableVisuals() {
      if (!stopVisuals) return;
      clearTimeout(BUSY.timer);
      document.querySelectorAll('[data-dpt-done]').forEach(node => node.removeAttribute('data-dpt-done'));
      stopVisuals();
      stopVisuals = undefined;
    }
    const wanted = () => {
      const current = SESSIONS.current();
      return { current, on: getEffects() && current?.preset === 'deep-ptc' && !refinedPresent() };
    };
    let painted;
    const render = ({ current, on }) => {
      if (painted !== on) {
        document.body.toggleAttribute('data-dpt-ui', on);
        painted = on;
      }
      // Like dsh-refined-ui, a running subagent keeps the conversation working.
      BUSY.on = on && (current?.busy === true || SESSIONS.working.get(current?.id) === true);
      applyBusy();
      if (on && !stopVisuals) {
        const cleanups = [watchSurfaces(), watchFx()];
        stopVisuals = () => cleanups.reverse().forEach(cleanup => cleanup());
      } else if (!on) disableVisuals();
    };
    // The switch in settings applies at once.
    let offTimer = 0;
    const update = () => {
      clearTimeout(offTimer);
      const next = wanted();
      // A route without an active conversation is not a decision to turn the effects off: keep the
      // state and look again after the grace, so a short trip to another page never flips the page.
      if (next.current === undefined && uiOn()) { offTimer = setTimeout(update, OFF_GRACE_MS); return; }
      render(next);
    };
    // A conversation switch unmounts one header bridge and mounts the next. Session changes settle at
    // the end of the current task, and switching off waits a moment longer, so moving between Deep PTC
    // conversations never removes and re-adds the effects (#17).
    let queued = false;
    const settle = () => {
      queued = false;
      clearTimeout(offTimer);
      const next = wanted();
      if (!next.on && uiOn()) offTimer = setTimeout(update, OFF_GRACE_MS);
      else render(next);
    };
    const schedule = () => {
      if (queued) return;
      queued = true;
      void Promise.resolve().then(settle);
    };
    SESSIONS.subs.add(schedule);
    const unsubscribe = subscribeEffects(update);
    const sync = event => { if (event.key === EFFECTS_KEY || event.key === null) setEffectsChoice(storedEffects()); };
    window.addEventListener('storage', sync);
    update();
    return () => {
      clearTimeout(offTimer);
      SESSIONS.subs.delete(schedule);
      unsubscribe();
      window.removeEventListener('storage', sync);
      document.body.removeAttribute('data-dpt-ui');
      painted = undefined;
      document.body.removeAttribute('data-dpt-busy');
      BUSY.on = false;
      BUSY.was = false;
      disableVisuals();
    };
  }

  // The send button carries no stable host attribute: it is the right-most button in the composer
  // card. Pointer effects (spotlight, magnetic send button, click ripple) read layout at most once
  // per animation frame, whatever the pointer rate.
  function watchSurfaces() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {};
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const tagged = new Set();
    const highlighted = new Set();
    let tagFrame = 0, pointerFrame = 0, pointer = null, magnet = null, composer;
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refreshPointer);
    function tagSend() {
      tagFrame = 0;
      const current = document.querySelector(COMPOSER);
      if (current !== composer) {
        resize?.disconnect();
        composer = current;
        if (composer) resize?.observe(composer);
        refreshPointer();
      }
      for (const card of document.querySelectorAll(COMPOSER)) {
        if (card.querySelector('[data-dpt-send]')) continue;
        let best = null, bestRight = -1;
        for (const button of card.querySelectorAll('button,[role="button"]')) {
          const rect = button.getBoundingClientRect();
          if (rect.width > 0 && rect.right >= bestRight) { best = button; bestRight = rect.right; }
        }
        if (best) { best.setAttribute('data-dpt-send', ''); tagged.add(best); }
      }
      const bubbles = [...pendingBubbles];
      pendingBubbles.clear();
      if (reduce || bubbles.length === 0 || bubbles.length > 4) return;
      for (const bubble of bubbles) {
        if (!bubble.isConnected) continue;
        bubble.setAttribute('data-dpt-anim', '');
        const done = () => { bubble.removeAttribute('data-dpt-anim'); bubble.removeEventListener?.('animationend', done); };
        bubble.addEventListener?.('animationend', done);
        setTimeout(done, 900);
      }
    }
    function track() {
      pointerFrame = 0;
      const event = pointer;
      if (!event || !uiOn()) return;
      const target = document.elementFromPoint ? document.elementFromPoint(event.x, event.y) : event.target;
      const host = target?.closest?.(`[data-row-key^="session:"],${COMPOSER}`);
      for (const previous of highlighted) if (previous !== host) {
        previous.style.removeProperty('--dpt-mx');
        previous.style.removeProperty('--dpt-my');
        highlighted.delete(previous);
      }
      if (host) {
        const rect = host.getBoundingClientRect();
        host.style.setProperty('--dpt-mx', `${event.x - rect.left}px`);
        host.style.setProperty('--dpt-my', `${event.y - rect.top}px`);
        highlighted.add(host);
      }
      if (reduce) return;
      const button = document.querySelector('[data-dpt-send]');
      if (magnet && magnet !== button) { magnet.style.translate = ''; magnet = null; }
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const dx = event.x - (rect.left + rect.width / 2), dy = event.y - (rect.top + rect.height / 2);
      if (Math.hypot(dx, dy) < 70) { button.style.translate = `${(dx * 0.18).toFixed(1)}px ${(dy * 0.18).toFixed(1)}px`; magnet = button; }
      else if (magnet) { button.style.translate = ''; magnet = null; }
    }
    function onMove(event) {
      pointer = { x: event.clientX, y: event.clientY, target: event.target };
      refreshPointer();
    }
    function refreshPointer() {
      if (pointer && !pointerFrame) pointerFrame = requestAnimationFrame(track);
    }
    function onDown(event) {
      if (event.button !== 0 || reduce || !uiOn()) return;
      if (!event.target?.closest?.('button,a,[role=button],[role=treeitem],[role=tab],[role=menuitem],[role=option],summary')) return;
      const ripple = document.createElement('div');
      ripple.className = 'dpt-ripple';
      ripple.style.left = `${event.clientX}px`;
      ripple.style.top = `${event.clientY}px`;
      document.body.appendChild(ripple);
      setTimeout(() => ripple.remove(), 700);
    }
    // Streaming text mutates the document constantly; each burst costs one cheap query per frame.
    // A small batch of arriving bubbles is a new message and may animate. A large batch is the
    // transcript mounting again (a page or conversation switch), and replaying the entrance
    // animation for every old bubble is what stalled long conversations.
    const pendingBubbles = new Set();
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes ?? []) {
        if (!node || node.nodeType !== 1) continue;
        if (node.matches?.(BUBBLE)) pendingBubbles.add(node);
        else for (const bubble of node.querySelectorAll?.(BUBBLE) ?? []) pendingBubbles.add(bubble);
      }
      if (!tagFrame) tagFrame = requestAnimationFrame(tagSend);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('pointermove', onMove, { capture: true, passive: true });
    document.addEventListener('scroll', refreshPointer, { capture: true, passive: true });
    window.addEventListener('resize', refreshPointer);
    document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
    tagSend();
    return () => {
      observer.disconnect();
      resize?.disconnect();
      document.removeEventListener('scroll', refreshPointer, true);
      window.removeEventListener('resize', refreshPointer);
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerdown', onDown, true);
      if (tagFrame) cancelAnimationFrame(tagFrame);
      if (pointerFrame) cancelAnimationFrame(pointerFrame);
      if (magnet) magnet.style.translate = '';
      for (const node of tagged) node.removeAttribute('data-dpt-send');
      tagged.clear();
      for (const node of highlighted) {
        node.style.removeProperty('--dpt-mx');
        node.style.removeProperty('--dpt-my');
      }
      for (const node of document.querySelectorAll('.dpt-ripple')) node.remove();
    };
  }

  // Send burst, completion sparkle and embers while the agent works. The canvas covers only the
  // composer and the space above it where the sparks rise, at no more than 1.5 device pixels per
  // CSS pixel, and the frame loop stops whenever nothing moves or the window is hidden.
  function watchFx() {
    if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined'
      || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true) return () => {};
    const canvas = document.createElement('canvas');
    canvas.className = 'dpt-fx';
    canvas.setAttribute('aria-hidden', 'true');
    const paint = canvas.getContext('2d');
    if (!paint) return () => {};
    document.body.appendChild(canvas);
    const PAD_X = 48, PAD_TOP = 240, PAD_BOTTOM = 24, MAX_PARTS = 160;
    const hues = ['#3370ff', '#5b8cff', '#7fd0ff', '#9dbcff', '#b48cff', '#ffffff'];
    let box, parts = [], raf = 0, lastEmber = 0, anchor;
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (!box && busy()) kick();
    });
    const busy = () => document.body.hasAttribute('data-dpt-busy');
    let wasBusy = busy();
    function place() {
      if (!anchor?.isConnected) {
        resize?.disconnect();
        anchor = document.querySelector(COMPOSER);
        if (anchor) resize?.observe(anchor);
      }
      const composer = anchor?.getBoundingClientRect();
      if (!composer?.width || !composer.height) { box = undefined; canvas.style.display = 'none'; return; }
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const left = Math.max(0, Math.floor(composer.left - PAD_X)), top = Math.max(0, Math.floor(composer.top - PAD_TOP));
      const width = Math.max(1, Math.ceil(Math.min(window.innerWidth, composer.right + PAD_X) - left));
      const height = Math.max(1, Math.ceil(Math.min(window.innerHeight, composer.bottom + PAD_BOTTOM) - top));
      if (box?.width !== width || box?.height !== height || box?.dpr !== dpr) {
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
        paint.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (box?.left !== left || box?.top !== top) canvas.style.transform = `translate(${left}px,${top}px)`;
      if (!box) canvas.style.display = '';
      box = { left, top, width, height, composer, dpr };
    }
    const kick = () => { if (!raf && !document.hidden) raf = requestAnimationFrame(frame); };
    function burst(x, y, count, power) {
      if (!uiOn()) return;
      for (let index = 0; index < count && parts.length < MAX_PARTS; index++) {
        const angle = Math.random() * Math.PI * 2, speed = (0.4 + Math.random()) * power;
        parts.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - power * 0.35, life: 1,
          decay: 0.014 + Math.random() * 0.016, r: 1.4 + Math.random() * 2.4, color: hues[(Math.random() * hues.length) | 0] });
      }
      kick();
    }
    function frame(now) {
      raf = 0;
      if (document.hidden) return;
      // Docks, scrolling and animated sidebars can move the input without resizing it.
      place();
      if (!box) { parts = []; return; }
      paint.clearRect(0, 0, box.width, box.height);
      // Embers rise from the composer while the agent works.
      if (busy() && now - lastEmber > 35 && parts.length < MAX_PARTS) {
        lastEmber = now;
        // Embers follow the input, including those already in flight. Click bursts stay in viewport coordinates.
        parts.push({ fraction: Math.random(), x: 0, y: 2, vx: (Math.random() - 0.5) * 0.5,
          vy: -(0.5 + Math.random() * 1.1), gravity: -0.004, life: 1, decay: 0.009 + Math.random() * 0.01,
          r: 1.8 + Math.random() * 2.4, color: hues[(Math.random() * 4) | 0] });
      }
      paint.globalCompositeOperation = 'lighter';
      let live = 0;
      for (const part of parts) {
        part.x += part.vx; part.y += part.vy; part.vy += part.gravity ?? 0.09; part.vx *= 0.985; part.life -= part.decay;
        if (part.life <= 0) continue;
        parts[live++] = part;
        paint.globalAlpha = part.life;
        paint.fillStyle = part.color;
        paint.beginPath();
        const ember = part.fraction !== undefined;
        const x = ember ? box.composer.left + 12 + part.fraction * (box.composer.width - 24) : 0;
        const y = ember ? box.composer.top : 0;
        paint.arc(x + part.x - box.left, y + part.y - box.top, part.r * (0.4 + part.life * 0.6), 0, 6.3);
        paint.fill();
      }
      parts.length = live;
      paint.globalAlpha = 1;
      paint.globalCompositeOperation = 'source-over';
      if (parts.length || busy()) raf = document.hidden ? 0 : requestAnimationFrame(frame);
      else paint.clearRect(0, 0, box.width, box.height);
    }
    const center = node => { const rect = node.getBoundingClientRect(); return [rect.left + rect.width / 2, rect.top + rect.height / 2]; };
    function onDown(event) {
      const button = event.target?.closest?.('[data-dpt-send]');
      if (button && event.button === 0) burst(...center(button), 34, 4.2);
    }
    // Sending with Enter bursts like a click; the key event is only observed, never consumed.
    function onSend(event) {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      if (!event.target?.closest?.('[data-composer-input]')) return;
      const button = document.querySelector('[data-dpt-send]');
      if (button) burst(...center(button), 34, 4.2);
    }
    const observer = new MutationObserver(() => {
      const now = busy();
      if (wasBusy && !now) {
        place();
        const rect = box?.composer;
        if (rect) {
          burst(rect.left + rect.width / 2, rect.top, 22, 3.2);
          burst(rect.left + rect.width * 0.25, rect.top, 10, 2.4);
          burst(rect.left + rect.width * 0.75, rect.top, 10, 2.4);
        }
      }
      if (now) kick();
      wasBusy = now;
    });
    // During remount the loop sleeps until the composer returns.
    const mounts = new MutationObserver(() => { if (!raf && !box && busy() && !anchor?.isConnected) kick(); });
    mounts.observe(document.body, { childList: true, subtree: true });
    const onResize = () => { if (busy()) kick(); };
    const onVisibility = () => { if (!document.hidden && (parts.length || busy())) kick(); };
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-dpt-busy'] });
    document.addEventListener('pointerdown', onDown, { capture: true, passive: true });
    document.addEventListener('keydown', onSend, { capture: true, passive: true });
    if (wasBusy) kick();
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onSend, true);
      observer.disconnect();
      mounts.disconnect();
      resize?.disconnect();
      if (raf) cancelAnimationFrame(raf);
      canvas.remove();
    };
  }

  // A read-only outline of what the effects rely on, copied from the settings page for bug reports.
  function diagnostics() {
    const count = selector => typeof document === 'undefined' ? 0 : document.querySelectorAll(selector).length;
    const current = SESSIONS.current();
    return [
      `${PLUGIN} client | effects=${getEffects()} choice=${String(effectsChoice)} appearance=${appearancePlugin() ?? '-'} ui=${uiOn()}`,
      `session=${current?.id ?? '-'} preset=${current?.preset ?? '-'} busy=${current?.busy === true} working=${SESSIONS.working.size}`,
      `host: composer=${count(COMPOSER)} input=${count('[data-composer-input]')} bubble=${count('[data-message-bubble]')} send=${count('[data-dpt-send]')}`,
      `ui: capsule=${count('.dpt-capsule')} panel=${count('.dpt-panel')} skills=${count('.dpt-skills')}`,
      `ua=${typeof navigator === 'undefined' ? '-' : navigator.userAgent}`,
    ].join('\n');
  }

  return { appearancePlugin, getEffects, getEffectsChoice, subscribeEffects, toggleEffects, watchActiveSession, diagnostics };
}
