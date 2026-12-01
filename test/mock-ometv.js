/* Mock Ome.tv logic. Deliberately written like a typical chat-roulette site. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const local = $('local');
  const iframe = $('stranger');
  let stream = null;
  let pc = null;
  let chatNo = 0;
  const stats = { gumCalls: 0, nexts: 0, connects: 0 };

  const strangerWin = () => iframe.contentWindow;
  // '*' so it also works when opened from file:// (local test page, nothing secret)
  const toStranger = (msg) => strangerWin().postMessage({ mock: true, ...msg }, '*');

  window.addEventListener('message', async (e) => {
    if (e.source !== strangerWin() || !e.data || !e.data.mock) return;
    const m = e.data;
    if (!pc || m.chat !== chatNo) return;          // stale message from a previous chat
    if (m.answer) await pc.setRemoteDescription(m.answer);
    if (m.candidate) await pc.addIceCandidate(m.candidate).catch(() => {});
  });

  async function getCam() {
    stats.gumCalls++;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true }
      });
    } catch (err) {
      // No camera (or it's broken): try mic only, then fall back to a built-in test camera.
      console.warn('[mock] getUserMedia failed:', err.name, err.message);
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (_) { stream = new MediaStream(); }
    }
    const v = stream.getVideoTracks()[0];
    if (!v || v.readyState === 'ended') {
      if (v) stream.removeTrack(v);
      stream.addTrack(testCamera());
      showNote('No working camera found, so the mock page is using its own test camera (blue card). That is fine for testing.');
    }
    local.srcObject = stream;
    showInfo();
  }

  /** A synthetic "camera": blue card with a clock and a moving dot. */
  function testCamera() {
    const c = document.createElement('canvas');
    c.width = 1280; c.height = 720;
    const g = c.getContext('2d');
    setInterval(() => {
      g.fillStyle = '#1f5fbf'; g.fillRect(0, 0, 1280, 720);
      g.fillStyle = '#fff'; g.textAlign = 'center';
      g.font = '700 72px system-ui, sans-serif'; g.fillText('TEST CAMERA', 640, 330);
      g.font = '500 36px system-ui, sans-serif'; g.fillText(new Date().toLocaleTimeString(), 640, 400);
      g.beginPath(); g.arc(640 + Math.sin(performance.now() / 500) * 450, 560, 30, 0, 7); g.fill();
    }, 33);
    return c.captureStream(30).getVideoTracks()[0];
  }

  function showNote(text) {
    let n = document.getElementById('note');
    if (!n) {
      n = document.createElement('div');
      n.id = 'note';
      n.style.cssText = 'margin:0 20px 14px;padding:10px 14px;border-radius:12px;background:rgba(255,159,10,.18);font-size:14px';
      document.querySelector('.bar').after(n);
    }
    n.textContent = text;
  }

  async function connect() {
    chatNo++;
    stats.connects++;
    const myChat = chatNo;
    pc = new RTCPeerConnection();
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => e.candidate && toStranger({ chat: myChat, candidate: e.candidate.toJSON() });
    // the stranger's media arrives here — CrewCam captures this for guests
    pc.ontrack = () => {};
    toStranger({ chat: myChat, reset: true });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    toStranger({ chat: myChat, offer: { type: offer.type, sdp: offer.sdp } });
  }

  function hangup() {
    if (pc) { pc.close(); pc = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }   // like Ome.tv
    toStranger({ chat: chatNo, hangup: true });
  }

  function showInfo() {
    const lines = stream ? stream.getTracks().map((t) => {
      const s = t.getSettings ? t.getSettings() : {};
      return `${t.kind}: ${t.readyState}  label="${t.label}"` + (s.width ? `  ${s.width}x${s.height}` : '');
    }) : ['no stream'];
    lines.push(`getUserMedia calls: ${stats.gumCalls}   chats: ${stats.connects}`);
    $('localInfo').textContent = lines.join('\n');
  }
  setInterval(showInfo, 1000);

  const api = (window.mock = {
    stats,
    get pc() { return pc; },
    get stream() { return stream; },
    async start() {
      await getCam();
      await connect();
      $('start').disabled = true; $('next').disabled = false; $('stop').disabled = false;
    },
    async next() {
      stats.nexts++;
      hangup();
      await getCam();
      await connect();
    },
    stop() {
      hangup();
      local.srcObject = null;
      $('start').disabled = false; $('next').disabled = true; $('stop').disabled = true;
      showInfo();
    },
    /** What the fake stranger is currently receiving (for automated tests). */
    strangerView() { return strangerWin().strangerView(); }
  });

  $('start').onclick = () => api.start().catch((e) => alert(e));
  $('next').onclick = () => api.next().catch((e) => alert(e));
  $('stop').onclick = () => api.stop();
})();
