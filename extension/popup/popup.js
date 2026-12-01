/*
 * Popup ↔ the Ome.tv tab. Commands go to the tab's isolated content script
 * (content/bridge.js), which forwards them to the page (page/main.js).
 * Live state comes back as 'crewcam-state' runtime messages.
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const COLORS = ['#0a84ff', '#ff375f', '#30d158', '#ff9f0a', '#bf5af2', '#64d2ff'];
  const initials = (n) => (n || '?').trim().split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  let tabId = null;
  let state = null;
  let qrFor = null;

  async function findTab() {
    // ?tab=<id> lets the popup page be opened in a normal tab for testing
    const forced = Number(new URLSearchParams(location.search).get('tab'));
    if (forced) return forced;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab ? tab.id : null;
  }

  async function cmd(name, ...args) {
    if (tabId == null) throw new Error('no tab');
    const res = await chrome.tabs.sendMessage(tabId, { type: 'crewcam-cmd', cmd: name, args });
    if (!res || !res.ok) throw new Error((res && res.error) || 'no answer');
    render(res.state);
    return res.state;
  }

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg && msg.type === 'crewcam-state' && sender.tab && sender.tab.id === tabId) render(msg.state);
  });

  // ---- rendering --------------------------------------------------------------
  function render(s) {
    state = s;
    $('offPage').hidden = true;
    $('main').hidden = false;
    const live = s.phase === 'live';
    const busy = s.phase === 'starting' || s.phase === 'stopping';

    $('dot').className = 'dot' + (live ? (s.signal === 'online' ? ' live' : ' amber') : '');
    $('sub').textContent = live
      ? (s.signal === 'online' ? `Live · ${s.participants.length} of ${s.maxPeople} people` : 'Connecting to signalling server…')
      : s.phase === 'starting' ? 'Starting…' : 'Ready on ' + (s.page || 'this tab');

    const sb = $('startBtn');
    sb.textContent = live ? 'Stop crew' : s.phase === 'starting' ? 'Starting…' : s.phase === 'stopping' ? 'Stopping…' : 'Start crew';
    sb.className = 'btn xl ' + (live ? 'stop' : 'primary');
    sb.disabled = busy;

    $('warnConfig').hidden = !/YOUR-GITHUB-USERNAME/.test(s.link);
    $('warnAudio').hidden = !(live && s.audioSuspended);
    $('warnErr').hidden = !(s.error && s.signal !== 'online');
    $('warnErr').textContent = s.error ? '⚠︎ ' + s.error : '';

    // invite
    $('roomCode').textContent = s.roomId.replace(/^crewcam-/, '').toUpperCase();
    $('linkText').textContent = s.link;
    $('linkText').title = s.link;
    $('newRoom').disabled = live || busy;
    if (qrFor !== s.link) {
      qrFor = s.link;
      try {
        const qr = qrcode(0, 'M');
        qr.addData(s.link);
        qr.make();
        $('qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
      } catch (e) { $('qr').textContent = 'QR error'; }
    }

    // people
    const ul = $('people');
    ul.textContent = '';
    const people = live ? s.participants : [];
    $('count').textContent = live ? `${people.length} / ${s.maxPeople}` : '';
    if (!people.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Start the crew, then share the link.';
      ul.appendChild(li);
    }
    people.forEach((p, i) => ul.appendChild(personRow(p, i, s)));

    // settings
    $('layout').dataset.mode = s.layout;
    $('layout').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === s.layout)));
    $('maxVal').textContent = s.maxPeople;
    $('showNames').checked = s.showNames;
    if (document.activeElement !== $('hostName')) $('hostName').value = s.hostName || '';
  }

  function personRow(p, i, s) {
    const li = document.createElement('li');
    const av = document.createElement('div');
    av.className = 'av' + (s.speaker === p.id ? ' speaking' : '');
    av.style.background = COLORS[i % COLORS.length];
    av.textContent = initials(p.name);
    const who = document.createElement('div');
    who.className = 'who';
    const b = document.createElement('b');
    b.textContent = p.name + (p.host ? ' (you)' : '');
    const small = document.createElement('small');
    const stateText = { connected: 'Connected', connecting: 'Joining…', reconnecting: 'Reconnecting…' }[p.state] || p.state;
    small.textContent = p.host ? 'Host' : stateText + (p.audioMuted && !(p.hostMuted && p.hostMuted.audio) ? ' · muted themselves' : '');
    if (p.state !== 'connected') small.className = 'bad';
    who.append(b, small);

    const acts = document.createElement('div');
    acts.className = 'acts';
    // For guests the toggles show the HOST's mute (what you control); for you, your own.
    const aMuted = p.host ? p.audioMuted : !!(p.hostMuted && p.hostMuted.audio);
    const vMuted = p.host ? p.videoMuted : !!(p.hostMuted && p.hostMuted.video);
    acts.append(
      iconBtn(aMuted ? 'i-mic-off' : 'i-mic', aMuted ? 'Unmute' : 'Mute', 'ib' + (aMuted ? ' on' : ''), () => cmd('mute', p.id, 'audio', !aMuted)),
      iconBtn(vMuted ? 'i-cam-off' : 'i-cam', vMuted ? 'Show camera' : 'Hide camera', 'ib' + (vMuted ? ' on' : ''), () => cmd('mute', p.id, 'video', !vMuted))
    );
    if (s.layout === 'spotlight') {
      const pinned = s.pinned === p.id;
      acts.append(iconBtn('i-star', pinned ? 'Unpin (auto speaker)' : 'Pin to spotlight', 'ib pin' + (pinned ? ' on' : ''), () => cmd('setSpotlight', pinned ? null : p.id)));
    }
    if (!p.host) acts.append(iconBtn('i-x', 'Remove from crew', 'ib kick', () => { if (confirm(`Remove ${p.name} from the crew?`)) cmd('kick', p.id); }));
    li.append(av, who, acts);
    return li;
  }

  function iconBtn(icon, title, cls, onClick) {
    const b = document.createElement('button');
    b.className = cls;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = `<svg><use href="#${icon}"/></svg>`;
    b.addEventListener('click', () => onClick().catch(showErr));
    return b;
  }

  function showErr(e) { $('warnErr').hidden = false; $('warnErr').textContent = '⚠︎ ' + (e.message || e); }

  // ---- controls -----------------------------------------------------------------
  $('startBtn').addEventListener('click', () => (state && state.phase === 'live' ? cmd('stop') : cmd('start')).catch(showErr));
  $('copyBtn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(state.link);
    const b = $('copyBtn');
    b.classList.add('done');
    b.querySelector('span').textContent = 'Copied';
    setTimeout(() => { b.classList.remove('done'); b.querySelector('span').textContent = 'Copy link'; }, 1400);
  });
  $('newRoom').addEventListener('click', () => {
    if (confirm('Make a new invite link? The old link will stop working.')) cmd('newRoom').catch(showErr);
  });
  $('layout').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => cmd('setLayout', b.dataset.mode).catch(showErr)));
  $('maxMinus').addEventListener('click', () => cmd('setMaxPeople', state.maxPeople - 1).catch(showErr));
  $('maxPlus').addEventListener('click', () => cmd('setMaxPeople', state.maxPeople + 1).catch(showErr));
  $('showNames').addEventListener('change', (e) => cmd('setShowNames', e.target.checked).catch(showErr));
  let nameTimer = 0;
  $('hostName').addEventListener('input', (e) => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(() => cmd('setHostName', e.target.value).catch(showErr), 350);
  });
  $('openOme').addEventListener('click', () => chrome.tabs.create({ url: 'https://ome.tv/' }));

  // ---- boot ---------------------------------------------------------------------
  (async () => {
    tabId = await findTab();
    try {
      await cmd('getState');
    } catch (_) {
      $('main').hidden = true;
      $('offPage').hidden = false;
      try {
        const tab = tabId != null ? await chrome.tabs.get(tabId) : null;
        if (tab && /ome\.tv|mock-ometv/.test(tab.url || '')) {
          $('offPageHint').textContent = 'CrewCam isn’t running in this tab yet. Reload the page (F5) and open this again.';
        }
      } catch (_) {}
    }
  })();
})();
