/*
 * CrewCam configuration — the ONE file you edit.
 *
 * This root file is the source of truth. Copies live in:
 *   extension/config.js  (Chrome can't read files outside the unpacked folder)
 *   web/config.js        (GitHub Pages only publishes the /web folder)
 * After editing, double-click  sync-config.cmd  (Windows) or run ./sync-config.sh,
 * then press the reload ↻ button on the extension in chrome://extensions.
 * The GitHub Pages workflow also copies this file into /web on every deploy.
 *
 * Plain script, no modules: it sets a global so the extension (content scripts,
 * popup) and the join page can all load it with a <script> tag.
 */
(function (root) {
  var c = root.CREWCAM_CONFIG = {
    /* Where guests join. After deploying /web to GitHub Pages this becomes
       https://<your-github-username>.github.io/<your-repo-name>/join.html   */
    joinPageUrl: 'https://YOUR-GITHUB-USERNAME.github.io/crewcam/join.html',

    /* PeerJS signalling server. Default = the free public PeerJS cloud.
       Only used to exchange connection info; no video/audio goes through it. */
    peer: {
      host: '0.peerjs.com',
      port: 443,
      path: '/',
      secure: true,
      key: 'peerjs',
      debug: 1 // 0 = silent … 3 = verbose (shows in the DevTools console)
    },

    /* Room codes are the host's PeerJS id: prefix + random letters.
       The prefix avoids collisions on the shared public server. */
    roomPrefix: 'crewcam-',

    /* STUN: free Google servers. Lets peers discover their public address. */
    stunServers: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302'
    ],

    /* TURN (optional) — relays media when a direct connection is impossible
       (some mobile networks, strict corporate/university Wi-Fi). Leave empty
       unless a guest gets stuck on "Connecting…". See README → "TURN".
       Example (Metered.ca free tier):
         { urls: ['turn:global.relay.metered.ca:80',
                  'turn:global.relay.metered.ca:443?transport=tcp',
                  'turns:global.relay.metered.ca:443?transport=tcp'],
           username: 'xxxxxxxx', credential: 'yyyyyyyy' }
       Example (Cloudflare Realtime TURN):
         { urls: ['turn:turn.cloudflare.com:3478?transport=udp',
                  'turn:turn.cloudflare.com:443?transport=tcp',
                  'turns:turn.cloudflare.com:443?transport=tcp'],
           username: '…', credential: '…' }                                   */
    turnServers: [],

    /* The combined video Ome.tv sends. */
    output: { width: 1280, height: 720, fps: 30 },

    /* Popup defaults (the popup remembers your changes). */
    defaults: {
      maxPeople: 6,        // 2–6, host included
      layout: 'grid',      // 'grid' | 'spotlight'
      showNames: true,
      hostName: 'Me'
    },

    /* Adaptive guest camera quality. The highest tier whose `minPeople` is
       <= the current head-count (host included) is sent to every guest. */
    guestQuality: [
      { minPeople: 1, w: 1280, h: 720, fps: 30 },
      { minPeople: 3, w: 960,  h: 540, fps: 24 },
      { minPeople: 4, w: 640,  h: 360, fps: 20 }
    ],

    /* How long a guest who dropped keeps their tile before being removed. */
    reconnectGraceMs: 20000
  };

  /* Helper shared by everyone: the full RTCIceServer list. */
  c.iceServers = function () {
    var list = [{ urls: c.stunServers }];
    (c.turnServers || []).forEach(function (t) { if (t && t.urls && t.urls.length) list.push(t); });
    return list;
  };
})(typeof self !== 'undefined' ? self : this);
