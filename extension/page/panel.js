/*
 * Floating glass panel injected on Ome.tv: grid preview, guest connection
 * status, Start/Stop and Copy link. Draggable, collapsible, remembers its
 * position. Rendered in a CLOSED shadow root so Ome.tv's CSS can't touch it
 * (and ours can't leak into Ome.tv).
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];
  if (!CC) return;

  const ICON = {
    grid: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="7.5" height="6.5" rx="1.8"/><rect x="13" y="4.5" width="7.5" height="6.5" rx="1.8"/><rect x="3.5" y="13" width="7.5" height="6.5" rx="1.8"/><rect x="13" y="13" width="7.5" height="6.5" rx="1.8"/></svg>',
    chevron: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    micOff: '<svg viewBox="0 0 24 24"><path d="M15 10V6a3 3 0 0 0-5.7-1.3M9 9v3a3 3 0 0 0 5.1 2.1"/><path d="M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.3 13.5c.1-.6.2-1.3.2-2M12 18v3M3.5 3.5l17 17"/></svg>',
    speaker: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>'
  };

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .panel {
    --bg: rgba(255,255,255,.72); --fg: #1d1d1f; --muted: #6e6e73; --hair: rgba(60,60,67,.16);
    --btn: rgba(118,118,128,.14); --accent: #0a84ff; --danger: #ff3b30; --green: #30d158; --orange: #ff9f0a;
    position: fixed; z-index: 2147483646; width: 272px;
    font: 13px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
    color: var(--fg); background: var(--bg);
    -webkit-backdrop-filter: saturate(180%) blur(28px); backdrop-filter: saturate(180%) blur(28px);
    border: .5px solid var(--hair); border-radius: 16px;
    box-shadow: 0 12px 40px rgba(0,0,0,.18), 0 1px 3px rgba(0,0,0,.08);
    overflow: hidden; user-select: none; -webkit-font-smoothing: antialiased;
    animation: pop .45s cubic-bezier(.34,1.4,.64,1);
    transition: width .35s cubic-bezier(.34,1.3,.64,1);
  }
  @media (prefers-color-scheme: dark) {
    .panel { --bg: rgba(30,30,32,.72); --fg: #f5f5f7; --muted: #98989d; --hair: rgba(255,255,255,.12); --btn: rgba(118,118,128,.28);
             box-shadow: 0 12px 40px rgba(0,0,0,.55); }
  }
  @keyframes pop { from { transform: scale(.92); opacity: 0; } }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 12px; cursor: grab; }
  .head:active { cursor: grabbing; }
  .logo { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; color: #fff;
          background: linear-gradient(135deg, #40a9ff, #5e5ce6); }
  .logo svg { width: 14px; height: 14px; stroke-width: 2; }
  .title { font-weight: 600; font-size: 13px; flex: 1; display: flex; align-items: center; gap: 6px; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
  .dot.live { background: var(--green); box-shadow: 0 0 0 3px rgba(48,209,88,.22); }
  .dot.amber { background: var(--orange); box-shadow: 0 0 0 3px rgba(255,159,10,.22); }
  .icon-btn { width: 26px; height: 26px; border: 0; border-radius: 50%; display: grid; place-items: center; cursor: pointer;
              background: var(--btn); color: var(--fg); transition: transform .3s cubic-bezier(.34,1.5,.64,1); }
  .icon-btn:active { transform: scale(.88); }
  .collapsed .icon-btn.chev svg { transform: rotate(-90deg); }
  .icon-btn.chev svg { transition: transform .3s; }
  .body { padding: 0 10px 10px; display: grid; gap: 8px; }
  .collapsed .body { display: none; }
  .collapsed { width: 168px; }
  .preview { position: relative; aspect-ratio: 16/9; border-radius: 10px; overflow: hidden; background: #0b0b0d; }
  .preview video { width: 100%; height: 100%; object-fit: cover; display: block; }
  .preview .idle { position: absolute; inset: 0; display: grid; place-items: center; color: rgba(255,255,255,.55); font-size: 12px; text-align: center; padding: 10px; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; max-height: 168px; overflow: auto; }
  li { display: flex; align-items: center; gap: 8px; padding: 5px 4px; border-radius: 8px; }
  li .av { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 10px; font-weight: 700; color: #fff; flex: none; }
  li .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
  li .st { color: var(--muted); font-size: 11px; }
  li svg { width: 14px; height: 14px; color: var(--danger); }
  li .spk svg { color: var(--green); }
  .row { display: flex; gap: 6px; }
  .btn { flex: 1; border: 0; border-radius: 10px; padding: 8px 10px; font: inherit; font-weight: 600; cursor: pointer;
         background: var(--btn); color: var(--fg); display: inline-flex; gap: 6px; align-items: center; justify-content: center;
         transition: transform .3s cubic-bezier(.34,1.5,.64,1), background .2s; }
  .btn:active { transform: scale(.96); }
  .btn.primary { background: var(--accent); color: #fff; }
  .btn.stop { background: rgba(255,59,48,.14); color: var(--danger); }
  .note { font-size: 11.5px; color: var(--muted); padding: 2px 2px 0; }
  .warn { background: rgba(255,159,10,.16); color: var(--fg); border-radius: 10px; padding: 7px 9px; font-size: 12px; cursor: pointer; }
  .hidden { display: none !important; }
  `;

  const COLORS = ['#0a84ff', '#ff375f', '#30d158', '#ff9f0a', '#bf5af2', '#64d2ff'];
  const initials = (n) => (n || '?').trim().split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

  function mount(api) {
    if (document.getElementById('crewcam-panel-host')) return;
    const hostEl = document.createElement('div');
    hostEl.id = 'crewcam-panel-host';
    const root = hostEl.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="panel" part="panel">
        <div class="head">
          <div class="logo">${ICON.grid}</div>
          <div class="title"><span>CrewCam</span><i class="dot"></i><span class="st sum"></span></div>
          <button class="icon-btn chev" title="Collapse">${ICON.chevron}</button>
        </div>
        <div class="body">
          <div class="preview"><video muted playsinline autoplay></video><div class="idle">Your group's combined camera will show here.</div></div>
          <div class="warn audio hidden">${'Click here to enable sound for the crew'}</div>
          <div class="warn err hidden"></div>
          <ul></ul>
          <div class="row">
            <button class="btn primary go">Start crew</button>
            <button class="btn copy hidden">${ICON.link}<span>Copy link</span></button>
            <button class="btn stop hidden">Stop</button>
          </div>
          <div class="note">Use the toolbar icon for QR code, mute, kick and layout.</div>
        </div>
      </div>`;
    (document.body || document.documentElement).appendChild(hostEl);

    const $ = (s) => root.querySelector(s);
    const panel = $('.panel');
    const video = $('video');
    const pos = JSON.parse(sessionStorage.getItem('crewcam.panel') || 'null') || { right: 16, bottom: 16, collapsed: false };
    const place = () => {
      panel.style.right = CC.clamp(pos.right, 0, innerWidth - 60) + 'px';
      panel.style.bottom = CC.clamp(pos.bottom, 0, innerHeight - 40) + 'px';
      panel.classList.toggle('collapsed', !!pos.collapsed);
    };
    const savePos = () => { try { sessionStorage.setItem('crewcam.panel', JSON.stringify(pos)); } catch (_) {} };
    place();
    addEventListener('resize', place);

    // drag by the header
    const head = $('.head');
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const sx = e.clientX, sy = e.clientY, r0 = pos.right, b0 = pos.bottom;
      head.setPointerCapture(e.pointerId);
      const move = (ev) => { pos.right = r0 - (ev.clientX - sx); pos.bottom = b0 - (ev.clientY - sy); place(); };
      const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); savePos(); };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
    });
    $('.chev').addEventListener('click', () => { pos.collapsed = !pos.collapsed; place(); savePos(); });

    $('.go').addEventListener('click', () => { api.resumeAudio(); api.start(); });
    $('.stop').addEventListener('click', () => api.stop());
    $('.audio').addEventListener('click', () => api.resumeAudio());
    $('.copy').addEventListener('click', async () => {
      const s = api.getState();
      const label = $('.copy span');
      try { await navigator.clipboard.writeText(s.link); } catch (_) {
        const ta = document.createElement('textarea'); ta.value = s.link; root.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
      }
      label.textContent = 'Copied ✓';
      setTimeout(() => (label.textContent = 'Copy link'), 1500);
    });

    let shownTrack = null;
    api.onState((s) => {
      const live = s.phase === 'live';
      const busy = s.phase === 'starting' || s.phase === 'stopping';
      const dot = $('.dot');
      dot.className = 'dot' + (live ? (s.signal === 'online' ? ' live' : ' amber') : '');
      const guests = (s.participants || []).filter((p) => !p.host);
      $('.sum').textContent = live ? (guests.length ? `· ${guests.length + 1} people` : '· waiting for friends') : '';

      $('.go').classList.toggle('hidden', live || s.phase === 'stopping');
      $('.go').textContent = s.phase === 'starting' ? 'Starting…' : 'Start crew';
      $('.go').disabled = busy;
      $('.copy').classList.toggle('hidden', !live);
      $('.stop').classList.toggle('hidden', !live);
      $('.audio').classList.toggle('hidden', !(live && s.audioSuspended));
      const err = $('.err');
      err.textContent = s.error ? (s.signal === 'online' ? '' : '⚠︎ ' + s.error) : '';
      err.classList.toggle('hidden', !err.textContent);

      const track = api.previewTrack();
      if (track !== shownTrack) {
        shownTrack = track;
        video.srcObject = track ? new MediaStream([track]) : null;
        if (track) video.play().catch(() => {});
      }
      $('.idle').classList.toggle('hidden', !!track);

      const ul = $('ul');
      ul.textContent = '';
      (live ? s.participants : []).forEach((p, i) => {
        const li = document.createElement('li');
        const av = document.createElement('span');
        av.className = 'av'; av.style.background = COLORS[i % COLORS.length]; av.textContent = initials(p.name);
        const nm = document.createElement('span');
        nm.className = 'nm'; nm.textContent = p.name + (p.host ? ' (you)' : '');
        const st = document.createElement('span');
        st.className = 'st';
        st.textContent = p.state === 'connected' ? '' : p.state === 'connecting' ? 'joining…' : 'reconnecting…';
        li.append(av, nm, st);
        if (s.speaker === p.id) li.insertAdjacentHTML('beforeend', `<span class="spk">${ICON.speaker}</span>`);
        if (p.audioMuted) li.insertAdjacentHTML('beforeend', ICON.micOff);
        ul.appendChild(li);
      });
    });
  }

  CC.Panel = { mount };
})();
