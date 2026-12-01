# CrewCam

Use **Ome.tv as a group**. You and up to 5 friends appear in **one combined camera**, so the stranger sees all of you in a single video. Friends join from a link (or QR code) in any browser, phone included, with **nothing to install**.

- **Personal use**, loaded as an *unpacked* Chrome extension. It is not on the Chrome Web Store.
- **Peer-to-peer.** Video and audio go directly between browsers. There's no media server and nothing is recorded.
- **Free.** Signalling uses the free public PeerJS server. The join page is hosted free on GitHub Pages. You don't run any server.

```
            ┌────────── guest phones / laptops (join.html, no install) ──────────┐
            │  camera + mic  ─────────►                 ◄───────── stranger video │
            │                         HOST  (your Chrome,  ◄──── group preview    │
            │                         Ome.tv tab + CrewCam) ◄─ audio: stranger +  │
            └─────────────────────────────────────────────    everyone but you ───┘
                                          │  ▲
                one combined camera + mic ▼  │ stranger's video + audio
                                       Ome.tv stranger
```

---

## 1. Load the extension (once)

1. Download this folder and unzip it somewhere permanent, e.g. `Documents\crewcam`. Chrome loads the extension from that folder every time, so don't delete or move it.
2. In Chrome, open **`chrome://extensions`**.
3. Turn on **Developer mode** (switch at the top right).
4. Click **Load unpacked** and select the **`extension`** folder inside `crewcam`. Pick that folder, not the outer `crewcam` folder.
5. Click the puzzle-piece icon in the toolbar and **pin** CrewCam so its icon is always visible.

Whenever you change a file (for example `config.js`), go back to `chrome://extensions` and press the **↻ reload** button on CrewCam, then reload the Ome.tv tab.

> Before using the real site, try everything on the **mock Ome.tv page**: see [`test/README.md`](test/README.md).

## 2. Put the join page online (GitHub Pages, free, once)

Guests open a web page (`web/join.html`) to join. Phones only allow camera access on **https://** pages, so the page has to be hosted. GitHub Pages does that for free.

### 2a. Get a GitHub account and find your username
1. Go to **https://github.com** and **Sign up** (free) if you don't have an account.
2. Once signed in, click your **profile picture** (top right). The bold name at the top of that menu is your **username**. It's also in the address bar when you click "Your profile": `https://github.com/<username>`.

### 2b. Create a repository and upload this folder
1. On GitHub click **+** (top right) → **New repository**.
2. Repository name: **`crewcam`**. Set it to **Public**, because GitHub Pages is free only for public repositories. Click **Create repository**.
3. On the new, empty repository page, click the link **"uploading an existing file"**.
4. Open your `crewcam` folder on your computer, select **everything inside it** (`extension`, `web`, `test`, `.github`, `config.js`, `README.md`, …) and **drag it** onto the GitHub page. Wait for the upload, then click **Commit changes**.
   - Check that a **`.github`** folder appears in the file list. If it didn't upload, click **Add file → Create new file**, type the name `.github/workflows/pages.yml` (the slashes create folders), paste in the contents of `.github/workflows/pages.yml` from your computer, and click **Commit changes**.

### 2c. Turn on Pages
1. In the repository, go to **Settings** → **Pages** (left sidebar).
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Go to the **Actions** tab. You'll see "Deploy join page to GitHub Pages".
   - If its first run failed (it may have run before Pages was turned on), click it, then **Run workflow** / **Re-run all jobs**.
   - When it shows a green ✓, your page is live at:

```
https://<your-username>.github.io/crewcam/join.html
```

Open that address on your phone to check it loads. (If you named the repository something else, use that name instead of `crewcam`.)

### 2d. Put that address into `config.js`
1. Open **`config.js`** (in the top `crewcam` folder) in Notepad.
2. Change the `joinPageUrl` line to your address, for example:
   ```js
   joinPageUrl: 'https://janedoe.github.io/crewcam/join.html',
   ```
3. Save, then **double-click `sync-config.cmd`**. It copies `config.js` into `extension\` and `web\`.
4. In `chrome://extensions`, press **↻** on CrewCam.
5. Upload the changed `config.js` to GitHub as well (**Add file → Upload files**, drop `config.js`, **Commit**). The site redeploys by itself in about a minute.

Until you do 2d, the popup shows a yellow warning that the invite link still contains `YOUR-GITHUB-USERNAME`.

## 3. Use it

