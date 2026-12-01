/*
 * The page hooks. Runs at document_start in the MAIN world, before any Ome.tv
 * script, so Ome.tv only ever sees our patched versions.
 *
 *  1. navigator.mediaDevices.getUserMedia
 *       inactive → passes straight through to the real camera/mic
 *       active   → returns a NEW MediaStream of freshly CLONED composite tracks
 *                  (grid video + mixed audio) on every call. Ome.tv stops its
 *                  tracks on every "Next", so each call must get its own clones;
 *                  stopping a clone never affects the composite source.
 *
 *  2. RTCPeerConnection
 *       Subclassed so we see every connection Ome.tv makes. When a crew session
 *       starts or stops mid-chat we walk every RTCRtpSender and replaceTrack()
 *       it, so the stranger switches feeds without any renegotiation.
 *       addTrack/addTransceiver/replaceTrack are guarded so a stale real track
 *       can't sneak in while a session is active.
 *
 *  3. The stranger's incoming tracks (the 'track' event) are captured and
 *     announced so the session can forward them to every guest.
 *
 * CrewCam's own connections use CC.RealPC (the untouched constructor) and are
 * therefore invisible to all of this.
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];
  if (!CC || CC.hijack) return;
  if (!window.RTCPeerConnection || !navigator.mediaDevices) { CC.warn('WebRTC unavailable here'); return; }

  // ---- keep the originals -------------------------------------------------
  const MDproto = MediaDevices.prototype;
  const realGUM = MDproto.getUserMedia;
  const RealPC = window.RTCPeerConnection;
  const realReplaceTrack = RTCRtpSender.prototype.replaceTrack;

  CC.realGUM = (c) => realGUM.call(navigator.mediaDevices, c);
  CC.RealPC = RealPC;
  CC.realReplaceTrack = (sender, track) => realReplaceTrack.call(sender, track);

  const hijack = (CC.hijack = new CC.Emitter());

  let provider = null;                   // the active crew session (or null)
  const crewTracks = new WeakSet();      // clones we handed out
  const pcs = new Set();                 // WeakRef<RTCPeerConnection> made by the page
  const handed = new Set();              // WeakRef<MediaStream> returned to the page
  const swapped = new WeakMap();         // stream → original real tracks we swapped out
  let lastConstraints = { video: true, audio: true };
  let stranger = { pc: null, video: null, audio: null };
  const stats = { gumCalls: 0, gumCrew: 0, pcsSeen: 0, replaced: 0 };
  hijack.stats = stats;

  const live = (set) => {
    const out = [];
    for (const ref of set) { const v = ref.deref(); v ? out.push(v) : set.delete(ref); }
    return out;
  };
  const isLive = (t) => t && t.readyState === 'live';

  /** A fresh clone of the composite track of `kind`, remembered as ours. */
  function makeCrewTrack(kind) {
    const t = provider && provider.makeTrack(kind);
    if (t) crewTracks.add(t);
    return t || null;
  }
  hijack.isCrewTrack = (t) => !!t && crewTracks.has(t);

  /** While active, swap a page-supplied real track for a composite clone. */
  function substitute(track) {
    if (!provider || !track || crewTracks.has(track)) return track;
    if (track.kind !== 'audio' && track.kind !== 'video') return track;
    return makeCrewTrack(track.kind) || track;
  }

  // ---- 1. getUserMedia ----------------------------------------------------
  const patchedGUM = {
    getUserMedia(constraints) {
      stats.gumCalls++;
      if (constraints) lastConstraints = constraints;
      if (provider) {
        stats.gumCrew++;
        const tracks = [];
        if (constraints && constraints.video) tracks.push(makeCrewTrack('video'));
        if (constraints && constraints.audio) tracks.push(makeCrewTrack('audio'));
        if (!tracks.length || tracks.includes(null)) {
          return Promise.reject(new TypeError("getUserMedia: at least one of 'audio' and 'video' must be requested"));
        }
        const s = new MediaStream(tracks);
        handed.add(new WeakRef(s));
        CC.log('getUserMedia → crew composite', tracks.map((t) => t.kind).join('+'));
        return Promise.resolve(s);
      }
      return realGUM.call(this, constraints).then((s) => {
        handed.add(new WeakRef(s));
        return s;
      });
    }
  }.getUserMedia;
  Object.defineProperty(MDproto, 'getUserMedia', {
    value: patchedGUM, writable: true, configurable: true, enumerable: true
  });

  // Legacy callback APIs, routed through the patched promise version.
  ['getUserMedia', 'webkitGetUserMedia'].forEach((name) => {
    if (typeof navigator[name] !== 'function') return;
    navigator[name] = function (c, ok, fail) {
      navigator.mediaDevices.getUserMedia(c).then(ok, fail);
    };
  });

  // ---- 2. RTCPeerConnection -------------------------------------------------
  function setStrangerTrack(pc, track) {
    if (stranger.pc !== pc) stranger = { pc, video: null, audio: null };
    stranger[track.kind] = track;
    track.addEventListener('ended', () => {
      if (stranger[track.kind] === track) { stranger[track.kind] = null; announce(); }
    });
    announce();
  }
  function clearStranger(pc) {
    if (stranger.pc !== pc) return;
    stranger = { pc: null, video: null, audio: null };
    announce();
  }
  function announce() {
    const s = stranger.video || stranger.audio ? { video: stranger.video, audio: stranger.audio } : null;
    hijack.emit('stranger', s);
  }
  hijack.getStranger = () => (stranger.video || stranger.audio ? { video: stranger.video, audio: stranger.audio } : null);

  function adopt(pc) {
    stats.pcsSeen++;
    pcs.add(new WeakRef(pc));
    pc.addEventListener('track', (e) => setStrangerTrack(pc, e.track));
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') clearStranger(pc);
    });
  }

  // `class RTCPeerConnection` keeps .name; prototype chain keeps instanceof working.
  const PatchedPC = class RTCPeerConnection extends RealPC {
    constructor(...args) { super(...args); adopt(this); }
    addTrack(track, ...streams) { return super.addTrack(substitute(track), ...streams); }
    addTransceiver(trackOrKind, init) {
      return super.addTransceiver(typeof trackOrKind === 'string' ? trackOrKind : substitute(trackOrKind), init);
    }
    close() { clearStranger(this); return super.close(); }
  };
  window.RTCPeerConnection = PatchedPC;
  if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = PatchedPC;

  const isPageSender = (sender) => live(pcs).some((pc) => {
    try { return pc.getSenders().includes(sender); } catch (_) { return false; }
  });
  RTCRtpSender.prototype.replaceTrack = {
    replaceTrack(track) {
      if (provider && track && !crewTracks.has(track) && isPageSender(this)) track = substitute(track);
      return realReplaceTrack.call(this, track);
    }
  }.replaceTrack;

  /** Every sending RTCRtpSender on the page's live connections, with its kind. */
  function pageSenders() {
    const out = [];
    for (const pc of live(pcs)) {
      if (pc.signalingState === 'closed') continue;
      for (const tr of pc.getTransceivers()) {
        if (tr.stopped || tr.currentDirection === 'stopped') continue;
        if (!/send/.test(tr.direction)) continue;
        const kind = (tr.sender.track && tr.sender.track.kind) || (tr.receiver.track && tr.receiver.track.kind);
        if (kind === 'audio' || kind === 'video') out.push({ sender: tr.sender, kind });
      }
    }
    return out;
  }

  // ---- 3. start / stop ----------------------------------------------------
  /** Called by the session once its composite tracks exist. */
  hijack.activate = async function (p) {
    provider = p;
    // Streams Ome.tv already holds (e.g. its local preview): swap tracks in place.
    for (const stream of live(handed)) {
      const originals = [];
      for (const t of stream.getTracks()) {
        if (crewTracks.has(t) || !isLive(t)) continue;
        const c = makeCrewTrack(t.kind);
        if (!c) continue;
        stream.removeTrack(t);
        stream.addTrack(c);
        originals.push(t);
      }
      if (originals.length) swapped.set(stream, originals);
    }
    // Connections already sending to a stranger: hot-swap mid-chat.
    for (const { sender, kind } of pageSenders()) {
      if (sender.track && crewTracks.has(sender.track)) continue;
      try { await realReplaceTrack.call(sender, makeCrewTrack(kind)); stats.replaced++; } catch (e) { CC.warn('replaceTrack', e); }
    }
    CC.log('hijack active', { senders: pageSenders().length });
  };

  hijack.deactivate = async function () {
    if (!provider) return;
    provider = null;
    // Find replacement real tracks: first the originals we swapped out, else a
    // fresh camera/mic capture with Ome.tv's last constraints.
    const pool = { audio: null, video: null };
    for (const stream of live(handed)) {
      for (const t of swapped.get(stream) || []) if (isLive(t) && !pool[t.kind]) pool[t.kind] = t;
    }
    let fresh = null;
    const realTrack = async (kind) => {
      if (pool[kind]) return pool[kind];
      if (!fresh) {
        fresh = CC.realGUM({
          video: lastConstraints.video || true,
          audio: lastConstraints.audio || true
        }).catch((e) => { CC.warn('could not reopen real camera', e); return null; });
      }
      const s = await fresh;
      return s ? s.getTracks().find((t) => t.kind === kind) || null : null;
    };

    for (const stream of live(handed)) {
      for (const t of stream.getTracks()) {
        if (!crewTracks.has(t)) continue;
        const r = await realTrack(t.kind);
        stream.removeTrack(t);
        if (r) stream.addTrack(r);
        t.stop();
      }
      swapped.delete(stream);
    }
    for (const { sender, kind } of pageSenders()) {
      const cur = sender.track;
      if (cur && !crewTracks.has(cur)) continue;
      try { await realReplaceTrack.call(sender, await realTrack(kind)); } catch (e) { CC.warn('replaceTrack', e); }
      if (cur) cur.stop();
    }
    CC.log('hijack inactive');
  };

  hijack.isActive = () => !!provider;
  CC.log('hooks installed on', location.host || location.pathname);
})();
