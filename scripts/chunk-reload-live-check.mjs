#!/usr/bin/env node
// Live check of CHUNK-RELOAD-GATE in a real Chrome at 320x640: a page whose JS chunk answers 404 (as in the
// seconds after a deploy) reloads once by itself; a chunk that stays missing ends on the error page after
// exactly one reload; a sounding song is never cut; the last song is still seated after the reload.
// The 404s and every /api/* failure are made here, in the browser: the probe changes nothing on the server.
// Usage: node scripts/chunk-reload-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL. Takes under a minute.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const PAGE_CHUNK = /\/_app\/immutable\/nodes\/(?![012]\.)/; // 0 = root layout, 1 = error page, 2 = app layout
const ENTRY_CHUNK = /\/_app\/immutable\/entry\/start\./;
let missing = null, left = 0, loads = [], failed = [];
const { send, ev, connectFirstPage, finish } = launchChrome('chunk-reload', {
	flags: ['--lang=en', '--autoplay-policy=no-user-gesture-required'],
	onEvent: (m) => {
		if (m.method === 'Network.requestWillBeSent' && m.params.type === 'Document') loads.push(new URL(m.params.request.url).pathname);
		if (m.method !== 'Fetch.requestPaused') return;
		const { requestId, request } = m.params, path = new URL(request.url).pathname;
		if (path.startsWith('/api/')) return void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
		// A page can ask twice for one chunk (modulepreload + import), so a "missing" chunk is missing per page load.
		if (missing?.test(path) && loads.length <= left) { failed.push(path); return void send('Fetch.fulfillRequest', { requestId, responseCode: 404, responseHeaders: [{ name: 'content-type', value: 'text/html' }, { name: 'cache-control', value: 'no-store' }], body: '' }); }
		void send('Fetch.continueRequest', { requestId });
	}
});
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {}, seen: {} };
const check = (name, ok) => { out.checks[name] = !!ok; };
const until = async (expression, ms = 12_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression).catch(() => false)) return true;
	return false;
};
/** The chunk is missing for the first `n` page loads from here on. */
const breakChunk = (chunk, n) => { missing = chunk; left = n; loads = []; failed = []; };
const text = () => ev(`document.body.innerText.replace(/\\s+/g, ' ').trim().slice(0, 80)`);
const see = async (name) => {
	out.seen[name] = { loads: [...loads], missed: failed.length, path: await ev('location.pathname'), text: await text() };
	if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
};
const open = (path) => send('Page.navigate', { url: origin + path });
const SETTINGS = `!!document.querySelector('button[aria-label="Reset to default"]')`;
const ERROR = `/Internal Error/.test(document.body.innerText)`;
const track = { uid: 'ytmusic:chunkprobe1', source: 'ytmusic', songid: 'chunkprobe1', title: 'Chunk probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
const PLAYER = 'openmusic:player:v1';
const fresh = () => ev(`sessionStorage.clear()`);

try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Network.enable');
	await send('Network.setBypassServiceWorker', { bypass: true });
	await send('Network.setCacheDisabled', { cacheDisabled: true });
	await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: '*/_app/immutable/*' }] });

	breakChunk(PAGE_CHUNK, 1);
	await open('/settings');
	const healed = await until(SETTINGS);
	await see('missing-once');
	check('page chunk missing once: one reload, then the page', healed && failed.length > 0 && loads.length === 2);

	await fresh();
	breakChunk(PAGE_CHUNK, 99);
	await open('/settings');
	const gaveUp = await until(ERROR);
	await sleep(4000); // longer than the wait before a reload: a loop would show here
	await see('missing-for-good');
	check('page chunk missing for good: one reload, then the error page', gaveUp && loads.length === 2 && (await ev(ERROR)));

	breakChunk(null, 0);
	await open('/settings');
	await until(SETTINGS);
	await fresh();
	breakChunk(ENTRY_CHUNK, 1);
	await open('/settings');
	const started = await until(SETTINGS);
	await see('entry-missing-once');
	check('entry chunk missing once: one reload, then the page', started && failed.length > 0 && loads.length === 2);

	// In the app: a silent 30 s song at 12 s. Paused = the tapped page arrives by one reload, the song kept.
	// Sounding = no reload, the song goes on.
	const song = async (then) => {
		breakChunk(null, 0);
		await open('/library');
		await ev(`localStorage.setItem('${PLAYER}', ${JSON.stringify(JSON.stringify({ v: 1, current: track, queue: [track], currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 }))})`);
		await open('/library');
		await until(`!!document.querySelector('main') && !document.getElementById('om-splash')`);
		await sleep(1500); // the seated song has given up on the blocked /api by now
		await ev(`(async () => {
			sessionStorage.clear();
			const n = 8000 * 30, b = new DataView(new ArrayBuffer(44 + n)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
			s(0, 'RIFF'); b.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
			b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); s(36, 'data'); b.setUint32(40, n, true);
			for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
			const a = document.querySelector('audio'); a.src = URL.createObjectURL(new Blob([b], { type: 'audio/wav' })); await a.play(); a.currentTime = 12; ${then}
		})()`);
		await sleep(300);
	};
	const AUDIO = `document.querySelector('audio')`;
	const tap = async (n) => {
		breakChunk(PAGE_CHUNK, n);
		loads = ['(app)']; // the page already open counts as the first load
		await ev(`(() => { const a = document.createElement('a'); a.href = '/settings'; document.querySelector('main').append(a); a.click(); })()`);
	};

	await song('a.pause()');
	await tap(1);
	const moved = await until(SETTINGS);
	await see('tap-while-paused');
	const kept = await ev(`JSON.parse(localStorage.getItem('${PLAYER}') ?? 'null')`);
	out.seen.keptSong = kept && { uid: kept.current?.uid, queue: kept.queue?.length, at: kept.currentTime };
	check('tap while paused: one reload lands on the tapped page', moved && failed.length > 0 && loads.length === 2);
	check('tap while paused: song, queue and position still there', kept?.current?.uid === track.uid && kept.queue.length === 1 && kept.currentTime >= 12);

	await song('');
	out.seen.before = await ev(`({ paused: ${AUDIO}.paused, t: ${AUDIO}.currentTime, ms: navigator.mediaSession.playbackState })`);
	await tap(99);
	await sleep(4000);
	await see('tap-while-playing');
	out.seen.after = await ev(`({ paused: ${AUDIO}.paused, t: ${AUDIO}.currentTime, ms: navigator.mediaSession.playbackState })`);
	check('tap while playing: no reload, the song goes on', failed.length > 0 && loads.length === 1 && !out.seen.after.paused && out.seen.after.t > 14);
} catch (e) {
	out.error = String(e?.message ?? e);
}
const all = Object.values(out.checks);
out.verdict = !out.error && all.length === 6 && all.every(Boolean) ? 'PASS' : 'FAIL';
await finish(out);
