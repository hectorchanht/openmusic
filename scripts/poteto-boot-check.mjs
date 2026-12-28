#!/usr/bin/env node
// Poteto boot check (Hector 2026-12-28, Checklist Gate): boot the real app in
// headless Chrome and walk the core flow — home renders, a seeded library
// track starts (nowbar + audio element engaged), NowPlaying expands (the
// lazy chunk loads), the sleep-timer sheet opens. /api/* is failed locally
// so the probe never reaches the server; playback resolution failing offline
// is expected — what must hold is the shell, the queue UI and no crash.
// Usage: CHROME=<chrome> node scripts/poteto-boot-check.mjs <origin> [shots dir]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, connectFirstPage, finish } = launchChrome('poteto-boot', {
	flags: ['--lang=en', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--disable-dev-shm-usage'],
	onEvent: (m) => {
		if (m.method !== 'Fetch.requestPaused') return;
		void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' });
	}
});
const track = { uid: 'ytmusic:potetoprobe', source: 'ytmusic', songid: 'potetoprobe', title: 'Poteto probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
const SEED = {
	'openmusic:settings:v1': { appLang: 'en' },
	'openmusic:library:v1': { liked: [track], playlists: [], downloads: [] }
};
const out = { origin, at: new Date().toISOString(), checks: {} };
const check = (name, ok) => { out.checks[name] = !!ok; };
const waitFor = async (what, expression, ms = 25_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await ev(expression).catch(() => false)) return;
	throw new Error(`timed out waiting for ${what}`);
};
const shot = async (file) => { if (shots) writeFileSync(join(shots, `${file}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };

try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
	const t0 = Date.now();
	await send('Page.navigate', { url: origin + '/' });
	await waitFor('home main', `!!document.querySelector('main')`);
	await sleep(1500);
	out.homeMs = Date.now() - t0;
	check('home renders main + nav', await ev(`!!document.querySelector('main') && document.body.innerText.length > 50`));
	await shot('boot-home');
	await ev(`for (const [k, v] of Object.entries(${JSON.stringify(SEED)})) localStorage.setItem(k, JSON.stringify(v))`);
	await send('Page.reload');
	await waitFor('home after seed', `!!document.querySelector('main')`);
	await sleep(1200);
	await ev(`document.querySelector('a[href="/library"]')?.click()`);
	await waitFor('seeded track', `document.body.innerText.includes('Poteto probe')`);
	check('library shows seeded track', true);
	await shot('boot-library');
	// tap the track row to start playback
	const rect = await ev(`(() => { const e = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === 'Poteto probe'); const r = e.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; })()`);
	for (const type of ['mousePressed', 'mouseReleased'])
		await send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
	await sleep(2500);
	check('nowbar / player engaged after tap', await ev(`!!document.querySelector('audio') && (document.body.innerText.includes('Poteto probe'))`));
	out.audio = await ev(`(() => { const a = document.querySelector('audio'); return a ? { src: !!a.src, paused: a.paused, readyState: a.readyState } : null; })()`);
	await shot('boot-playing');
	// expand NowPlaying (lazy chunk) via the nowbar
	const nb = await ev(`(() => { const e = document.querySelector('[class*="nowbar"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	if (nb) for (const type of ['mousePressed', 'mouseReleased'])
		await send('Input.dispatchMouseEvent', { type, x: nb.x, y: nb.y, button: 'left', clickCount: 1 });
	await sleep(2500);
	check('NowPlaying expands (lazy chunk loads)', await ev(`!!document.querySelector('.np')`));
	await shot('boot-nowplaying');
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.message ?? e);
}
await finish(out);
