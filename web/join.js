/*
 * CrewCam guest page.
 *
 *   name → camera/mic permission → live preview → Join → in-call
 *
 * The guest connects ONLY to the host (star topology):
 *   • a PeerJS DataConnection: JSON control protocol + signalling, and
 *   • one RTCPeerConnection that the HOST offers, with three fixed transceivers
 *     (ids announced in the offer's `mids`):
 *        audio    guest mic → host        host → guest: mix-minus (stranger + everyone but me)
 *        grid     guest cam → host        host → guest: the group grid preview
 *        stranger                         host → guest: the stranger's video
 */
(() => {
  'use strict';
  const cfg = window.CREWCAM_CONFIG;
  const $ = (id) => document.getElementById(id);
  const log = (...a) => console.debug('[CrewCam guest]', ...a);

  // ---- persistent bits ------------------------------------------------------
  const store = {
    get(k, d) { try { return localStorage.getItem('crewcam.' + k) ?? d; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('crewcam.' + k, v); } catch (_) {} }
  };
  // Per TAB (sessionStorage): a reload keeps it → the host treats it as a reconnect,
  // while two tabs on one machine are two different guests.
  const clientId = (() => {
    try {
      let id = sessionStorage.getItem('crewcam.clientId');
      if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2); sessionStorage.setItem('crewcam.clientId', id); }
      return id;
    } catch (_) { return String(Math.random()).slice(2); }
  })();

  /** Accepts "FE9V5BTK", "fe9v5btk", "crewcam-fe9v5btk", " FE9V 5BTK " or a whole pasted invite link. */
  function normalizeRoom(input) {
    let r = String(input || '').trim();
    const m = r.match(/room=([^&\s]+)/i);
    if (m) r = decodeURIComponent(m[1]);
    r = r.toLowerCase().replace(/\s+/g, '');
    if (r.startsWith(cfg.roomPrefix)) r = r.slice(cfg.roomPrefix.length);
    return r ? cfg.roomPrefix + r : '';
  }
  const params = new URLSearchParams(location.hash.slice(1));
  let room = normalizeRoom(params.get('room'));
  let myName = '';

  // ---- state ------------------------------------------------------------------
  let local = null;           // MediaStream {mic, cam}
  let facing = 'user';
  let micOn = true, camOn = true;
  let quality = { w: 1280, h: 720, fps: 30 };
  let peer = null, conn = null, pc = null, mids = null;
  let myId = null;
  let ended = false;          // true after kick / bye / leave: no auto-reconnect
  let retry = 0, retryTimer = null;
  let roster = { participants: [], strangerPresent: false };
  let hostMuted = { audio: false, video: false };
  let wakeLock = null;
  let meterRaf = 0;

  // ---- screens ------------------------------------------------------------------
  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.toggleAttribute('data-active', s.id === id));
  }
  let toastTimer = 0;
  function toast(text, ms = 2600) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  function status(text, kind) {
    $('statusText').textContent = text;
    // Until the host has sent the group list, the big centre text mirrors the connection status.
    if (!roster.participants.length) $('waitingText').textContent = text;
    $('statusPill').querySelector('.dot').className = 'dot' + (kind ? ' ' + kind : '');
  }
  function endScreen(title, text, canRejoin = true) {
    ended = true;
    teardown();
    $('endTitle').textContent = title;
    $('endText').textContent = text || '';
    $('rejoinBtn').hidden = !canRejoin;
    show('s-ended');
  }

  // ---- setup screen ---------------------------------------------------------------
  $('nameInput').value = store.get('name', '');
  if (room) {
    $('roomLabel').textContent = 'Room ' + room.replace(cfg.roomPrefix, '').toUpperCase();
  } else {
    $('roomField').hidden = false;
    $('roomInput').required = true;
    $('roomLabel').textContent = 'Enter the room code from the host.';
  }

  $('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('nameInput').value.trim();
    if (!name) return;
    myName = name;
    store.set('name', name);
    if (!room) {
      room = normalizeRoom($('roomInput').value);
    }
    $('continueBtn').disabled = true;
    $('continueBtn').textContent = 'Allow camera & mic…';
    try {
      await openMedia();
      show('s-preview');
      startMeter();
    } catch (err) {
      alert(permissionHelp(err));
    } finally {
      $('continueBtn').disabled = false;
      $('continueBtn').textContent = 'Continue';
    }
  });

  function permissionHelp(err) {
    const n = err && err.name;
    if (!window.isSecureContext) return 'This page must be opened over https:// for camera access.';
    if (n === 'NotAllowedError') return 'Camera/microphone permission was blocked.\n\nTap the "aA" / lock icon in the address bar → allow Camera and Microphone, then try again.';
    if (n === 'NotFoundError') return 'No camera or microphone found.';
    if (n === 'NotReadableError') return 'Your camera is busy in another app. Close it and try again.';
    return 'Could not start camera/mic: ' + (err && err.message || err);
  }

  // ---- media --------------------------------------------------------------------
  const videoConstraints = () => ({
    facingMode: { ideal: facing },
    width: { ideal: quality.w }, height: { ideal: quality.h }, frameRate: { ideal: quality.fps }
  });
  const audioConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const mic = () => local && local.getAudioTracks()[0];
  const cam = () => local && local.getVideoTracks()[0];

  async function openMedia() {
    if (local) local.getTracks().forEach((t) => t.stop());
    try {
      local = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(), audio: audioConstraints });
    } catch (err) {
      if (err.name === 'NotFoundError' || err.name === 'NotReadableError' || err.name === 'OverconstrainedError') {
        // No camera: join with the mic only, or with nothing (you appear as your initials)
        try { local = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints }); }
        catch (_) { local = new MediaStream(); }
        toast('No camera found, joining without video');
      } else throw err;
    }
    applyToggles();
    attachPreview();
    detectFlip();
    watchTracks();
  }

  function attachPreview() {
    const v = $('previewVideo');
    v.srcObject = local;
    v.classList.toggle('mirror', facing === 'user');
  }

  async function detectFlip() {
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const can = cams.length > 1;
      $('pvFlip').hidden = !can;
      $('cFlip').hidden = !can;
    } catch (_) {}
  }

  /** Swap to the other camera. iOS can only open one camera at a time, so stop first. */
  async function flip() {
    facing = facing === 'user' ? 'environment' : 'user';
    const old = cam();
    if (old) { old.stop(); local.removeTrack(old); }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints() });
      const t = s.getVideoTracks()[0];
      t.enabled = camOn;
      local.addTrack(t);
      await replaceSending('grid', t);
      attachPreview();
      watchTracks();
    } catch (err) {
      toast('Could not switch camera');
      facing = facing === 'user' ? 'environment' : 'user';
    }
  }

  /** Phones kill the camera when the app is backgrounded; bring it back on return. */
  function watchTracks() {
    local.getTracks().forEach((t) => { t.onended = () => log('track ended', t.kind); });
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    requestWakeLock();
    if (!local) return;
    const dead = local.getTracks().filter((t) => t.readyState === 'ended');
    if (!dead.length) return;
    log('re-acquiring', dead.map((t) => t.kind));
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: dead.some((t) => t.kind === 'video') ? videoConstraints() : false,
        audio: dead.some((t) => t.kind === 'audio') ? audioConstraints : false
      });
      dead.forEach((t) => local.removeTrack(t));
      for (const t of s.getTracks()) {
        local.addTrack(t);
        await replaceSending(t.kind === 'audio' ? 'audio' : 'grid', t);
      }
      applyToggles();
      attachPreview();
      watchTracks();
    } catch (err) { toast('Camera was turned off by your phone, tap to retry'); }
  });

  function applyToggles() {
    if (mic()) mic().enabled = micOn;
    if (cam()) cam().enabled = camOn;
    for (const id of ['pvMic', 'cMic']) {
      $(id).setAttribute('aria-pressed', String(!micOn));
      $(id).querySelector('use').setAttribute('href', micOn ? '#i-mic' : '#i-mic-off');
      $(id).setAttribute('aria-label', micOn ? 'Mute microphone' : 'Unmute microphone');
    }
    for (const id of ['pvCam', 'cCam']) {
      $(id).setAttribute('aria-pressed', String(!camOn));
      $(id).querySelector('use').setAttribute('href', camOn ? '#i-cam' : '#i-cam-off');
      $(id).setAttribute('aria-label', camOn ? 'Turn camera off' : 'Turn camera on');
    }
    $('previewOff').hidden = camOn && !!cam();
  }

  function toggle(kind) {
    if (kind === 'audio') micOn = !micOn; else camOn = !camOn;
    applyToggles();
    send({ t: 'mute', id: myId, kind, muted: kind === 'audio' ? !micOn : !camOn });
    if (kind === 'audio' && micOn && hostMuted.audio) toast('The host has muted you; the group can’t hear you yet');
  }
  ['pvMic', 'cMic'].forEach((id) => $(id).addEventListener('click', () => toggle('audio')));
  ['pvCam', 'cCam'].forEach((id) => $(id).addEventListener('click', () => toggle('video')));
  ['pvFlip', 'cFlip'].forEach((id) => $(id).addEventListener('click', flip));

  /** Little mic level bar on the preview screen. */
  function startMeter() {
    cancelAnimationFrame(meterRaf);
    if (!mic()) return;
    try {
      const ac = (startMeter.ac ||= new AudioContext());
      const an = ac.createAnalyser();
      an.fftSize = 256;
      ac.createMediaStreamSource(new MediaStream([mic()])).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const loop = () => {
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        $('meterBar').style.width = (micOn ? Math.min(100, peak * 1.6) : 0) + '%';
        if ($('s-preview').hasAttribute('data-active')) meterRaf = requestAnimationFrame(loop);
      };
      ac.resume().catch(() => {});
      loop();
    } catch (_) {}
  }

  $('backBtn').addEventListener('click', () => {
    if (local) local.getTracks().forEach((t) => t.stop());
    local = null;
    show('s-setup');
  });

  // ---- join / connection ------------------------------------------------------
  $('joinBtn').addEventListener('click', () => {
    // This click is the user gesture iOS needs before it will play remote audio.
    const a = $('returnAudio');
    a.play().catch(() => {});
    $('strangerVideo').play().catch(() => {});
    ended = false;
    retry = 0;
    show('s-call');
    status('Connecting…');
    requestWakeLock();
    connect();
  });
  $('cLeave').addEventListener('click', () => {
    send({ t: 'bye' });
    setTimeout(() => endScreen('You left the crew', 'Thanks for hanging out.'), 120);
  });
  $('rejoinBtn').addEventListener('click', async () => {
    ended = false;
    try { if (!local || local.getTracks().every((t) => t.readyState === 'ended')) await openMedia(); } catch (_) {}
    show('s-preview');
    startMeter();
  });

  function send(msg) {
    if (conn && conn.open) { try { conn.send(msg); } catch (e) { log('send failed', e); } }
  }

  function peerOptions() {
    const p = cfg.peer;
    return { host: p.host, port: p.port, path: p.path, secure: p.secure, key: p.key, debug: p.debug, config: { iceServers: cfg.iceServers() } };
  }

  function connect() {
    clearTimeout(retryTimer);
    if (ended) return;
    if (!peer || peer.destroyed) {
      peer = new Peer(peerOptions());
      peer.on('open', () => openConn());
      peer.on('disconnected', () => { if (!ended && !peer.destroyed) setTimeout(() => peer && !peer.destroyed && peer.disconnected && peer.reconnect(), 1000); });
      peer.on('error', (err) => {
        log('peer error', err.type);
        if (err.type === 'peer-unavailable') {
          status('Room ' + room.replace(cfg.roomPrefix, '').toUpperCase() + ' not found. Is the crew started?');
          scheduleRetry();
        } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') {
          status('No connection, retrying…', 'bad');
          scheduleRetry(true);
        } else if (err.type === 'browser-incompatible') {
          endScreen('Browser not supported', 'Please open this link in Safari, Chrome or Firefox.', false);
        }
      });
    } else if (peer.open) {
      openConn();
    } else if (peer.disconnected) {
      peer.reconnect();
    }
  }

  function scheduleRetry(newPeer) {
    if (ended) return;
    clearTimeout(retryTimer);
    const delay = Math.min(8000, 1000 * 2 ** Math.min(retry++, 3));
    retryTimer = setTimeout(() => {
      if (newPeer && peer) { peer.destroy(); peer = null; }
      connect();
    }, delay);
  }

  function openConn() {
    if (ended) return;
    if (conn) { try { conn.close(); } catch (_) {} }
    const c = peer.connect(room, { reliable: true, serialization: 'json' });
    conn = c;
    const openTimer = setTimeout(() => { if (c === conn && !c.open) { log('conn open timeout'); c.close(); scheduleRetry(); } }, 15000);
    c.on('open', () => {
      clearTimeout(openTimer);
      if (c !== conn) return;
      retry = 0;
      status('Joining…');
      send({ t: 'hello', name: myName || 'Guest', clientId, audioMuted: !micOn, videoMuted: !camOn, v: 1 });
    });
    c.on('data', (m) => { if (c === conn) onMessage(m); });
    c.on('close', () => {
      if (c !== conn || ended) return;
      log('control channel closed');
      status('Reconnecting…', 'bad');
      scheduleRetry();
    });
    c.on('error', (e) => log('conn error', e && e.type));
  }

  // ---- control protocol -------------------------------------------------------
  async function onMessage(m) {
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'welcome':
        myId = m.id;
        resetPc();                                // the host always starts a fresh media connection
        status('Connected', 'ok');
        break;
      case 'sdp':
        await onOffer(m);
        break;
      case 'ice':
        if (pc && m.candidate) pc.addIceCandidate(m.candidate).catch(() => {});
        break;
      case 'roster':
        roster = m;
        renderRoster();
        break;
      case 'mute':
        if (m.id === myId && m.by === 'host') {
          hostMuted[m.kind] = !!m.muted;
          toast(m.kind === 'audio'
            ? (m.muted ? 'The host muted your microphone' : 'The host unmuted your microphone')
            : (m.muted ? 'The host hid your camera' : 'The host showed your camera again'));
        }
        break;
      case 'constraints':
        quality = { w: m.w | 0 || 1280, h: m.h | 0 || 720, fps: m.fps | 0 || 30 };
        if (cam()) cam().applyConstraints({ width: { ideal: quality.w }, height: { ideal: quality.h }, frameRate: { ideal: quality.fps } }).catch(() => {});
        log('quality', quality);
        break;
      case 'layout':
      case 'spotlight':
        break;                                    // the host draws the grid; nothing to do here
      case 'kick':
        endScreen('Removed from the crew', 'The host removed you from this room.', false);
        break;
      case 'full':
        endScreen('This crew is full', `The host allows up to ${m.max} people. Try again later.`);
        break;
      case 'bye':
        endScreen('The crew has ended', 'The host stopped the session.');
        break;
    }
  }

  function renderRoster() {
    const n = (roster.participants || []).length;
    $('crewCount').textContent = String(n);
    $('crewPill').title = (roster.participants || []).map((p) => p.name).join(', ');
    const waiting = !roster.strangerPresent;
    $('waiting').hidden = !waiting;
    $('waitingText').textContent = 'Waiting for a stranger…';
  }

  // ---- media connection (host offers, we answer) ------------------------------
  function resetPc() {
    if (pc) { try { pc.close(); } catch (_) {} }
    pc = null; mids = null;
  }

  function createPc() {
    pc = new RTCPeerConnection({ iceServers: cfg.iceServers() });
    const me = pc;
    pc.onicecandidate = (e) => { if (e.candidate && me === pc) send({ t: 'ice', candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      if (me !== pc || !mids) return;
      const mid = e.transceiver.mid;
      if (mid === mids.stranger) $('strangerVideo').srcObject = new MediaStream([e.track]);
      else if (mid === mids.grid) $('gridVideo').srcObject = new MediaStream([e.track]);
      else if (mid === mids.audio) { const a = $('returnAudio'); a.srcObject = new MediaStream([e.track]); a.play().catch(() => toast('Tap anywhere to enable sound')); }
    };
    pc.onconnectionstatechange = () => {
      if (me !== pc) return;
      const st = pc.connectionState;
      log('media', st);
      if (st === 'connected') status('Live', 'ok');
      else if (st === 'disconnected') status('Reconnecting…', 'bad');
      else if (st === 'failed') status('Connection failed, retrying…', 'bad'); // host restarts ICE
    };
  }

  async function onOffer(m) {
    if (!m.description || m.description.type !== 'offer') return;
    if (!pc) createPc();
    mids = m.mids || mids;
    await pc.setRemoteDescription(m.description);
    for (const tr of pc.getTransceivers()) {
      if (tr.mid === mids.audio) { tr.direction = 'sendrecv'; await tr.sender.replaceTrack(mic() || null); }
      else if (tr.mid === mids.grid) { tr.direction = 'sendrecv'; await tr.sender.replaceTrack(cam() || null); }
      else if (tr.mid === mids.stranger) { tr.direction = 'recvonly'; }
    }
    await pc.setLocalDescription();
    send({ t: 'sdp', description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
  }

  async function replaceSending(which, track) {
    if (!pc || !mids) return;
    const tr = pc.getTransceivers().find((t) => t.mid === mids[which]);
    if (tr) await tr.sender.replaceTrack(track).catch(() => {});
  }

  function teardown() {
    clearTimeout(retryTimer);
    resetPc();
    if (conn) { try { conn.close(); } catch (_) {} conn = null; }
    if (peer) { try { peer.destroy(); } catch (_) {} peer = null; }
    $('strangerVideo').srcObject = null;
    $('gridVideo').srcObject = null;
    $('returnAudio').srcObject = null;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }

  window.addEventListener('pagehide', () => { if (!ended) send({ t: 'bye' }); });

  // ---- niceties ---------------------------------------------------------------------
  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || !$('s-call').hasAttribute('data-active')) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (_) {}
  }

  // tap the stranger video to toggle fit/fill; tap anywhere unlocks audio on iOS
  $('strangerVideo').addEventListener('dblclick', () => $('strangerVideo').classList.toggle('cover'));
  document.addEventListener('pointerdown', () => { const a = $('returnAudio'); if (a.srcObject && a.paused) a.play().catch(() => {}); });

  // draggable group overlay that snaps to the nearest corner
  (() => {
    const el = $('gridOverlay');
    let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, id = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#gridExpand')) return;
      id = e.pointerId; el.setPointerCapture(id);
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top; moved = false;
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      el.style.left = ox + dx + 'px'; el.style.top = oy + dy + 'px';
    });
    const end = (e) => {
      if (e.pointerId !== id) return;
      id = null;
      el.classList.remove('dragging');
      const r = el.getBoundingClientRect();
      const W = innerWidth, H = innerHeight, m = 12;
      const right = r.left + r.width / 2 > W / 2, bottom = r.top + r.height / 2 > H / 2;
      el.style.left = (right ? W - r.width - m : m) + 'px';
      el.style.top = (bottom ? H - r.height - 110 : 60) + 'px';
      if (!moved) el.classList.toggle('big');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    $('gridExpand').addEventListener('click', () => el.classList.toggle('big'));
  })();

  // Test hook (used by the automated e2e tests; harmless otherwise).
  window.crewcamGuest = {
    /** Simulate a network drop: kill both connections without saying "bye". */
    simulateDrop() { resetPc(); if (conn) conn.close(); },
    get state() {
      return {
        myId, ended, room, micOn, camOn, quality, roster,
        conn: !!(conn && conn.open), media: pc ? pc.connectionState : null,
        stranger: $('strangerVideo').videoWidth + 'x' + $('strangerVideo').videoHeight,
        grid: $('gridVideo').videoWidth + 'x' + $('gridVideo').videoHeight,
        camSettings: cam() ? cam().getSettings() : null
      };
    }
  };
})();
