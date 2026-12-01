/* Phase 4: control protocol (mute/kick/layout/spotlight/full/bye), host reload resume. */
import { launch, startWebServer, startPeerServer, waitFor, sleep, saveDataUrl, watchdog, openGuest, guestState, WEB_PORT } from './lib.mjs';
import fs from 'node:fs';
watchdog(240000);

const OUT = process.env.OUT || '/tmp/crewcam-shots';
fs.mkdirSync(OUT, { recursive: true });
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) process.exitCode = 1; };

const web = await startWebServer();
const peer = await startPeerServer();
const { ctx } = await launch();
const host = await ctx.newPage();
const logs = [];
host.on('console', (m) => logs.push(`[host ${m.type()}] ${m.text()}`));
const CC = (fn, arg) => host.evaluate(([f, a]) => new Function('CC', 'a', 'return (' + f + ')(CC, a)')(window[Symbol.for('crewcam')], a), [fn.toString(), arg]);
const state = () => CC((CC) => CC.api.getState());
const composite = async (file) => saveDataUrl(await CC((CC) => CC.api._session().comp.canvas.toDataURL('image/jpeg', 0.7)), `${OUT}/${file}`);
const ended = (p) => p.evaluate(() => document.querySelector('#s-ended[data-active]') ? document.getElementById('endTitle').textContent : null);
const tileOf = (id) => CC((CC, id) => { const t = CC.api._session().comp.tiles.get(id); return t && { videoOff: t.videoOff, audioMuted: t.audioMuted, status: t.status }; }, id);

