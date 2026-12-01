/* Phase 1: getUserMedia hijack + 1-person canvas passthrough on the mock page. */
import { launch, startWebServer, startPeerServer, waitFor, sleep, saveDataUrl, watchdog, WEB_PORT } from './lib.mjs';
watchdog(90000);
import fs from 'node:fs';

const OUT = process.env.OUT || '/tmp/crewcam-shots';
fs.mkdirSync(OUT, { recursive: true });
const csp = process.argv[2] || '';

const web = await startWebServer();
const peer = await startPeerServer();
const { ctx } = await launch();
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));

const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) process.exitCode = 1; };
const CC = (fn, arg) => page.evaluate(([f, a]) => new Function('CC', 'a', 'return (' + f + ')(CC, a)')(window[Symbol.for('crewcam')], a), [fn.toString(), arg]);

try {
  await page.goto(`http://127.0.0.1:${WEB_PORT}/test/mock-ometv.html${csp ? '?csp=' + csp : ''}`);
  await page.frameLocator('#stranger').locator('body').waitFor();
  ok(await CC((CC) => !!(CC && CC.hijack && CC.api)), 'content scripts injected into MAIN world');
  ok(await page.evaluate(() => RTCPeerConnection.name === 'RTCPeerConnection' && new RTCPeerConnection() instanceof RTCPeerConnection), 'patched RTCPeerConnection looks native');

  // 1. Inactive: passthrough to the real (fake-device) camera
  await page.evaluate(() => mock.start());
  const v0 = await waitFor(async () => { const v = await page.evaluate(() => mock.strangerView()); return v.fps > 5 && v; }, { what: 'stranger receiving real cam' });
  ok(true, `inactive: stranger receives real camera ${v0.width}x${v0.height} @ ${v0.fps}fps`);
  saveDataUrl(v0.thumb, `${OUT}/p1-0-real.jpg`);
  const label0 = await page.evaluate(() => mock.stream.getVideoTracks()[0].label);

  // 2. Start the crew MID-CHAT → replaceTrack on the live sender
  const st = await CC((CC) => CC.api.start());
  ok(st.phase === 'live', 'session live (phase=' + st.phase + ', signal=' + st.signal + ', err=' + st.error + ')');
  await waitFor(() => CC((CC) => CC.api.getState().signal === 'online'), { what: 'signal online' });
  ok(true, 'room registered on PeerJS server: ' + st.roomId);
  const v1 = await waitFor(async () => { const v = await page.evaluate(() => mock.strangerView()); return v.width === 1280 && v.fps > 5 && v; }, { what: 'stranger receiving composite' });
  ok(true, `mid-chat swap: stranger now receives ${v1.width}x${v1.height} @ ${v1.fps}fps`);
  saveDataUrl(v1.thumb, `${OUT}/p1-1-composite.jpg`);
  const s1 = await CC((CC) => ({ ...CC.hijack.stats, timer: CC.api.getState().timer }));
  ok(s1.replaced >= 2, `existing senders hot-swapped: ${s1.replaced}`);
  ok(!!s1.timer, 'render timer: ' + s1.timer);
  const label1 = await page.evaluate(() => mock.stream.getVideoTracks()[0].label);
  ok(label1 !== label0, `local preview swapped in place ("${label0}" → "${label1}")`);

  // 3. Next ×4: Ome.tv stops its tracks and calls getUserMedia again every time
  for (let i = 0; i < 4; i++) await page.evaluate(() => mock.next());
  const v2 = await waitFor(async () => { const v = await page.evaluate(() => mock.strangerView()); return v.strangerNo === 5 && v.width > 0 && v.fps > 5 && v; }, { what: 'after 4× Next' });
  saveDataUrl(v2.thumb, `${OUT}/p1-2-after-next.jpg`);
  const s2 = await CC((CC) => CC.hijack.stats);
  ok(s2.gumCrew === 4, `4× Next: getUserMedia served composite clones ${s2.gumCrew}× · stranger #${v2.strangerNo} sees ${v2.width}x${v2.height} @ ${v2.fps}fps`);
  const audioOk = await page.evaluate(() => { const t = mock.stream.getAudioTracks()[0]; return t && t.readyState === 'live'; });
  ok(audioOk, 'composite audio track is live after Next');

  // 4. Background tab: render loop must keep running
  const f0 = await CC((CC) => CC.api._session().comp.frames);
  const other = await ctx.newPage();
  await other.goto('about:blank');
  await other.bringToFront();
  await page.evaluate(() => document.visibilityState).then((v) => console.log('    (mock tab visibility: ' + v + ')'));
  await sleep(3000);
  const f1 = await CC((CC) => CC.api._session().comp.frames);
  ok(f1 - f0 > 60, `frames rendered in 3 s while another tab is in front: ${f1 - f0}`);
  await page.bringToFront();
  await other.close();

  // 5. Stop mid-chat → real camera again
  await CC((CC) => CC.api.stop());
  const v3 = await waitFor(async () => { const v = await page.evaluate(() => mock.strangerView()); return v.fps > 5 && v; }, { what: 'stranger back on real cam', timeout: 10000 });
  await sleep(1500);
  saveDataUrl((await page.evaluate(() => mock.strangerView())).thumb, `${OUT}/p1-3-stopped.jpg`);
  const s3 = await CC((CC) => CC.hijack.isActive());
  ok(!s3, `stopped mid-chat: hooks inactive, stranger receiving ${v3.width}x${v3.height}`);
  await page.evaluate(() => mock.next());
  const g = await page.evaluate(() => mock.stream.getVideoTracks()[0].label);
  ok(g === label0 || /fake/i.test(g), 'getUserMedia passes through again after stop: "' + g + '"');
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  const interesting = logs.filter((l) => /CrewCam|error|pageerror/i.test(l));
  if (process.exitCode || process.env.VERBOSE) console.log(interesting.slice(-40).join('\n'));
  await Promise.race([ctx.close(), sleep(5000)]);
  web.close();
  peer.close && peer.close();
  process.exit(process.exitCode || 0);
}