1. Open **https://ome.tv** in Chrome and click once anywhere on the page. Browsers only allow sound after a click.
2. Click the **CrewCam icon** → **Start crew**. Allow camera and microphone if asked.
3. Share the link: **Copy link**, or let friends scan the **QR code** in the popup.
4. Friends open it → type a name → allow camera/mic → **Join**. Their phone shows the stranger full-screen with the group as a small overlay.
5. Chat on Ome.tv as usual. Every **Next** gets the group camera automatically.
6. **Stop crew** returns Ome.tv to your normal camera, even mid-chat.

**Popup:** Start/Stop · invite link + QR · people list with mute 🎤 / hide camera 📷 / pin ☆ (spotlight) / remove ✕ · layout **Grid / Spotlight** · max people (2–6) · show names · your name.
**Floating panel on ome.tv:** live preview of what the stranger sees, who's connected, Start/Stop/Copy link. Drag it by its header, and collapse it with the chevron.

> 🎧 **Wear headphones (host).** You hear your friends through your computer. Through speakers, your mic picks them up again and the stranger hears an echo. Guests on phones are fine: phones cancel echo well.

## 4. Optional: TURN (only if someone can't connect)

Most of the time the free STUN servers are enough. They let two browsers find each other and connect directly. A **TURN** server relays the video when a direct connection is impossible. You need it when a guest stays on **"Connecting…"** forever, which typically happens on:
- some mobile networks (carrier-grade NAT, common on 4G/5G),
- strict school, office or hotel Wi-Fi,
- some VPNs.

Free options:
- **Metered.ca** (free tier, ~50 GB/month). Sign up, create a TURN credential, and copy the "ICE servers" it shows.
- **Cloudflare Realtime TURN** (free tier). Create a TURN key in the Cloudflare dashboard and generate a credential. Pick a long TTL, because Cloudflare credentials expire.

Paste them into `config.js` → `turnServers` (examples are in the comments there):

```js
turnServers: [
  { urls: ['turn:global.relay.metered.ca:80', 'turns:global.relay.metered.ca:443?transport=tcp'],
    username: 'xxxxxxxx', credential: 'yyyyyyyy' }
],
```

Then run `sync-config.cmd`, reload the extension, and upload `config.js` to GitHub (step 2d). TURN credentials end up visible on your public join page. That's how browser-based TURN always works, so use a free account with a usage cap.

## 5. How it works (short)

- **Two content scripts on ome.tv**, both injected at `document_start` before Ome.tv's own code:
  - **MAIN world** (`extension/page/*`) patches `navigator.mediaDevices.getUserMedia` and `RTCPeerConnection`.
    - While a crew is active, every `getUserMedia` call returns a **new** stream of **cloned** composite tracks. Ome.tv stops its tracks on every *Next*, and stopping a clone never hurts the source.
    - When you start or stop mid-chat, every existing `RTCRtpSender` gets `replaceTrack()`, so the stranger switches feeds without reconnecting.
    - The stranger's incoming tracks are captured for your guests.
    - It also runs the compositor and the audio mixer, and holds one WebRTC connection per guest.
  - **Isolated world** (`extension/content/bridge.js`) runs **PeerJS** (signalling + a JSON control channel per guest), storage and the popup bridge. Keeping PeerJS here matters: it bundles *webrtc-adapter*, which rewrites `RTCPeerConnection`/`getUserMedia` on load, and in the isolated world those rewrites can't touch Ome.tv's page.
- **Compositor:** draws every camera onto a 1280×720 canvas and sends `captureStream(30)` to Ome.tv.
  - Grid layout: `cols = ceil(√n)`, `rows = ceil(n/cols)`, last row centred. Videos are cover-fitted, with spring-animated tiles, rounded corners and name pills.
  - Spotlight: the active speaker is picked from an `AnalyserNode` per mic, smoothed with ~800 ms hysteresis.
  - The frame loop is driven by a **Web Worker timer**, so it keeps running when the tab is in the background.
- **Audio:** one Web Audio graph. The Ome.tv mix contains everyone. Each guest gets a **mix-minus**: the stranger plus everyone *except themselves*.
- **Per guest, one WebRTC connection** with 3 fixed tracks (guest mic/cam → host; mix-minus, group preview and stranger video → guest). It's negotiated once; afterwards only `replaceTrack()`. The host is always the offerer, so there's no offer/answer collision.
- **Room code = the host's PeerJS id** (`crewcam-xxxxxxxx`). The invite is `join.html#room=…`. The code sits after `#`, so it never reaches GitHub's servers.
- **Adaptive quality:** guests are asked for 1280×720@30 with 2 people, 960×540@24 with 3, and 640×360@20 with 4+ (`constraints` message; tiers in `config.js`).
- **Control protocol** (JSON over the PeerJS DataConnection): `hello{name}`, `welcome`, `roster`, `mute{id,kind}`, `kick{id}`, `layout{mode}`, `spotlight{id}`, `constraints{w,h,fps}`, `full`, `bye`, plus `sdp`/`ice` for the media connection.
- **Disconnects:**
  - A guest who drops keeps their tile ("Reconnecting…") for 20 s and rejoins into it automatically.
  - If you reload the Ome.tv tab, the crew restarts by itself on the same link and guests reconnect.

