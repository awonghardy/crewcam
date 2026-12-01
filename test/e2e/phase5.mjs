/* Phase 5: popup + in-page panel + join page UI, light & dark screenshots. */
import { launch, startWebServer, startPeerServer, waitFor, sleep, watchdog, openGuest, guestState, WEB_PORT } from './lib.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
watchdog(200000);

const OUT = process.env.OUT || '/tmp/crewcam-shots';
fs.mkdirSync(OUT, { recursive: true });
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) process.exitCode = 1; };

/** Chrome's id for an unpacked extension = sha256(path) mapped to a–p. */
const extId = (dir) => [...crypto.createHash('sha256').update(fs.realpathSync(dir)).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const web = await startWebServer();
const peer = await startPeerServer();
const { ctx, ext } = await launch();
const host = await ctx.newPage();
const errors = [];
host.on('pageerror', (e) => errors.push('host: ' + e.message));

try {
  await host.goto(`http://127.0.0.1:${WEB_PORT}/test/mock-ometv.html`);
  await host.frameLocator('#stranger').locator('body').waitFor();
  await host.waitForFunction(() => !!document.getElementById('crewcam-panel-host'));
  ok(true, 'floating panel injected');
  await host.evaluate(() => mock.start());

  // popup, opened as a tab and pointed at the mock tab
  const id = extId(ext);
  const popup = await ctx.newPage();
  popup.on('pageerror', (e) => errors.push('popup: ' + e.message));
  await popup.setViewportSize({ width: 360, height: 760 });
  await popup.goto(`chrome-extension://${id}/popup/popup.html`);
  const tabId = await popup.evaluate(async () => {
    for (const t of await chrome.tabs.query({})) {
      try { const r = await chrome.tabs.sendMessage(t.id, { type: 'crewcam-cmd', cmd: 'getState', args: [] }); if (r && r.ok) return t.id; } catch (_) {}
    }
    return null;
  });
  ok(tabId != null, 'popup reached the Ome.tv tab through the content-script bridge');
  await popup.goto(`chrome-extension://${id}/popup/popup.html?tab=${tabId}`);
  await popup.waitForSelector('#main:not([hidden])');
  ok(await popup.locator('#qr svg').count() === 1, 'QR code rendered');
  await popup.screenshot({ path: `${OUT}/p5-popup-idle-light.png`, fullPage: true });

  // Start from the popup
  await popup.click('#startBtn');
  await waitFor(() => popup.evaluate(() => /Live/.test(document.getElementById('sub').textContent)), { what: 'popup shows live', timeout: 15000 });
  ok(true, 'Start from popup → "' + await popup.textContent('#sub') + '"');
  const link = await popup.textContent('#linkText');

  const guests = [];
  for (const [n, h] of [['Alex', 0], ['Sam', 60], ['Kim', 210]]) guests.push(await openGuest(ctx, link, n, h));
  await waitFor(async () => (await popup.locator('#people li').count()) === 4 && !(await popup.textContent('#people')).includes('Joining'), { what: 'popup lists 4', timeout: 25000 });
  ok(true, 'popup lists: ' + (await popup.locator('#people li b').allTextContents()).join(', '));
  await guests[2].evaluate(() => window.__setTalking(true));
  await sleep(1500);

  // mute Sam from the popup
  await popup.locator('#people li').nth(2).locator('.ib').first().click();
  await waitFor(async () => (await guestState(guests[1])).roster.participants.find((p) => p.name === 'Sam').audioMuted, { what: 'Sam muted via popup', timeout: 5000 });
  ok(true, 'popup mute button → Sam muted');

  // layout segmented control
  await popup.click('#layout button[data-mode="spotlight"]');
  await waitFor(() => host.evaluate(() => window[Symbol.for('crewcam')].api.getState().layout === 'spotlight'), { what: 'spotlight via popup' });
  ok(true, 'popup layout picker → spotlight');
  await sleep(1200);
  await popup.screenshot({ path: `${OUT}/p5-popup-live-light.png`, fullPage: true });
  await popup.emulateMedia({ colorScheme: 'dark' });
  await sleep(300);
  await popup.screenshot({ path: `${OUT}/p5-popup-live-dark.png`, fullPage: true });
  await popup.click('#layout button[data-mode="grid"]');

  // max people stepper
  await popup.click('#maxMinus');
  await waitFor(async () => (await popup.textContent('#maxVal')) === '5', { what: 'max 5' });
  ok(true, 'max people stepper → 5');

  // panel + mock page
  await host.bringToFront();
  await sleep(1500);
  await host.screenshot({ path: `${OUT}/p5-mock-with-panel-light.png` });
  await host.emulateMedia({ colorScheme: 'dark' });
  await sleep(500);
  await host.screenshot({ path: `${OUT}/p5-mock-with-panel-dark.png` });

  // guest UI on a phone, both schemes
  const g = guests[0];
  await g.bringToFront();
  await g.setViewportSize({ width: 390, height: 844 });
  await sleep(1000);
  await g.screenshot({ path: `${OUT}/p5-guest-call.png` });

  const fresh = await ctx.newPage();
  await fresh.setViewportSize({ width: 390, height: 844 });
  await fresh.goto(link);
  await fresh.fill('#nameInput', 'Robin');
  await sleep(500);
  await fresh.screenshot({ path: `${OUT}/p5-guest-setup-light.png` });
  await fresh.emulateMedia({ colorScheme: 'dark' });
  await sleep(400);
  await fresh.screenshot({ path: `${OUT}/p5-guest-setup-dark.png` });
  await fresh.click('#continueBtn');
  await fresh.waitForSelector('#s-preview[data-active]');
  await sleep(800);
  const tr = await fresh.evaluate(() => document.getElementById('previewVideo').srcObject.getTracks().map((t) => t.kind + ':' + t.readyState));
  ok(tr.includes('video:live'), 'plain guest (Chrome fake camera) preview tracks: ' + tr.join(', '));
  await fresh.screenshot({ path: `${OUT}/p5-guest-preview-dark.png` });

  // stop from the panel
  await host.evaluate(() => window[Symbol.for('crewcam')].api.stop());
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  console.error('FAILED:', e.message);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await Promise.race([ctx.close(), sleep(5000)]);
  web.close(); peer.close();
  process.exit(process.exitCode || 0);
}
