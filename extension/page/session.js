/*
 * CrewSession — the hub of the star.
 *
 *   host camera ─┐                       ┌─► canvas grid ─► Ome.tv video (via hijack)
 *   guest cams ──┼─► Compositor/AudioHub ┤
 *   guest mics ──┘                       └─► mixed mics  ─► Ome.tv audio
 *
 * Per guest, one RTCPeerConnection (made with the REAL constructor) with three
 * fixed transceivers, negotiated once. Afterwards everything is replaceTrack(),
 * so pressing "Next" on Ome.tv never renegotiates with guests:
 *
 *   #0 audio  sendrecv   host → guest: mix-minus     guest → host: mic
 *   #1 video  sendrecv   host → guest: grid preview  guest → host: camera
 *   #2 video  sendonly   host → guest: the stranger
 *
 * Signalling (SDP/ICE) and the JSON control protocol travel over the PeerJS
 * DataConnection, which lives in the isolated world (content/signal.js).
 * The host is always the offerer, so there is never offer/answer glare.
 *
 * Control protocol (JSON, field `t` = type):
 *   guest → host  hello{name,clientId} · mute{id,kind,muted} (self) · sdp · ice · bye
 *   host → guest  welcome{id} · roster{…} · mute{id,kind,muted,by} · kick{id}
 *                 layout{mode} · spotlight{id} · constraints{w,h,fps} · sdp · ice
 *                 full{max} · bye
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];
  const cfg = CC.cfg;

  const cleanName = (n, fallback = 'Guest') =>
    String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24) || fallback;
  const desc = (d) => d && { type: d.type, sdp: d.sdp };

  class CrewSession extends CC.Emitter {
    constructor(prefs) {
      super();
      this.prefs = { ...prefs };
      this.phase = 'idle';          // idle → starting → live → stopping → idle
      this.signal = 'offline';      // offline | connecting | online | reconnecting | error
      this.error = null;
      this.guests = new Map();      // guestId → guest
      this.byPeer = new Map();      // PeerJS peer id → guestId
      this.kicked = new Set();      // clientIds kicked this session
      this.hostMuted = { audio: false, video: false };
      this.pinned = null;
      this.speaker = null;
      this.stranger = null;
      this.tier = null;
      this._off = [];
      this._seq = 0;
      this._tickN = 0;
    }

    // ---- lifecycle ------------------------------------------------------------
    async start() {
      this.phase = 'starting'; this._changed();
      try {
        this.hostStream = await this._openHostMedia();
        this.audio = new CC.AudioHub();
        this.comp = new CC.Compositor(cfg.output);
        this.comp.setMode(this.prefs.layout);
        this.comp.showNames = this.prefs.showNames !== false;
        this.detector = new CC.SpeakerDetector({ holdMs: 800 });
        this.comp.upsert('host', { name: cleanName(this.prefs.hostName, 'Host'), stream: this.hostStream });
        this.audio.addParticipant('host', this.hostStream, { local: true });
        this._resumeAudioOnGesture();

        this.ticker = CC.createTicker(1000 / cfg.output.fps, (now) => this._tick(now), this.audio.ctx);

        this._off.push(CC.hijack.on('stranger', (s) => this._onStranger(s)));
        this._onStranger(CC.hijack.getStranger());
        await CC.hijack.activate(this);

        this._off.push(
          CC.bridge.on('sig-data', ({ peer, msg }) => this._onMessage(peer, msg)),
          CC.bridge.on('sig-close', ({ peer }) => this._onConnClosed(peer)),
          CC.bridge.on('sig-status', ({ status, error }) => { this.signal = status; if (error) this.error = error; this._changed(); })
        );
        this.phase = 'live'; this._changed();
        this._updateQuality(true);
        this._openRoom(); // in the background: the composite works even while signalling retries
      } catch (e) {
        CC.warn('start failed', e);
        this.error = String(e && e.message || e);
        if (this.phase === 'starting') { await this.stop(); this.error = String(e && e.message || e); this._changed(); throw e; }
      }
    }

    async _openHostMedia() {
      const v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      const a = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      try { return await CC.realGUM({ video: v, audio: a }); } catch (e1) {
        CC.warn('camera+mic failed, trying separately', e1);
        const s = new MediaStream();
        try { (await CC.realGUM({ video: v })).getTracks().forEach((t) => s.addTrack(t)); } catch (_) {}
        try { (await CC.realGUM({ audio: a })).getTracks().forEach((t) => s.addTrack(t)); } catch (_) {}
        if (e1 && e1.name === 'NotAllowedError' && !s.getTracks().length) throw new Error('Camera/microphone permission denied');
        // No camera/mic found: carry on, you'll appear as your initials.
        if (!s.getVideoTracks().length) CC.warn('no camera found, host tile shows initials');
        return s;
      }
    }

    /** Register our PeerJS id. A reloaded tab can find its old id still taken for a few seconds. */
    async _openRoom() {
      this.signal = 'connecting'; this._changed();
      for (let attempt = 0; this.phase === 'live'; attempt++) {
        try {
          await CC.bridge.request('sig-start', { id: this.prefs.roomId, peer: cfg.peer, iceServers: cfg.iceServers() }, 30000);
          this.signal = 'online'; this.error = null; this._changed();
          return;
        } catch (e) {
          const msg = String(e.message || e);
          this.signal = 'error';
          this.error = msg === 'unavailable-id' ? 'Room code still in use, retrying…' : 'Signalling: ' + msg;
          this._changed();
          if (attempt >= 20) return;
          await CC.sleep(msg === 'unavailable-id' ? 3000 : Math.min(15000, 2000 * (attempt + 1)));
        }
      }
    }

    /** sayBye=false (tab reload/close): guests aren't told, so they keep retrying and rejoin automatically. */
    async stop({ sayBye = true } = {}) {
      if (this.phase === 'idle' || this.phase === 'stopping') return;
      this.phase = 'stopping'; this._changed();
      if (sayBye) {
        for (const g of this.guests.values()) this._send(g, { t: 'bye' });
        await CC.sleep(150);
      }
      for (const g of [...this.guests.values()]) this._removeGuest(g, true);
      CC.bridge.request('sig-stop').catch(() => {});
      this._off.forEach((f) => f()); this._off = [];
      try { await CC.hijack.deactivate(); } catch (e) { CC.warn(e); }
      this.ticker && this.ticker.stop();
      this.comp && this.comp.destroy();
      this.audio && this.audio.close();
      this.hostStream && this.hostStream.getTracks().forEach((t) => t.stop());
      this._gestureOff && this._gestureOff();
      this.phase = 'idle'; this.signal = 'offline';
      this._changed();
    }

    _resumeAudioOnGesture() {
      const kick = () => this.audio && this.audio.resume().then(() => this._changed());
      kick();
      const evs = ['pointerdown', 'keydown', 'touchstart'];
      evs.forEach((e) => window.addEventListener(e, kick, true));
      this._gestureOff = () => evs.forEach((e) => window.removeEventListener(e, kick, true));
    }

    /** Called by the hijack for every getUserMedia / replaceTrack it serves. */
    makeTrack(kind) {
      if (this.phase !== 'live' && this.phase !== 'starting') return null;
      return (kind === 'video' ? this.comp.track : this.audio.omeTrack).clone();
    }

    // ---- frame loop -----------------------------------------------------------
    _tick(now) {
      if (!this.comp) return;
      this.comp.render(now);
      if (++this._tickN % 3 === 0) {                    // ~10×/s speaker detection
        const spk = this.detector.update(this.audio.levels(), now);
        if (spk !== this.speaker) {
          this.speaker = spk;
          this.comp.setSpeaker(spk);
          this._changed();
        }
      }
      if (this._tickN % 30 === 0 && this.audio.suspended !== this._lastSusp) {
        this._lastSusp = this.audio.suspended; this._changed();
      }
    }

    // ---- the stranger ---------------------------------------------------------
    _onStranger(s) {
      this.stranger = s;
      this.audio && this.audio.setStranger((s && s.audio) || null);
      for (const g of this.guests.values()) this._setStrangerTrack(g);
      this._broadcastRoster();
      this._changed();
    }
    _setStrangerTrack(g) {
      const tx = g.tx && g.tx.stranger;
      if (!tx || g.pc.signalingState === 'closed') return;
      CC.realReplaceTrack(tx.sender, (this.stranger && this.stranger.video) || null).catch((e) => CC.warn(e));
    }

    // ---- guests ---------------------------------------------------------------
    _send(g, msg) { if (g && g.peer) CC.bridge.send('sig-send', { peer: g.peer, msg }); }
    _sendPeer(peer, msg) { CC.bridge.send('sig-send', { peer, msg }); }

    _onMessage(peer, msg) {
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      if (msg.t === 'hello') return this._onHello(peer, msg);
      const g = this.guests.get(this.byPeer.get(peer));
      if (!g || g.peer !== peer) return;
      switch (msg.t) {
        case 'sdp':
          if (msg.description && msg.description.type === 'answer' && g.pc) {
            g.pc.setRemoteDescription(msg.description).catch((e) => CC.warn('answer', e));
          }
          break;
        case 'ice':
          if (g.pc && msg.candidate) g.pc.addIceCandidate(msg.candidate).catch(() => {});
          break;
        case 'mute':                                     // a guest reporting their own toggle
          if (msg.kind === 'audio' || msg.kind === 'video') {
            g.selfMuted[msg.kind] = !!msg.muted;
            this._applyGuestMute(g);
          }
          break;
        case 'bye':
          this._removeGuest(g);
          break;
      }
    }

    _onHello(peer, msg) {
      if (this.phase !== 'live') return;
      const clientId = String(msg.clientId || peer).slice(0, 64);
      if (this.kicked.has(clientId)) {
        this._sendPeer(peer, { t: 'kick', id: null });
        setTimeout(() => CC.bridge.send('sig-close', { peer }), 500);
        return;
      }
      let g = [...this.guests.values()].find((x) => x.clientId === clientId);
      if (g) {                                           // a reconnect: keep tile + mix-minus bus
        CC.log('guest reconnected', g.name);
        if (g.peer && g.peer !== peer) { this.byPeer.delete(g.peer); CC.bridge.send('sig-close', { peer: g.peer }); }
        clearTimeout(g.grace);
        this._closePc(g);
      } else {
        if (1 + this.guests.size >= this.prefs.maxPeople) {
          this._sendPeer(peer, { t: 'full', max: this.prefs.maxPeople });
          setTimeout(() => CC.bridge.send('sig-close', { peer }), 800);
          return;
        }
        g = {
          id: 'g' + (++this._seq), clientId, name: '', peer: null, pc: null, tx: null, state: 'connecting',
          selfMuted: { audio: !!msg.audioMuted, video: !!msg.videoMuted }, hostMuted: { audio: false, video: false },
          stream: null, gridTrack: null, joinedAt: Date.now()
        };
        this.guests.set(g.id, g);
        g.busTrack = this.audio.addBus(g.id);
        CC.log('guest joined', cleanName(msg.name));
      }
      g.peer = peer;
      g.name = cleanName(msg.name);
      g.state = 'connecting';
      this.byPeer.set(peer, g.id);
      this.comp.upsert(g.id, { name: g.name, status: 'connecting' });
      this._applyGuestMute(g);
      this._send(g, { t: 'welcome', id: g.id, room: this.prefs.roomId, max: this.prefs.maxPeople });
      this._createPc(g);
      this._updateQuality();
      this._broadcastRoster();
      this._changed();
    }

    _createPc(g) {
      const pc = new CC.RealPC({ iceServers: cfg.iceServers() });
      g.pc = pc;
      g.gridTrack = this.comp.track.clone();
      g.tx = {
        audio: pc.addTransceiver(g.busTrack, { direction: 'sendrecv' }),
        grid: pc.addTransceiver(g.gridTrack, {
          direction: 'sendrecv',
          // the group preview is a small overlay on the guest's screen → half res
          sendEncodings: [{ maxBitrate: 600_000, scaleResolutionDownBy: 2, maxFramerate: 20 }]
        }),
        stranger: pc.addTransceiver((this.stranger && this.stranger.video) || 'video', {
          direction: 'sendonly', sendEncodings: [{ maxBitrate: 1_500_000 }]
        })
      };
      pc.onicecandidate = (e) => { if (e.candidate && pc === g.pc) this._send(g, { t: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onnegotiationneeded = () => this._negotiate(g, pc);
      pc.ontrack = (e) => {
        if (pc !== g.pc) return;
        if (e.transceiver === g.tx.audio) g.mic = e.track;
        if (e.transceiver === g.tx.grid) g.cam = e.track;
        g.stream = new MediaStream([g.cam, g.mic].filter(Boolean));
        this.comp.upsert(g.id, { stream: g.stream });
        if (e.track.kind === 'audio') this.audio.addParticipant(g.id, g.stream);
      };
      pc.onconnectionstatechange = () => {
        if (pc !== g.pc) return;
        const st = pc.connectionState;
        if (st === 'connected') {
          clearTimeout(g.iceTimer);
          g.state = 'connected';
          this.comp.upsert(g.id, { status: 'ok' });
        } else if (st === 'disconnected' || st === 'failed') {
          g.state = 'reconnecting';
          this.comp.upsert(g.id, { status: 'reconnecting' });
          clearTimeout(g.iceTimer);
          // 'disconnected' often heals by itself; if not, restart ICE.
          g.iceTimer = setTimeout(() => { if (pc === g.pc && pc.connectionState !== 'connected') pc.restartIce(); },
            st === 'failed' ? 0 : 4000);
        }
        this._broadcastRoster();
        this._changed();
      };
    }

    async _negotiate(g, pc) {
      if (pc !== g.pc || pc.signalingState === 'closed') return;
      try {
        await pc.setLocalDescription();
        this._send(g, {
          t: 'sdp', description: desc(pc.localDescription),
          mids: { audio: g.tx.audio.mid, grid: g.tx.grid.mid, stranger: g.tx.stranger.mid }
        });
      } catch (e) { CC.warn('negotiate', e); }
    }

    _closePc(g) {
      clearTimeout(g.iceTimer);
      if (g.pc) { try { g.pc.close(); } catch (_) {} }
      if (g.gridTrack) g.gridTrack.stop();
      g.pc = null; g.tx = null; g.gridTrack = null; g.mic = null; g.cam = null;
    }

    _onConnClosed(peer) {
      const g = this.guests.get(this.byPeer.get(peer));
      this.byPeer.delete(peer);
      if (!g || g.peer !== peer) return;
      // Dropped without "bye": keep the tile for a grace period so a reconnect is seamless.
      g.peer = null;
      g.state = 'reconnecting';
      this.comp.upsert(g.id, { status: 'reconnecting' });
      clearTimeout(g.grace);
      g.grace = setTimeout(() => this._removeGuest(g), cfg.reconnectGraceMs || 20000);
      this._broadcastRoster();
      this._changed();
    }

    _removeGuest(g, quiet) {
      if (!this.guests.has(g.id)) return;
      CC.log('guest left', g.name);
      clearTimeout(g.grace);
      this.guests.delete(g.id);
      if (g.peer) { this.byPeer.delete(g.peer); CC.bridge.send('sig-close', { peer: g.peer }); }
      this._closePc(g);
      this.audio.removeParticipant(g.id);
      this.audio.removeBus(g.id);
      this.comp.remove(g.id);
      if (this.pinned === g.id) this.setSpotlight(null);
      if (!quiet) { this._updateQuality(); this._broadcastRoster(); }
      this._changed();
    }

    _applyGuestMute(g) {
      this.audio.setMuted(g.id, g.hostMuted.audio);
      this.comp.upsert(g.id, {
        audioMuted: g.selfMuted.audio || g.hostMuted.audio,
        videoOff: g.selfMuted.video || g.hostMuted.video
      });
    }

    // ---- host controls (popup / panel) ------------------------------------
    mute(id, kind, muted) {
      if (kind !== 'audio' && kind !== 'video') return;
      if (id === 'host') {
        this.hostMuted[kind] = muted;
        if (kind === 'audio') this.audio.setMuted('host', muted);
        this.comp.upsert('host', { audioMuted: this.hostMuted.audio, videoOff: this.hostMuted.video });
      } else {
        const g = this.guests.get(id);
        if (!g) return;
        g.hostMuted[kind] = muted;
        this._applyGuestMute(g);
        this._send(g, { t: 'mute', id, kind, muted, by: 'host' });
      }
      this._broadcastRoster();
      this._changed();
    }

    kick(id) {
      const g = this.guests.get(id);
      if (!g) return;
      this.kicked.add(g.clientId);
      this._send(g, { t: 'kick', id });
      setTimeout(() => this._removeGuest(g), 300);
    }

    setLayout(mode) {
      this.prefs.layout = mode === 'spotlight' ? 'spotlight' : 'grid';
      this.comp.setMode(this.prefs.layout);
      this._broadcast({ t: 'layout', mode: this.prefs.layout });
      this._changed();
    }

    setSpotlight(id) {
      this.pinned = id && (id === 'host' || this.guests.has(id)) ? id : null;
      this.comp.setPinned(this.pinned);
      this._broadcast({ t: 'spotlight', id: this.pinned });
      this._changed();
    }

    setHostName(name) { this.prefs.hostName = name; this.comp.upsert('host', { name: cleanName(name, 'Host') }); this._broadcastRoster(); this._changed(); }
    setShowNames(v) { this.prefs.showNames = !!v; this.comp.showNames = !!v; this._changed(); }
    setMaxPeople(n) { this.prefs.maxPeople = CC.clamp(n | 0, 2, 6); this._broadcastRoster(); this._changed(); }

    // ---- adaptive guest quality -----------------------------------------------
    _updateQuality(force) {
      const n = 1 + this.guests.size;
      const tier = [...cfg.guestQuality].filter((q) => q.minPeople <= n).pop() || cfg.guestQuality[0];
      const changed = !this.tier || tier.w !== this.tier.w || tier.fps !== this.tier.fps;
      this.tier = tier;
      const msg = { t: 'constraints', w: tier.w, h: tier.h, fps: tier.fps };
      // always tell every guest (a new guest needs it even if the tier didn't change)
      this._broadcast(msg);
      if (changed || force) {
        const v = this.hostStream && this.hostStream.getVideoTracks()[0];
        if (v) v.applyConstraints({ width: { ideal: Math.max(640, tier.w) }, height: { ideal: Math.max(360, tier.h) }, frameRate: { ideal: Math.max(20, tier.fps) } }).catch(() => {});
      }
    }

    // ---- roster / state -------------------------------------------------------
    participants() {
      const list = [{
        id: 'host', name: cleanName(this.prefs.hostName, 'Host'), host: true, state: 'connected',
        audioMuted: this.hostMuted.audio, videoMuted: this.hostMuted.video
      }];
      for (const g of this.guests.values()) {
        list.push({
          id: g.id, name: g.name, host: false, state: g.state,
          audioMuted: g.selfMuted.audio || g.hostMuted.audio, videoMuted: g.selfMuted.video || g.hostMuted.video,
          hostMuted: { ...g.hostMuted }
        });
      }
      return list;
    }

    _broadcast(msg) { for (const g of this.guests.values()) this._send(g, msg); }

    _broadcastRoster() {
      if (!this.guests.size) return;
      const base = {
        t: 'roster', participants: this.participants().map(({ hostMuted, ...p }) => p),
        layout: this.prefs.layout, spotlight: this.pinned, max: this.prefs.maxPeople,
        strangerPresent: !!(this.stranger && this.stranger.video)
      };
      for (const g of this.guests.values()) this._send(g, { ...base, you: g.id });
    }

    getState() {
      const active = this.phase === 'live' || this.phase === 'starting';
      return {
        phase: this.phase, active, signal: this.signal, error: this.error,
        roomId: this.prefs.roomId,
        participants: active ? this.participants() : [],
        layout: this.prefs.layout, pinned: this.pinned, speaker: this.speaker,
        maxPeople: this.prefs.maxPeople, showNames: this.prefs.showNames !== false,
        strangerPresent: !!(this.stranger && (this.stranger.video || this.stranger.audio)),
        audioSuspended: !!(this.audio && this.audio.suspended),
        timer: this.ticker && this.ticker.kind,
        quality: this.tier
      };
    }

    /** Coalesce many changes in one tick into one 'change' event. */
    _changed() {
      if (this._chg) return;
      this._chg = true;
      queueMicrotask(() => { this._chg = false; this.emit('change', this.getState()); });
    }
  }

  CC.CrewSession = CrewSession;
})();
