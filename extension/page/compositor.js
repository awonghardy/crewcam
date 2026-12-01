/*
 * Compositor — draws every camera into one canvas and exposes it as a
 * MediaStreamTrack (canvas.captureStream).
 *
 *  Grid:      cols = ceil(sqrt(n)), rows = ceil(n / cols), last row centred.
 *  Spotlight: the focused person fills the top, everyone else in a bottom strip.
 *  Every video is cover-fitted (centre-cropped, never stretched).
 *  Tiles glide between layouts with a damped spring; joins grow in, leaves
 *  shrink out. Rounded corners, thin gaps, optional name pills.
 *
 * The frame loop is driven externally (CC.createTicker) so it keeps running in
 * background tabs.
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];

  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
  const SPRING = { k: 260, c: 30 };   // stiffness / damping → quick, barely-overshooting
  const KEYS = ['x', 'y', 'w', 'h', 'a'];

  // Muted mic glyph (SF Symbols "mic.slash" style), drawn with Path2D.
  const MIC_SLASH = new Path2D('M8 1.5a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 4.6 1.4M10.5 6V4A2.5 2.5 0 0 0 8 1.5M3.5 7.5a4.5 4.5 0 0 0 7.4 3.4M12.5 7.5c0 .6-.1 1.1-.3 1.6M8 12v2.5M2 2l12 12');

  class Compositor {
    constructor({ width = 1280, height = 720, fps = 30 } = {}) {
      this.W = width; this.H = height; this.fps = fps;
      this.s = width / 1280;                       // UI scale factor
      this.canvas = document.createElement('canvas');
      this.canvas.width = width; this.canvas.height = height;
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      this.tiles = new Map();                      // id → tile
      this.order = [];                             // join order (host first)
      this.mode = 'grid';
      this.pinned = null;                          // manual spotlight id
      this.speaker = null;                         // auto spotlight id
      this.showNames = true;
      this.lastT = 0;
      this.frames = 0;
      this.stream = this.canvas.captureStream(fps);
      this.track = this.stream.getVideoTracks()[0];
      this.render(performance.now());              // paint something immediately
    }

    // ---- sources -------------------------------------------------------------
    /** Add or update a participant tile. */
    upsert(id, { name, stream, videoOff, audioMuted, status } = {}) {
      let t = this.tiles.get(id);
      if (!t || t.leaving) {
        if (t) this._dispose(t);
        const video = document.createElement('video');
        video.muted = true; video.playsInline = true;
        t = { id, video, name: '', stream: null, videoOff: false, audioMuted: false, status: 'ok',
              cur: null, vel: { x: 0, y: 0, w: 0, h: 0, a: 0 }, tgt: null, leaving: false, ring: 0 };
        this.tiles.set(id, t);
        this.order = this.order.filter((x) => x !== id).concat(id);
      }
      if (name !== undefined) t.name = name;
      if (videoOff !== undefined) t.videoOff = videoOff;
      if (audioMuted !== undefined) t.audioMuted = audioMuted;
      if (status !== undefined) t.status = status;
      if (stream !== undefined && stream !== t.stream) {
        t.stream = stream;
        t.video.srcObject = stream ? new MediaStream(stream.getVideoTracks()) : null;
        if (stream) t.video.play().catch(() => {});
      }
      this._layout();
    }

    remove(id) {
      const t = this.tiles.get(id);
      if (!t || t.leaving) return;
      t.leaving = true;
      this.order = this.order.filter((x) => x !== id);
      if (this.pinned === id) this.pinned = null;
      this._layout();
    }

    setMode(mode) { this.mode = mode === 'spotlight' ? 'spotlight' : 'grid'; this._layout(); }
    setPinned(id) { this.pinned = id || null; this._layout(); }
    setSpeaker(id) { if (id !== this.speaker) { this.speaker = id; if (this.mode === 'spotlight') this._layout(); } }
    get focusId() {
      const ok = (id) => id && this.order.includes(id);
      return ok(this.pinned) ? this.pinned : ok(this.speaker) ? this.speaker : this.order[0];
    }

    // ---- layout ---------------------------------------------------------------
    _layout() {
      const ids = this.order;
      const n = ids.length;
      const { W, H, s } = this;
      const P = 8 * s, G = 8 * s;
      const rects = new Map();

      if (n === 0) {
        /* nothing */
      } else if (this.mode === 'spotlight' && n > 1) {
        const focus = this.focusId;
        const others = ids.filter((x) => x !== focus);
        const stripH = Math.round(H * 0.22);
        rects.set(focus, { x: P, y: P, w: W - 2 * P, h: H - 2 * P - G - stripH });
        const m = others.length;
        const tw = Math.min((W - 2 * P - G * (m - 1)) / m, stripH * 16 / 9);
        const total = tw * m + G * (m - 1);
        let x = (W - total) / 2;
        for (const id of others) { rects.set(id, { x, y: H - P - stripH, w: tw, h: stripH }); x += tw + G; }
      } else {
        const cols = Math.ceil(Math.sqrt(n));
        const rows = Math.ceil(n / cols);
        const tw = (W - 2 * P - G * (cols - 1)) / cols;
        const th = (H - 2 * P - G * (rows - 1)) / rows;
        ids.forEach((id, i) => {
          const r = Math.floor(i / cols), c = i % cols;
          const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;      // last row may be short
          const off = ((cols - inRow) * (tw + G)) / 2;                       // …so centre it
          rects.set(id, { x: P + off + c * (tw + G), y: P + r * (th + G), w: tw, h: th });
        });
      }

      for (const t of this.tiles.values()) {
        if (t.leaving) {
          // shrink towards the tile's own centre and fade out
          const c = t.cur || t.tgt;
          if (c) t.tgt = { x: c.x + c.w * 0.1, y: c.y + c.h * 0.1, w: c.w * 0.8, h: c.h * 0.8, a: 0 };
          continue;
        }
        const r = rects.get(t.id);
        if (!r) continue;
        t.tgt = { ...r, a: 1 };
        if (!t.cur) t.cur = { x: r.x + r.w * 0.08, y: r.y + r.h * 0.08, w: r.w * 0.84, h: r.h * 0.84, a: 0 }; // grow in
      }
    }

    _step(t, dt) {
      for (const k of KEYS) {
        const f = -SPRING.k * (t.cur[k] - t.tgt[k]) - SPRING.c * t.vel[k];
        t.vel[k] += f * dt;
        t.cur[k] += t.vel[k] * dt;
      }
      t.cur.a = CC.clamp(t.cur.a, 0, 1);
    }

    _dispose(t) {
      try { t.video.pause(); t.video.srcObject = null; } catch (_) {}
      this.tiles.delete(t.id);
    }

    // ---- drawing --------------------------------------------------------------
    render(now) {
      const dt = this.lastT ? CC.clamp((now - this.lastT) / 1000, 0, 0.05) : 1 / 30;
      this.lastT = now;
      const { ctx, W, H } = this;
      ctx.fillStyle = '#0b0b0d';
      ctx.fillRect(0, 0, W, H);

      // Leaving tiles first so the remaining ones draw on top while they slide.
      const list = [...this.tiles.values()].sort((a, b) => (b.leaving ? 1 : 0) - (a.leaving ? 1 : 0));
      for (const t of list) {
        if (!t.cur || !t.tgt) continue;
        this._step(t, dt);
        if (t.leaving && t.cur.a < 0.02) { this._dispose(t); continue; }
        // speaking ring eases in/out
        const speaking = t.id === this.speaker && this.order.length > 1 && !t.audioMuted;
        t.ring += ((speaking ? 1 : 0) - t.ring) * Math.min(1, dt * 10);
        this._drawTile(t);
      }
      if (!this.tiles.size) this._drawEmpty();
      this.frames++;
    }

    _drawTile(t) {
      const { ctx, s } = this;
      const { x, y, w, h, a } = t.cur;
      if (w < 2 || h < 2) return;
      const R = 14 * s;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, R);
      ctx.clip();

      const v = t.video;
      const hasFrame = !t.videoOff && v.readyState >= 2 && v.videoWidth > 0;
      if (hasFrame) {
        // cover-fit: scale so the video fills the tile, crop the overflow evenly
        const vw = v.videoWidth, vh = v.videoHeight;
        const scale = Math.max(w / vw, h / vh);
        const sw = w / scale, sh = h / scale;
        ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, y, w, h);
      } else {
        this._drawPlaceholder(t, x, y, w, h);
      }

      if (t.status === 'reconnecting' || t.status === 'connecting') {
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.font = `600 ${Math.max(12, 16 * s * Math.min(1, w / 400))}px ${FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(t.status === 'connecting' ? 'Connecting…' : 'Reconnecting…', x + w / 2, y + h / 2);
      }
      ctx.restore();

      if (t.ring > 0.02) {
        ctx.save();
        ctx.globalAlpha = a * t.ring;
        ctx.strokeStyle = '#30d158';
        ctx.lineWidth = 3 * s;
        ctx.beginPath();
        ctx.roundRect(x + 1.5 * s, y + 1.5 * s, w - 3 * s, h - 3 * s, R - 1.5 * s);
        ctx.stroke();
        ctx.restore();
      }
      if (this.showNames && (t.name || t.audioMuted)) this._drawLabel(t, x, y, w, h, a);
    }

    _drawPlaceholder(t, x, y, w, h) {
      const { ctx } = this;
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, '#2c2c2e'); g.addColorStop(1, '#1c1c1e');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      const r = Math.min(w, h) * 0.18;
      ctx.fillStyle = '#48484a';
      ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, r, 0, Math.PI * 2); ctx.fill();
      const initials = (t.name || '?').trim().split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
      ctx.fillStyle = '#f2f2f7';
      ctx.font = `600 ${r * 0.8}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(initials || '?', x + w / 2, y + h / 2 + r * 0.04);
    }

    _drawLabel(t, x, y, w, h, a) {
      const { ctx } = this;
      const s = this.s * CC.clamp(w / 420, 0.7, 1.15);
      const pad = 10 * s, fh = 18 * s, ph = 30 * s;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = `600 ${fh}px ${FONT}`;
      const name = t.name || '';
      const icon = t.audioMuted ? 20 * s : 0;
      const tw = Math.min(ctx.measureText(name).width, w - 6 * pad - icon);
      const pw = tw + 2 * pad + (icon ? icon + (name ? 4 * s : 0) : 0);
      const px = x + pad, py = y + h - pad - ph;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath(); ctx.roundRect(px, py, pw, ph, ph / 2); ctx.fill();
      let cx = px + pad;
      if (icon) {
        ctx.save();
        ctx.translate(cx, py + (ph - icon) / 2);
        ctx.scale(icon / 16, icon / 16);
        ctx.strokeStyle = '#ff453a'; ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.stroke(MIC_SLASH);
        ctx.restore();
        cx += icon + 4 * s;
      }
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(name, cx, py + ph / 2 + 0.5 * s, tw);
      ctx.restore();
    }

    _drawEmpty() {
      const { ctx, W, H, s } = this;
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.font = `500 ${20 * s}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('CrewCam', W / 2, H / 2);
    }

    destroy() {
      for (const t of [...this.tiles.values()]) this._dispose(t);
      this.track.stop();
    }
  }

  CC.Compositor = Compositor;
})();
