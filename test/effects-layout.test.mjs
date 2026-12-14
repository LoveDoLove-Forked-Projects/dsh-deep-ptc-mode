import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

test('busy sparks follow dock height, panel width and position without window resize (#97)', () => {
  const attributes = new Set(), frames = new Set(), observers = new Set(), arcs = [];
  let rect = { top: 500, bottom: 610, left: 100, right: 700, width: 600, height: 110 };
  let resets = 0, removed = false;
  const composer = { isConnected: true, getBoundingClientRect: () => rect };
  const paint = { clearRect() {}, setTransform() { resets++; }, beginPath() {}, fill() {}, arc(x, y) { arcs.push([x, y]); } };
  const canvas = { style: {}, setAttribute() {}, getContext: () => paint, remove() { removed = true; } };
  const events = { addEventListener() {}, removeEventListener() {} };
  const document = { ...events, body: {
    appendChild() {}, hasAttribute: key => attributes.has(key), removeAttribute: key => attributes.delete(key),
    toggleAttribute: (key, on) => on ? attributes.add(key) : attributes.delete(key),
  }, createElement: () => canvas, querySelectorAll: () => [],
  querySelector: selector => selector === '#composer' && composer.isConnected ? composer : null };
  const source = readFileSync(new URL('../src/client/effects.js', import.meta.url), 'utf8');
  const create = vm.runInNewContext(source.replace('export function createEffects', 'function createEffects') + '\ncreateEffects', {
    window: { ...events, innerWidth: 900, innerHeight: 700 }, document, clearTimeout, setTimeout,
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe() { observers.add(this.fn); }
      disconnect() { observers.delete(this.fn); }
    },
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame(fn) { frames.delete(fn); },
  });
  const tick = now => {
    arcs.length = 0;
    for (const fn of [...frames]) { frames.delete(fn); fn(now); }
  };
  const effects = create({ COMPOSER: '#composer', SESSIONS: { subs: new Set(), current: () => ({ preset: 'deep-ptc', busy: true }) } });
  const dispose = effects.watchActiveSession();
  tick(60);
  assert.equal(canvas.style.transform, 'translate(52px,260px)');
  rect = { top: 420, bottom: 610, left: 60, right: 460, width: 400, height: 190 };
  tick(120);
  assert.equal(canvas.style.transform, 'translate(12px,180px)');
  assert.equal(canvas.width, 496);
  assert.equal(arcs.length, 2);
  for (const [x, y] of arcs) assert.ok(x > 48 && x < 448 && y > 238 && y < 243);
  rect = { ...rect, top: 400, bottom: 590 };
  tick(180);
  assert.equal(canvas.style.transform, 'translate(12px,160px)');
  assert.equal(resets, 2, 'moving alone preserves the bitmap');
  composer.isConnected = false;
  tick(240);
  assert.equal(frames.size, 0);
  composer.isConnected = true;
  for (const observer of observers) observer([]);
  tick(300);
  assert.equal(arcs.length, 1);
  dispose();
  assert.equal(frames.size, 0);
  assert.equal(observers.size, 0);
  assert.ok(removed);
});