try {
  await host.goto(`http://127.0.0.1:${WEB_PORT}/test/mock-ometv.html`);
  await host.frameLocator('#stranger').locator('body').waitFor();
  await host.evaluate(() => mock.start());
  await CC((CC) => CC.api.setMaxPeople(3));
  const st = await CC((CC) => CC.api.start());
  await waitFor(async () => (await state()).signal === 'online', { what: 'room online' });

  const A = await openGuest(ctx, st.link, 'Ana', 0);
  await waitFor(async () => (await guestState(A)).media === 'connected', { what: 'Ana', timeout: 20000 });
  const B = await openGuest(ctx, st.link, 'Ben', 210);
  await waitFor(async () => (await guestState(B)).media === 'connected', { what: 'Ben', timeout: 20000 });
  const ids = Object.fromEntries((await state()).participants.map((p) => [p.name, p.id]));
  ok(true, 'Ana + Ben connected: ' + JSON.stringify(ids));

  // max people = 3 → a 4th person is turned away
  const C = await openGuest(ctx, st.link, 'Cy', 120);
  const cEnd = await waitFor(() => ended(C), { what: 'Cy rejected', timeout: 15000 });
  ok(/full/i.test(cEnd), 'max 3: 4th guest sees "' + cEnd + '"');
  await C.close();

  // host mutes Ben's mic → Ben is told, tile shows muted, mix silent
  await CC((CC, id) => CC.api.mute(id, 'audio', true), ids.Ben);
  await sleep(800);
  const bs = await guestState(B);
  const toastText = await B.evaluate(() => document.getElementById('toast').textContent);
  ok((await tileOf(ids.Ben)).audioMuted && /muted your microphone/.test(toastText), 'host mute(audio) → tile muted, Ben told: "' + toastText + '"');
  const gainNow = await CC((CC, id) => CC.api._session().audio.parts.get(id).gain.gain.value, ids.Ben);
  ok(gainNow < 0.01, 'Ben removed from the Ome.tv mix (gain ' + gainNow.toFixed(3) + ')');
  await CC((CC, id) => CC.api.mute(id, 'audio', false), ids.Ben);

  // host hides Ben's camera → placeholder tile
  await CC((CC, id) => CC.api.mute(id, 'video', true), ids.Ben);
  await sleep(600);
  ok((await tileOf(ids.Ben)).videoOff, 'host mute(video) → Ben shown as placeholder');
  await composite('p4-ben-hidden.jpg');
  await CC((CC, id) => CC.api.mute(id, 'video', false), ids.Ben);

  // Ana mutes herself from her phone → host sees it
  await A.click('#cMic');
  await waitFor(async () => (await state()).participants.find((p) => p.name === 'Ana').audioMuted, { what: 'Ana self-mute visible', timeout: 5000 });
  ok((await tileOf(ids.Ana)).audioMuted, 'guest self-mute → host roster + tile show muted mic');
  await A.click('#cCam');
  await waitFor(async () => (await tileOf(ids.Ana)).videoOff, { what: 'Ana cam off', timeout: 5000 });
  ok(true, 'guest camera off → placeholder tile');
  await A.click('#cMic'); await A.click('#cCam');

  // spotlight: pin Ben
  await CC((CC) => CC.api.setLayout('spotlight'));
  await CC((CC, id) => CC.api.setSpotlight(id), ids.Ben);
  await sleep(1500);
  const focus = await CC((CC) => CC.api._session().comp.focusId);
  ok(focus === ids.Ben, 'spotlight pinned on Ben');
  await composite('p4-spotlight-ben.jpg');
  await CC((CC) => CC.api.setSpotlight(null));
  await CC((CC) => CC.api.setLayout('grid'));

  // kick Ana → she sees it, can't come back
  await CC((CC, id) => CC.api.kick(id), ids.Ana);
  const aEnd = await waitFor(() => ended(A), { what: 'Ana kicked', timeout: 8000 });
  ok(/Removed/.test(aEnd), 'kick → Ana sees "' + aEnd + '"');
  ok((await A.evaluate(() => document.getElementById('rejoinBtn').hidden)), 'kicked guest has no Rejoin button');
  await waitFor(async () => (await state()).participants.length === 2, { what: 'roster 2 after kick' });
  ok(true, 'host roster back to 2');

  // host reloads the tab: crew auto-resumes on the same room; Ben reconnects alone
  const room = (await state()).roomId;
  await host.reload();
  await host.frameLocator('#stranger').locator('body').waitFor();
  const resumed = await waitFor(async () => { const s = await state(); return s.phase === 'live' && s.signal === 'online' && s; }, { what: 'auto-resume', timeout: 30000 });
  ok(resumed.roomId === room, 'host reload → crew resumed on the same room ' + room);
  await waitFor(async () => { const s = await state(); return s.participants.length === 2 && s.participants[1].state === 'connected'; }, { what: 'Ben back', timeout: 30000 });
  ok(true, 'Ben reconnected automatically after host reload');
  await host.evaluate(() => mock.start());
  await waitFor(async () => (await guestState(B)).roster.strangerPresent, { what: 'stranger after resume', timeout: 10000 });
  ok(true, 'new chat after resume: Ben gets the stranger again');

  // host stops the crew → Ben told
  await CC((CC) => CC.api.stop());
  const bEnd = await waitFor(() => ended(B), { what: 'Ben bye', timeout: 8000 });
  ok(/ended/.test(bEnd), 'host Stop → Ben sees "' + bEnd + '"');
  await host.bringToFront();
  const sv = await waitFor(async () => { const v = await host.evaluate(() => mock.strangerView()); return v.fps > 3 && v; }, { what: 'stranger still fine' });
  const labels = await host.evaluate(() => mock.pc.getSenders().map((s) => s.track && s.track.label));
  ok(labels.every((l) => /fake/i.test(l)), 'Ome.tv senders back on the real devices: ' + labels.join(', '));
  ok(!(await CC((CC) => CC.hijack.isActive())), `after Stop the stranger still receives video (${sv.width}x${sv.height}) from the real camera`);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  if (process.exitCode || process.env.VERBOSE) console.log(logs.filter((l) => !/Failed to load/.test(l)).slice(-40).join('\n'));
  await Promise.race([ctx.close(), sleep(5000)]);
  web.close(); peer.close();
  process.exit(process.exitCode || 0);
}
