# Testing CrewCam without Ome.tv

Get everything working here first, then try the real site.

## What's in this folder

| File | What it is |
|---|---|
| `mock-ometv.html` + `mock-ometv.js` | A fake "Ome.tv". It calls `getUserMedia`, shows your preview and sends it over an `RTCPeerConnection` to a fake stranger. **Next** works like Ome.tv's: it hangs up, **stops its tracks**, calls `getUserMedia` again and reconnects. The extension runs on this page exactly as it does on ome.tv. |
| `fake-stranger.html` | The "stranger", shown in an iframe on the mock page. It shows what it *receives* (your combined camera) and sends back a coloured "STRANGER #n" card plus a beeping tone, so guests have something in their return feed. It uses a normal, un-hooked `RTCPeerConnection`, like a real remote person. |
| `run-test-chrome.cmd` | **Windows:** opens a *separate* Chrome profile with a fake camera and mic, with the mock page and a join page. |
| `run-test-chrome.sh` | The same for macOS/Linux. |
| `e2e/` | Optional automated tests (Node.js + Playwright). You don't need these to use CrewCam. |

## Quick manual test on one computer (Windows)

1. Double-click **`test\run-test-chrome.cmd`**. A new Chrome window opens with its own test profile, so your normal Chrome isn't affected.
2. **First time only**, in that window:
   1. Go to `chrome://extensions` and switch on **Developer mode** (top right).
   2. Click **Load unpacked** and choose the **`extension`** folder.
   3. Click **Details** on CrewCam and switch on **Allow access to file URLs**. The mock page is a local file, so the extension needs this.
   4. Close the window and double-click `run-test-chrome.cmd` again.
3. On the **Mock Ome.tv** tab, click **Start**. You'll see Chrome's fake camera: a green pac-man with a timer. The stranger on the right receives it.
4. Click the CrewCam toolbar icon (pin it via the puzzle-piece menu), then click **Start crew**. The stranger's view switches to the grid. The floating glass panel at the bottom right shows the same preview.
5. Click **Copy link**.
   - If you've already deployed `/web` to GitHub Pages and set `joinPageUrl`, paste the link into new tabs of the same window.
   - If not, use the `join.html` tab the script opened and type the room code shown in the popup (e.g. `FE9V5BTK`).
6. Each tab you join from is one guest. Open as many as you like, up to the max-people limit.

> **Why a separate profile?** Chrome only obeys `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream` when it starts. If your normal Chrome is already open, the flags would be silently ignored. Recent Chrome versions also ignore `--load-extension`, which is why you load the extension by hand once in the test profile. The profile remembers it.
>
> The flags: `--use-fake-device-for-media-stream` replaces your camera with a test pattern and your mic with a beep. `--use-fake-ui-for-media-stream` auto-accepts the camera/mic permission prompt. `--autoplay-policy=no-user-gesture-required` lets audio play without a click.

All fake guests show the same green pac-man, because they share Chrome's one fake camera. Tell them apart by the name labels. Chrome can also play a video file as the fake camera with `--use-file-for-fake-video-capture=C:\path\clip.y4m`, but that's one file per browser.

## Manual test checklist

Tick these on the mock page first, then repeat the important ones on ome.tv.

**Basics**
- [ ] Without starting a crew, the mock page shows your real camera (CrewCam leaves Ome.tv alone when off).
- [ ] **Start crew** mid-chat: the stranger's view switches to the grid within ~1 s, without reconnecting.
- [ ] **Stop crew** mid-chat: the stranger's view goes back to your real camera.

**2 people (you + 1 guest)**
- [ ] The guest page asks for a name, then camera/mic, shows a mirrored preview with a moving mic meter, then **Join**.
- [ ] The stranger sees 2 tiles side by side. Your tile and the guest's are cropped, never stretched.
- [ ] The guest sees the stranger full-screen and the group grid as a small overlay (drag it to any corner, tap to enlarge).
- [ ] The guest hears the stranger and you, but **not themselves**.
- [ ] You hear the guest through your speakers or headphones.

**4 people**
- [ ] Grid is 2×2. The new tile grows in smoothly.
- [ ] Guests receive the lower quality tier. The guest console shows `quality {w: 640, h: 360, fps: 20}`.
- [ ] **Spotlight** layout: whoever talks gets the big tile after about a second, and others sit in a bottom strip. Pin someone with ☆ in the popup.
- [ ] Mute a guest's mic in the popup: their tile shows the red mic-slash, the stranger stops hearing them, and they see "The host muted your microphone".
- [ ] Hide a guest's camera: their tile shows their initials.

**6 people**
- [ ] Grid is 3×2. A 7th person (or more than the max-people setting) sees "This crew is full".
- [ ] The compositor stays smooth. Check Task Manager CPU on the host.

**A guest leaves mid-chat**
- [ ] Guest presses the red **Leave** button: their tile disappears at once and the others slide over.
- [ ] Guest closes the tab: the tile disappears within a moment.
- [ ] Guest loses network (turn Wi-Fi off for 5 s, then on): the tile shows "Reconnecting…", then they're back in the same tile. If they're gone longer than 20 s, the tile is removed.
- [ ] Kick someone (✕ in the popup): they see "Removed from the crew" and can't rejoin until you stop and restart the crew.

**Pressing Next repeatedly**
- [ ] Press **Next** 10× quickly. Every new stranger gets the grid, the guests keep their connection, and the stranger in their view changes.
- [ ] After that, "getUserMedia calls" on the mock page has gone up. Each call got fresh clone tracks.

**Host tab in the background**
- [ ] With a crew running and a chat open, switch to another tab for 30 s. Guests (and the stranger view, when you come back) never froze: the grid's clock and moving dots keep moving.
- [ ] Minimise the whole window for 30 s and check the same thing.

**Host reload**
- [ ] Reload the host tab (F5) while guests are connected. The crew restarts by itself on the same link within a few seconds and guests reconnect without doing anything.

**Phone guest on mobile data**
- [ ] On a phone with Wi-Fi **off** (4G/5G), open the link (via QR code from the popup) in Safari (iPhone) or Chrome (Android).
- [ ] Join works. The flip-camera button appears and switches front/back.
- [ ] Lock the phone for 10 s and unlock: the camera comes back.
- [ ] If the phone stays on "Connecting…" forever, the mobile network blocks direct connections. Add TURN credentials (see the main README → TURN) and try again.

## Automated tests (optional, needs Node.js 18+)

```bash
cd test/e2e
npm install
npx playwright install chromium
npm test
```

This starts a local PeerJS server and a local web server, loads the unpacked extension into Chromium with fake devices, and runs phases 1–5:

1. Hooks and the 1-person composite.
2. One guest, plus a run under a very strict page CSP.
3. 2→6 guests, layouts, Ome.tv mix and mix-minus checked by FFT, leave/drop/reconnect.
4. Mute/kick/layout/spotlight/full, host reload resume.
5. Popup and panel UI.

Screenshots go to `/tmp/crewcam-shots` (set `OUT=…` to change it).
