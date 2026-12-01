/* Phase 2: PeerJS signalling + one guest + grid of 2. */
import { launch, startWebServer, startPeerServer, waitFor, sleep, saveDataUrl, watchdog, openGuest, guestState, WEB_PORT } from './lib.mjs';
import fs from 'node:fs';
watchdog(120000);

const OUT = process.env.OUT || '/tmp/crewcam-shots';
fs.mkdirSync(OUT, { recursive: true });
const csp = process.argv[2] || '';
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) process.exitCode = 1; };

const web = await startWebServer();
const peer = await startPeerServer();
const { ctx } = await launch();
const host = await ctx.newPage();
const logs = [];
host.on('console', (m) => logs.push(`[host ${m.type()}] ${m.text()}`));
const CC = (fn, arg) => host.evaluate(([f, a]) => new Function('CC', 'a', 'return (' + f + ')(CC, a)')(window[Symbol.for('crewcam')], a), [fn.toString(), arg]);

try {
  await host.goto(`http://127.0.0.1:${WEB_PORT}/test/mock-ometv.html${csp ? '?csp=' + csp : ''}`);
  await host.frameLocator('#stranger').locator('body').waitFor();
  await sleep(500);
  // Start the crew BEFORE the chat this time (the other order is covered in phase 1)
  const st = await CC((CC) => CC.api.start());
  await waitFor(() => CC((CC) => CC.api.getState().signal === 'online'), { what: 'room online' });
  ok(true, `room online (${csp ? 'CSP=' + csp : 'no CSP'}) · timer=${(await CC((CC) => CC.api.getState())).timer} · link ${st.link}`);
  await host.evaluate(() => mock.start());

  const g1 = await openGuest(ctx, st.link, 'Alex', 210);
  g1.on('console', (m) => logs.push(`[alex ${m.type()}] ${m.text()}`));
  const gs = await waitFor(async () => { const s = await guestState(g1); return s.media === 'connected' && s.roster.participants.length === 2 && s; }, { what: 'guest connected', timeout: 20000 });
  ok(true, `guest connected: id=${gs.myId}, roster=${gs.roster.participants.map((p) => p.name).join(', ')}`);

  const hs = await waitFor(async () => { const s = await CC((CC) => CC.api.getState()); return s.participants.length === 2 && s.participants[1].state === 'connected' && s; }, { what: 'host sees guest' });
  ok(true, 'host roster: ' + hs.participants.map((p) => `${p.name}(${p.state})`).join(', '));

  const gv = await waitFor(async () => { const s = await guestState(g1); return s.stranger !== '0x0' && s.grid !== '0x0' && s; }, { what: 'guest return feeds', timeout: 20000 });
  ok(true, `guest receives stranger ${gv.stranger} + grid ${gv.grid}`);
  const audio = await g1.evaluate(() => { const a = document.getElementById('returnAudio'); return a.srcObject ? a.srcObject.getAudioTracks().length : 0; });
  ok(audio === 1, 'guest receives mix-minus audio track');
  ok(gv.roster.strangerPresent === true, 'guest knows a stranger is present');

  // the stranger should see two tiles: wait for the guest tile to be drawn
  await sleep(2500);
  const sv = await host.evaluate(() => mock.strangerView());
  saveDataUrl(sv.thumb, `${OUT}/p2-stranger-sees.jpg`);
  ok(sv.width > 0, `stranger receives ${sv.width}x${sv.height}`);
  const tiles = await CC((CC) => [...CC.api._session().comp.tiles.values()].map((t) => `${t.id}:${t.video.videoWidth}x${t.video.videoHeight}`));
  ok(tiles.length === 2 && tiles.every((t) => !t.endsWith(':0x0')), 'compositor tiles: ' + tiles.join(' '));

  await g1.setViewportSize({ width: 390, height: 844 });   // iPhone-ish
  await sleep(800);
  await g1.screenshot({ path: `${OUT}/p2-guest-phone.png` });
  const hcanvas = await CC((CC) => CC.api._session().comp.canvas.toDataURL('image/jpeg', 0.7));
  saveDataUrl(hcanvas, `${OUT}/p2-composite.jpg`);

  // Next on Ome.tv: guest keeps its connection, gets the new stranger
  await host.evaluate(() => mock.next());
  await sleep(3000);
  const after = await guestState(g1);
  ok(after.media === 'connected' && after.stranger !== '0x0', `after Next: guest still connected, stranger ${after.stranger}`);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  if (process.exitCode || process.env.VERBOSE) console.log(logs.filter((l) => !/Failed to load/.test(l)).slice(-40).join('\n'));
  await Promise.race([ctx.close(), sleep(5000)]);
  web.close(); peer.close();
  process.exit(process.exitCode || 0);
}
