/* Phase 3: N guests, grid layout, audio mixing, mix-minus return feeds, leaving. */
import { launch, startWebServer, startPeerServer, waitFor, sleep, saveDataUrl, watchdog, openGuest, guestState, WEB_PORT } from './lib.mjs';
import fs from 'node:fs';
watchdog(240000);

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
const composite = async (file) => saveDataUrl(await CC((CC) => CC.api._session().comp.canvas.toDataURL('image/jpeg', 0.7)), `${OUT}/${file}`);

// Each guest's fake mic is a sine at 200 + hue Hz (see lib.mjs).
const GUESTS = [['Alex', 0], ['Sam', 60], ['Jo', 120], ['Kim', 210], ['Lee', 300]];
const freq = (hue) => 200 + hue;

/** Peak magnitudes (dB) at given frequencies of a MediaStream in a page. */
async function spectrum(page, getStreamJs, freqs) {
  return page.evaluate(async ([getStreamJs, freqs]) => {
    const stream = new Function('return ' + getStreamJs)();
    const ac = new AudioContext();
    // remote WebRTC audio needs a media element to flow into Web Audio (Chrome)
    const el = new Audio(); el.muted = true; el.srcObject = stream; el.play().catch(() => {});
    const an = ac.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0.6;
    ac.createMediaStreamSource(stream).connect(an);
    await new Promise((r) => setTimeout(r, 1500));
    const buf = new Float32Array(an.frequencyBinCount);
    an.getFloatFrequencyData(buf);
    const binHz = ac.sampleRate / an.fftSize;
    const at = (f) => { let m = -200; for (let b = Math.floor(f / binHz) - 2; b <= Math.ceil(f / binHz) + 2; b++) m = Math.max(m, buf[b]); return Math.round(m); };
    const out = Object.fromEntries(freqs.map((f) => [f, at(f)]));
    ac.close();
    return out;
  }, [getStreamJs, freqs]);
}

