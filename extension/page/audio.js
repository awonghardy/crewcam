/*
 * AudioHub — every microphone in one Web Audio graph.
 *
 *            ┌──────────► omeMix   (everyone)            → the track Ome.tv sends
 *  mic(p) ─► gain(p) ─┬─► bus(g) for every guest g ≠ p   → that guest's return audio
 *            │        └─► monitor (guests only)          → host's speakers
 *            └► analyser(p)                              → active-speaker detection
 *  stranger ─► strangerGain ─► bus(g) for every guest g
 *
 * "Mix-minus": a guest's bus contains the stranger and every participant
 * except that guest, so nobody hears themselves echoed back.
 *
 * The host already hears the stranger through Ome.tv's own <video>, so the
 * stranger is not sent to the monitor.
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];

  class AudioHub {
    constructor() {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.omeMix = this.ctx.createMediaStreamDestination();
      this.monitor = this.ctx.createGain();
      this.monitor.connect(this.ctx.destination);
      this.parts = new Map();   // id → { src, gain, analyser, buf, keepAlive, muted, db }
      this.buses = new Map();   // guestId → MediaStreamAudioDestinationNode
      this.stranger = null;     // { src, gain, keepAlive }
      // Keep the mix alive even when nobody is connected (silent constant).
      const silent = this.ctx.createConstantSource();
      const z = this.ctx.createGain(); z.gain.value = 0;
      silent.connect(z).connect(this.omeMix); silent.start();
    }

    get omeTrack() { return this.omeMix.stream.getAudioTracks()[0]; }
    get suspended() { return this.ctx.state !== 'running'; }
    resume() { return this.ctx.state === 'suspended' ? this.ctx.resume() : Promise.resolve(); }

    /*
     * Chrome quirk: a REMOTE WebRTC stream fed into Web Audio is silent unless
     * the stream is also attached to a (muted) media element. This keeps it alive.
     */
    _keepAlive(stream) {
      const el = new Audio();
      el.muted = true;
      el.srcObject = stream;
      el.play().catch(() => {});
      return el;
    }

    /** Add/replace a participant's mic. `local` = the host (not monitored). */
    addParticipant(id, stream, { local = false } = {}) {
      this.removeParticipant(id);
      const track = stream && stream.getAudioTracks()[0];
      if (!track) return;
      const ms = new MediaStream([track]);
      const p = {
        src: this.ctx.createMediaStreamSource(ms),
        gain: this.ctx.createGain(),
        analyser: this.ctx.createAnalyser(),
        keepAlive: local ? null : this._keepAlive(ms),
        muted: false, local, db: -100
      };
      p.analyser.fftSize = 512;
      p.buf = new Float32Array(p.analyser.fftSize);
      p.src.connect(p.gain);
      p.gain.connect(p.analyser);
      p.gain.connect(this.omeMix);
      if (!local) p.gain.connect(this.monitor);
      for (const [gid, bus] of this.buses) if (gid !== id) p.gain.connect(bus);
      this.parts.set(id, p);
      this.setMuted(id, this._mutedWanted?.get(id) || false);
    }

    removeParticipant(id) {
      const p = this.parts.get(id);
      if (!p) return;
      try { p.src.disconnect(); p.gain.disconnect(); } catch (_) {}
      if (p.keepAlive) { p.keepAlive.srcObject = null; }
      this.parts.delete(id);
    }

    setMuted(id, muted) {
      (this._mutedWanted ||= new Map()).set(id, muted);
      const p = this.parts.get(id);
      if (!p) return;
      p.muted = muted;
      p.gain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.015);
    }

    /** A mix-minus bus for one guest. Returns its MediaStreamTrack. */
    addBus(guestId) {
      if (this.buses.has(guestId)) return this.buses.get(guestId).stream.getAudioTracks()[0];
      const bus = this.ctx.createMediaStreamDestination();
      for (const [id, p] of this.parts) if (id !== guestId) p.gain.connect(bus);
      if (this.stranger) this.stranger.gain.connect(bus);
      this.buses.set(guestId, bus);
      return bus.stream.getAudioTracks()[0];
    }

    removeBus(guestId) {
      const bus = this.buses.get(guestId);
      if (!bus) return;
      for (const p of this.parts.values()) { try { p.gain.disconnect(bus); } catch (_) {} }
      if (this.stranger) { try { this.stranger.gain.disconnect(bus); } catch (_) {} }
      bus.stream.getTracks().forEach((t) => t.stop());
      this.buses.delete(guestId);
      this._mutedWanted?.delete(guestId);
    }

    /** The stranger's audio track (or null when there is no stranger). */
    setStranger(track) {
      if (this.stranger && this.stranger.track === track) return;
      if (this.stranger) {
        try { this.stranger.src.disconnect(); this.stranger.gain.disconnect(); } catch (_) {}
        this.stranger.keepAlive.srcObject = null;
        this.stranger = null;
      }
      if (!track) return;
      const ms = new MediaStream([track]);
      const st = { track, src: this.ctx.createMediaStreamSource(ms), gain: this.ctx.createGain(), keepAlive: this._keepAlive(ms) };
      st.src.connect(st.gain);
      for (const bus of this.buses.values()) st.gain.connect(bus);
      this.stranger = st;
    }

    /** Current level of every participant in dBFS (post-mute). */
    levels() {
      const out = new Map();
      for (const [id, p] of this.parts) {
        p.analyser.getFloatTimeDomainData(p.buf);
        let sum = 0;
        for (let i = 0; i < p.buf.length; i++) sum += p.buf[i] * p.buf[i];
        const db = 10 * Math.log10(sum / p.buf.length + 1e-12);
        out.set(id, db);
      }
      return out;
    }

    close() {
      for (const id of [...this.parts.keys()]) this.removeParticipant(id);
      for (const id of [...this.buses.keys()]) this.removeBus(id);
      this.setStranger(null);
      this.omeMix.stream.getTracks().forEach((t) => t.stop());
      this.ctx.close().catch(() => {});
    }
  }

  /**
   * Active-speaker picker: smoothed levels + ~800 ms hysteresis, so the
   * spotlight doesn't flicker on every cough.
   */
  class SpeakerDetector {
    constructor({ holdMs = 800, floorDb = -50, marginDb = 4 } = {}) {
      Object.assign(this, { holdMs, floorDb, marginDb });
      this.smooth = new Map();
      this.current = null;
      this.candidate = null;
      this.since = 0;
    }
    update(levels, now) {
      for (const [id, db] of levels) {
        const prev = this.smooth.get(id) ?? -100;
        // fast attack, slow release
        this.smooth.set(id, db > prev ? prev * 0.5 + db * 0.5 : prev * 0.85 + db * 0.15);
      }
      for (const id of [...this.smooth.keys()]) if (!levels.has(id)) this.smooth.delete(id);
      let loud = null, best = this.floorDb;
      for (const [id, db] of this.smooth) if (db > best) { best = db; loud = id; }
      const curDb = this.smooth.get(this.current) ?? -100;
      if (!loud || loud === this.current || best < curDb + this.marginDb) { this.candidate = null; return this.current; }
      if (this.candidate !== loud) { this.candidate = loud; this.since = now; }
      else if (now - this.since >= this.holdMs) { this.current = loud; this.candidate = null; }
      if (this.current && !this.smooth.has(this.current)) this.current = null;
      return this.current;
    }
  }

  CC.AudioHub = AudioHub;
  CC.SpeakerDetector = SpeakerDetector;
})();
