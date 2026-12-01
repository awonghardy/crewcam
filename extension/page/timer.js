/*
 * Background-proof ticker.
 *
 * requestAnimationFrame stops completely in background tabs and setTimeout is
 * throttled to ≥1 s, which would freeze the video Ome.tv sends the moment you
 * switch tabs. Timers inside a dedicated Web Worker are not throttled, so the
 * worker just posts "tick" messages and the main thread draws a frame on each.
 *
 * The worker is created from a Blob URL. If a page's CSP forbids blob: workers
 * we fall back to an audio-clock timer: a silent ConstantSourceNode scheduled
 * on the AudioContext clock, whose `ended` events keep firing in the
 * background because audio rendering is never throttled.
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];

  const WORKER_SRC = `
    let id = null;
    onmessage = (e) => {
      if (id) clearInterval(id);
      id = e.data > 0 ? setInterval(() => postMessage(performance.now()), e.data) : null;
    };`;

  function workerTicker(intervalMs, onTick) {
    const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = () => onTick(performance.now());
    w.postMessage(intervalMs);
    return { kind: 'worker', worker: w, stop() { w.postMessage(0); w.terminate(); } };
  }

  function audioClockTicker(intervalMs, onTick, audioCtx) {
    const ctx = audioCtx || new AudioContext();
    let stopped = false;
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    const schedule = () => {
      if (stopped) return;
      const src = ctx.createConstantSource();
      src.connect(sink);
      src.onended = () => { src.disconnect(); onTick(performance.now()); schedule(); };
      const t = ctx.currentTime;
      src.start(t);
      src.stop(t + intervalMs / 1000);
    };
    schedule();
    // A suspended AudioContext (no click on the page yet) has a frozen clock.
    // Until it runs, tick from a plain interval (fine while the tab is visible).
    const backup = setInterval(() => { if (ctx.state !== 'running') onTick(performance.now()); }, intervalMs);
    return { kind: 'audio-clock', stop() { stopped = true; clearInterval(backup); sink.disconnect(); } };
  }

  /**
   * createTicker(intervalMs, onTick, audioCtx?) → { kind, stop() }
   * Starts with a Worker; if it can't be built or errors (CSP), swaps to the
   * audio clock transparently.
   */
  CC.createTicker = function createTicker(intervalMs, onTick, audioCtx) {
    let impl;
    const handle = {
      get kind() { return impl && impl.kind; },
      stop() { impl && impl.stop(); }
    };
    const fallback = (why) => {
      CC.warn('Worker timer unavailable (' + why + '), using audio-clock timer');
      try { impl && impl.stop(); } catch (_) {}
      impl = audioClockTicker(intervalMs, onTick, audioCtx);
    };
    try {
      impl = workerTicker(intervalMs, onTick);
      impl.worker.onerror = (e) => { e.preventDefault && e.preventDefault(); fallback('worker error'); };
    } catch (e) {
      fallback(e.name || 'blocked');
    }
    return handle;
  };
})();