try {
  await host.goto(`http://127.0.0.1:${WEB_PORT}/test/mock-ometv.html${csp ? '?csp=' + csp : ''}`);
  await host.frameLocator('#stranger').locator('body').waitFor();
  await host.evaluate(() => mock.start());
  const st = await CC((CC) => CC.api.start());
  await waitFor(() => CC((CC) => CC.api.getState().signal === 'online'), { what: 'room online' });

  const guests = [];
  for (const [name, hue] of GUESTS) {
    const p = await openGuest(ctx, st.link, name, hue);
    p.on('console', (m) => logs.push(`[${name} ${m.type()}] ${m.text()}`));
    guests.push({ name, hue, page: p });
    const n = guests.length + 1;
    await waitFor(async () => { const s = await CC((CC) => CC.api.getState()); return s.participants.length === n && s.participants.every((x) => x.state === 'connected') && s; }, { what: `${n} connected`, timeout: 25000 });
    await sleep(1200);
    await composite(`p3-grid-${n}.jpg`);
    const q = (await CC((CC) => CC.api.getState())).quality;
    ok(true, `${n} people connected · quality tier sent to guests: ${q.w}x${q.h}@${q.fps}`);
  }

  // All guests' views
  for (const g of guests) {
    const s = await waitFor(async () => { const s = await guestState(g.page); return s.media === 'connected' && s.stranger !== '0x0' && s.grid !== '0x0' && s; }, { what: g.name + ' feeds', timeout: 20000 });
    ok(s.quality.w === 640 && s.roster.participants.length === 6, `${g.name}: stranger ${s.stranger}, grid ${s.grid}, quality ${s.quality.w}x${s.quality.h}@${s.quality.fps}`);
  }

  // Audio: everybody talks at once
  for (const g of guests) await g.page.evaluate(() => window.__setTalking(true));
  await sleep(1500);
  const allF = GUESTS.map(([, h]) => freq(h));

  const ome = await spectrum(host, "window[Symbol.for('crewcam')].api._session().audio.omeMix.stream", allF);
  ok(allF.every((f) => ome[f] > -60), 'Ome.tv mix contains every guest: ' + JSON.stringify(ome));

  for (const g of guests.slice(0, 3)) {
    // 230/290/365 Hz are between the tones: that's the codec's noise floor.
    const sp = await spectrum(g.page, "document.getElementById('returnAudio').srcObject", [...allF, 440, 230, 290, 365]);
    const own = sp[freq(g.hue)];
    const floor = Math.max(sp[230], sp[290], sp[365]);
    const others = allF.filter((f) => f !== freq(g.hue)).map((f) => sp[f]);
    ok(own <= floor + 6 && own < Math.min(...others) - 15, `${g.name} mix-minus: own ${freq(g.hue)}Hz=${own}dB (noise floor ${floor}dB), others ${Math.min(...others)}…${Math.max(...others)}dB, stranger 440Hz=${sp[440]}dB`);
  }
  for (const g of guests) await g.page.evaluate(() => window.__setTalking(false));

  // Active speaker: only Kim talks
  const kim = guests.find((g) => g.name === 'Kim');
  await kim.page.evaluate(() => window.__setTalking(true));
  const spk = await waitFor(async () => { const s = await CC((CC) => CC.api.getState()); const p = s.participants.find((x) => x.id === s.speaker); return p && p.name === 'Kim' && p; }, { what: 'Kim as speaker', timeout: 8000 });
  ok(true, 'active speaker detected: ' + spk.name);
  await CC((CC) => CC.api.setLayout('spotlight'));
  await sleep(1500);
  await composite('p3-spotlight-6.jpg');
  await CC((CC) => CC.api.setLayout('grid'));
  await kim.page.evaluate(() => window.__setTalking(false));

  // A guest closes their tab mid-chat (no "bye"): tile → reconnecting → removed after grace
  const jo = guests.find((g) => g.name === 'Jo');
  await jo.page.close({ runBeforeUnload: false });
  await sleep(1500);
  const s1 = await CC((CC) => CC.api.getState());
  const joState = s1.participants.find((p) => p.name === 'Jo');
  ok(!joState || joState.state === 'reconnecting', `Jo closed tab → ${joState ? joState.state : 'removed (pagehide bye)'}`);
  await waitFor(async () => (await CC((CC) => CC.api.getState())).participants.length === 5, { what: 'Jo removed', timeout: 15000 });
  await sleep(1200);
  await composite('p3-grid-after-leave-5.jpg');
  ok(true, 'Jo removed, grid re-laid out to 5');

  // A guest uses the Leave button
  const lee = guests.find((g) => g.name === 'Lee');
  await lee.page.click('#cLeave');
  await waitFor(async () => (await CC((CC) => CC.api.getState())).participants.length === 4, { what: 'Lee removed', timeout: 5000 });
  ok(true, 'Lee pressed Leave → removed immediately');

  // Network drop: Alex's connections die without "bye" → host shows "Reconnecting…",
  // Alex's page reconnects by itself into the SAME tile.
  const alex = guests[0];
  const before = (await CC((CC) => CC.api.getState())).participants.find((p) => p.name === 'Alex').id;
  await alex.page.evaluate(() => window.crewcamGuest.simulateDrop());
  const mid = await waitFor(async () => { const p = (await CC((CC) => CC.api.getState())).participants.find((x) => x.name === 'Alex'); return p && p.state !== 'connected' && p; }, { what: 'host notices drop', timeout: 8000 }).catch(() => null);
  ok(!!mid, 'host noticed Alex dropped → ' + (mid && mid.state));
  await waitFor(async () => { const s = await guestState(alex.page); return s.media === 'connected' && s; }, { what: 'Alex back', timeout: 20000 });
  await sleep(1000);
  const after = (await CC((CC) => CC.api.getState())).participants;
  console.log('    roster now: ' + after.map((p) => p.id + ':' + p.name + ':' + p.state).join(', '));
  ok(after.length === 4 && after.find((p) => p.name === 'Alex') && after.find((p) => p.name === 'Alex').id === before, `Alex auto-reconnected into the same tile (${before}), crew size ${after.length}`);

  // Next ×3 with 4 people
  const fbg = await CC(async (CC) => { const c = CC.api._session().comp; const a = c.frames; await new Promise((r) => setTimeout(r, 2000)); return (c.frames - a) / 2; });
  ok(fbg > 24, `compositor while host tab is NOT the front tab: ${fbg} fps`);
  await host.bringToFront();
  for (let i = 0; i < 3; i++) { await host.evaluate(() => mock.next()); await sleep(700); }
  await sleep(4000);
  const sv = await host.evaluate(() => mock.strangerView());
  saveDataUrl(sv.thumb, `${OUT}/p3-stranger-after-next.jpg`);
  const gsv = await guestState(guests[1].page);
  ok(sv.fps > 0 && gsv.stranger !== '0x0', `3× Next: stranger #${sv.strangerNo} gets ${sv.fps}fps; Sam still sees stranger ${gsv.stranger}`);
  const fr = await CC(async (CC) => { const c = CC.api._session().comp; const a = c.frames; await new Promise((r) => setTimeout(r, 2000)); return (c.frames - a) / 2; });
  ok(fr > 24, `compositor ${fr} fps (${(await CC((CC) => CC.api.getState())).timer})`);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  if (process.exitCode || process.env.VERBOSE) console.log(logs.filter((l) => !/Failed to load/.test(l)).slice(-50).join('\n'));
  await Promise.race([ctx.close(), sleep(5000)]);
  web.close(); peer.close();
  process.exit(process.exitCode || 0);
}
