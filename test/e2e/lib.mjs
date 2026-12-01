/*
 * Test plumbing (developers only):
 *   • a local PeerJS signalling server (so tests don't depend on the cloud),
 *   • a static file server for the repo that can add a strict CSP to the mock
 *     page and serves a test config.js,
 *   • Chromium with the unpacked extension + fake camera/mic.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const loadPw = () => { try { return require('playwright'); } catch { return require('/opt/node-tools/node_modules/playwright'); } };
export const { chromium } = loadPw();

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const WEB_PORT = 8080;
export const PEER_PORT = 9000;

/** config.js with local servers swapped in. */
export function testConfig() {
  return fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8')
    .replace(/joinPageUrl:\s*'[^']*'/, `joinPageUrl: 'http://127.0.0.1:${WEB_PORT}/web/join.html'`)
    .replace(/host:\s*'0\.peerjs\.com'/, "host: '127.0.0.1'")
    .replace(/port:\s*443/, `port: ${PEER_PORT}`)
    .replace(/secure:\s*true/, 'secure: false')
    .replace(/reconnectGraceMs:\s*\d+/, 'reconnectGraceMs: 8000');
}

export async function startPeerServer() {
  const express = require('express');
  const { ExpressPeerServer } = require('peer');
  const app = express();
  const server = http.createServer(app);
  app.use('/', ExpressPeerServer(server, { path: '/', key: 'peerjs', alive_timeout: 6000, allow_discovery: false }));
  return new Promise((r) => server.listen(PEER_PORT, '127.0.0.1', () => r(server)));
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

/** Static server. `?csp=strict` on the mock page adds a CSP header like a locked-down site. */
export function startWebServer(opts = {}) {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    if (p === '/web/config.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(testConfig());
    }
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('404'); }
    const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' };
    const csp = url.searchParams.get('csp');
    if (csp === 'strict' && p.endsWith('mock-ometv.html')) {
      // Very strict: no foreign connect-src, no blob: workers.
      headers['content-security-policy'] = "default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob: mediastream:; img-src 'self' data:";
    } else if (csp === 'connect' && p.endsWith('mock-ometv.html')) {
      headers['content-security-policy'] = "connect-src 'self'";
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => srv.listen(WEB_PORT, '127.0.0.1', () => r(srv)));
}

/** Copy of the extension with the test config. */
export function buildTestExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewcam-ext-'));
  fs.cpSync(path.join(ROOT, 'extension'), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.js'), testConfig());
  return dir;
}

export async function launch({ extension = true, video, noDevices = false } = {}) {
  const ext = extension ? buildTestExtension() : null;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crewcam-prof-'));
  const args = [
    ...(noDevices ? [] : ['--use-fake-device-for-media-stream']),   // noDevices: like a PC without a webcam
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ];
  if (video) args.push('--use-file-for-fake-video-capture=' + video);
  if (ext) args.push(`--disable-extensions-except=${ext}`, `--load-extension=${ext}`);
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, args,
    viewport: { width: 1280, height: 900 },
    permissions: ['camera', 'microphone'],
  });
  return { ctx, ext };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 15000, every = 250, what = 'condition' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(every);
  }
  throw new Error(`timeout waiting for ${what}: ${last && last.message || JSON.stringify(last)}`);
}

export function saveDataUrl(dataUrl, file) {
  fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
}

/** Kill the run if something hangs (a stuck browser shouldn't block CI forever). */
export function watchdog(ms = 120000) {
  setTimeout(() => { console.error(`WATCHDOG: test exceeded ${ms / 1000}s`); process.exit(2); }, ms).unref();
}

/**
 * Open a guest tab on the join page. A test-only init script replaces the
 * guest's camera with a coloured card showing their name (+ a tone as mic),
 * so tiles are easy to tell apart in screenshots.
 */
export async function openGuest(ctx, link, name, hue) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  [${name} pageerror] ${e.message}`));
  await page.addInitScript(([name, hue]) => {
    const real = MediaDevices.prototype.getUserMedia;
    MediaDevices.prototype.getUserMedia = async function (c) {
      const out = new MediaStream();
      if (c && c.video) {
        const cv = document.createElement('canvas'); cv.width = 640; cv.height = 480;
        const g = cv.getContext('2d');
        setInterval(() => {
          g.fillStyle = `hsl(${hue} 70% 45%)`; g.fillRect(0, 0, 640, 480);
          g.fillStyle = '#fff'; g.font = '700 64px sans-serif'; g.textAlign = 'center';
          g.fillText(name, 320, 250);
          g.beginPath(); g.arc(320 + Math.sin(performance.now() / 400) * 200, 380, 20, 0, 7); g.fill();
        }, 50);
        out.addTrack(cv.captureStream(20).getVideoTracks()[0]);
      }
      if (c && c.audio) {
        const ac = new AudioContext();
        const o = ac.createOscillator(); o.frequency.value = 200 + hue;
        const gn = ac.createGain(); gn.gain.value = 0.0;
        const d = ac.createMediaStreamDestination(); o.connect(gn).connect(d); o.start();
        window.__setTalking = (on) => gn.gain.setTargetAtTime(on ? 0.5 : 0, ac.currentTime, 0.02);
        out.addTrack(d.stream.getAudioTracks()[0]);
      }
      return out;
    };
  }, [name, hue]);
  await page.goto(link);
  await page.fill('#nameInput', name);
  await page.click('#continueBtn');
  await page.waitForSelector('#s-preview[data-active]');
  await page.click('#joinBtn');
  return page;
}

export const guestState = (page) => page.evaluate(() => window.crewcamGuest.state);