### About Ome.tv's Content-Security-Policy
You asked me to check whether Ome.tv's CSP `connect-src` would block PeerJS signalling, and if so add a `declarativeNetRequest` rule. I couldn't fetch ome.tv from the sandbox I built this in, so I couldn't read its real headers. Instead the design doesn't depend on it:
- **Signalling runs in the isolated content-script world, which the page's CSP does not apply to.** WebRTC media connections aren't covered by `connect-src` either.
- The only CSP-sensitive piece is the background-proof timer, a `blob:` Web Worker. If a CSP blocks it, CrewCam falls back automatically to a timer driven by the AudioContext clock, which also keeps running in background tabs.
- Both paths are tested against a deliberately strict CSP (`default-src 'self'`, no foreign `connect-src`, no `blob:` workers) on the mock page.

So **no declarativeNetRequest rule was needed and none is included**. CrewCam doesn't modify any Ome.tv headers. A DNR rule couldn't do it surgically anyway: it can only remove the whole CSP header, not relax one directive. To see Ome.tv's policy yourself: DevTools (F12) → **Network** → click the first `ome.tv` request → **Response Headers** → `content-security-policy`.

## 6. Known limits

- **Up to 6 people** (host + 5). The host's upload carries the stranger's video, the group preview and an audio mix *to each guest*, and the host's CPU encodes all of it. Expect up to ~2 Mbit/s upload per guest (stranger video ≤1.5 + group preview ≤0.6 + audio). On slow upload links, use fewer people.
- **The host's computer does the work.** A laptop on battery may get warm with 6 people.
- Video is peer-to-peer. Without TURN, some mobile or corporate networks can't connect (see §4).
- The public PeerJS server is free and shared, and occasionally slow or down. You can run your own (`npx peerjs --port 9000`) and point `config.js → peer` at it.
- If Ome.tv changes how it gets the camera (for example, moving the video chat into an iframe), the hooks may need updating.
- Desktop Safari/Firefox can **join as guests**, but the **host** must use Chrome (or Edge/Brave, untested).
- iPhone guests need iOS 15+ (Safari or Chrome). Locking the screen pauses their camera; it resumes on unlock.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| Popup says "Open Ome.tv to start a crew" while you're on ome.tv | Reload the Ome.tv tab (F5). The extension was loaded or reloaded after the tab opened. |
| Yellow "YOUR-GITHUB-USERNAME" warning | Do step 2d. |
| "Click once anywhere on the Ome.tv page to enable crew audio" | Browsers block audio until you click the page. Click anywhere on ome.tv. |
| The stranger sees only you / your normal camera | Start the crew, then press **Next**. Make sure the floating panel shows a green dot. |
| Guest stuck on "Waiting for the host…" | The crew isn't started, or the link is from an old room ("New link" makes the old link stop working). |
| Guest stuck on "Connecting…" / "Reconnecting…" | Their network blocks direct connections. Add TURN (§4). |
| Guest sees "This crew is full" | Raise **Max people** in the popup (up to 6). |
| Echo / the stranger hears themselves | You (host) are on speakers. Use headphones. |
| Phone says camera blocked | Address bar "aA"/lock icon → Website settings → allow Camera and Microphone, then reload. |
| "Room code still in use, retrying…" | Normal for a few seconds after reloading the tab. The old connection is timing out. |
| Something's odd | Ome.tv tab → F12 → Console. CrewCam logs start with `[CrewCam]`. Guests: same on `join.html`. |

## Repo layout

```
config.js            ← the only file you edit (then run sync-config.cmd)
sync-config.cmd/.sh  copies config.js into extension/ and web/
extension/           the Chrome extension (Load unpacked → this folder)
  manifest.json
  page/              MAIN-world scripts: hijack, compositor, audio, session, panel, main
  content/bridge.js  isolated world: PeerJS signalling, storage, popup bridge
  popup/             toolbar popup
  vendor/            bundled PeerJS + QR code library (no remote code)
web/                 guest join page → deployed to GitHub Pages
test/                mock Ome.tv, fake stranger, test launcher, checklist, automated tests
.github/workflows/   GitHub Pages deploy
```
