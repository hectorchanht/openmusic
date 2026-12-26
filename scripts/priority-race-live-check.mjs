// Live check of the priority race (conv-669, PRIORITY-RACE-GATE) on a deployed origin.
// Opens a real /song page in headless Chrome and answers every source request locally, so the only
// thing under test is which result the shipped app picks, and when:
//   hunt   kuwo has only a Live take, netease answers the studio cut at once, kugou (higher
//          priority) answers it 200 ms later → the page must load kugou's audio
//   cover  Deezer art at once, iTunes art (top priority) 100 ms later → iTunes art is used as soon
//          as it lands, not after the 300 ms window
//   stall  another song: kuwo has it, qq hangs for 6 s → the page loads kuwo's audio without
//          waiting for qq
// Usage: node scripts/priority-race-live-check.mjs <origin>   Prints JSON; exit 0 = PASS, 1 = FAIL.
// Needs Google Chrome (or CHROME=<path>). No source request leaves the machine.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.argv[2];
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'race-live-'));
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=en', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ARTIST = 'Race Probe';
const TITLE = 'Slow Truth';
const STALL_TITLE = 'Stuck Neighbour';
const ART = { itunes: 'https://is1-ssl.mzstatic.com/image/thumb/raceprobe/100x100bb.jpg', deezer: 'https://cdn-images.dzcdn.net/images/cover/raceprobe/500x500-000000-80-0-0.jpg' };
let ws, id = 0, walking = false, stall = false;
const waits = new Map();
const marks = [];
const t0 = Date.now();
const mark = (what) => marks.push([Date.now() - t0, what]);
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;

/** The stub sources: [delay ms, JSON body] for a request, null = refuse it. */
function answer(u) {
	const p = u.pathname;
	if (stall) {
		const row = { name: STALL_TITLE, artist: ARTIST };
		if (p === '/api/kuwo/search') return [0, { code: 200, data: [{ rid: 2, ...row }] }];
		if (p === '/api/kuwo/detail') return [0, { code: 200, data: { ...row, lyric: '[00:01.00]probe', url: 'https://probe.invalid/kuwo-studio.mp3' } }];
		if (/^\/api\/qq\//.test(p)) return [6000, { code: 500 }];
		return null;
	}
	const row = { name: TITLE, artist: ARTIST };
	if (u.hostname === 'itunes.apple.com') return [100, { resultCount: 1, results: [{ wrapperType: 'track', kind: 'song', trackName: TITLE, artistName: ARTIST, collectionName: 'Probe', artworkUrl100: ART.itunes }] }];
	if (p === '/api/deezer/search') return [0, { data: [{ id: 1, title: TITLE, artist: { name: ARTIST }, album: { title: 'Probe', cover_big: ART.deezer, cover_xl: ART.deezer, cover_medium: ART.deezer } }] }];
	if (p === '/api/kuwo/search') {
		// Only the deep per-source walk (limit 80) finds the song: the page's first search is dry.
		if (u.searchParams.get('limit') !== '80') return [0, { code: 200, data: [] }];
		walking = true;
		return [0, { code: 200, data: [{ rid: 1, ...row, name: `${TITLE} (Live)` }] }];
	}
	if (p === '/api/kuwo/detail') return [0, { code: 200, data: { ...row, url: 'https://probe.invalid/kuwo-live.mp3' } }];
	if (p === '/api/kugou/search') return walking ? [200, { status: 1, data: { lists: [{ FileHash: 'ABC', SongName: TITLE, SingerName: ARTIST }] } }] : [0, { status: 1, data: { lists: [] } }];
	if (p === '/api/kugou/url') return [0, { url: 'https://probe.invalid/kugou.mp3', bitRate: 128 }];
	if (u.hostname === 'api.qijieya.cn') return [0, walking ? [{ ...row, url: 'https://api.qijieya.cn/meting/?server=netease&type=url&id=7', lrc: '' }] : []];
	return null;
}

async function onPaused({ requestId, request }) {
	const u = new URL(request.url);
	const own = u.origin === new URL(origin).origin && !u.pathname.startsWith('/api/');
	if (own || u.protocol === 'data:' || u.protocol === 'blob:') return send('Fetch.continueRequest', { requestId });
	const a = answer(u);
	if (!a) return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
	if (a[0]) await sleep(a[0]);
	mark(`answer ${u.hostname === new URL(origin).hostname ? u.pathname : u.hostname}`);
	return send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify(a[1])).toString('base64') });
}

const out = { origin, at: new Date().toISOString() };
try {
	for (let i = 0; !ws; i++) {
		try {
			const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
			const s = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((r, j) => { s.onopen = r; s.onerror = j; });
			ws = s;
		} catch (e) { if (i > 50) throw e; await sleep(200); }
	}
	ws.onmessage = (m) => {
		const msg = JSON.parse(m.data);
		if (msg.id) { waits.get(msg.id)?.(msg); waits.delete(msg.id); }
		else if (msg.method === 'Fetch.requestPaused') void onPaused(msg.params);
		else if (msg.method === 'Runtime.bindingCalled') mark(msg.params.payload);
	};
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Network.enable');
	await send('Network.setBypassServiceWorker', { bypass: true });
	await send('Runtime.addBinding', { name: 'probe' });
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `
		const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
		Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...d, set(v) { if (/probe|netease/.test(v)) probe('audio ' + v); d.set.call(this, v); } });
		const set = Storage.prototype.setItem;
		Storage.prototype.setItem = function (k, v) { const m = /https:[^"]*raceprobe[^"]*/.exec(v); if (m) probe('cover ' + m[0]); return set.call(this, k, v); };` });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
	await send('Page.navigate', { url: `${origin}/song/${encodeURIComponent(ARTIST)}/${encodeURIComponent(TITLE)}` });
	const first = (kind) => marks.find(([, w]) => w.startsWith(kind));
	for (const end = Date.now() + 25_000; Date.now() < end && !(first('audio ') && first('cover ')); ) await sleep(50);
	await sleep(500);
	const audio = first('audio '), cover = first('cover ');
	const itunes = marks.filter(([t, w]) => w === 'answer itunes.apple.com' && (!cover || t <= cover[0])).at(-1);
	out.hunt = { loaded: audio?.[1] ?? null };
	out.cover = { used: cover?.[1] ?? null, msAfterItunesAnswered: cover && itunes ? cover[0] - itunes[0] : null };
	out.page = (await ev(`document.body.innerText`))?.replace(/\s+/g, ' ').slice(0, 200);
	stall = true;
	marks.length = 0;
	await send('Page.navigate', { url: `${origin}/song/${encodeURIComponent(ARTIST)}/${encodeURIComponent(STALL_TITLE)}` });
	for (const end = Date.now() + 25_000; Date.now() < end && !first('audio https://probe.invalid/kuwo-studio'); ) await sleep(50);
	// The first song may be restored and loaded again, so match this case's own audio.
	const played = first('audio https://probe.invalid/kuwo-studio'), found = first('answer /api/kuwo/search');
	out.stall = { loaded: played?.[1] ?? null, msAfterKuwoAnswered: played && found ? played[0] - found[0] : null };
	out.checks = {
		'stall: the song loads without waiting for the stalled source': !!played && out.stall.msAfterKuwoAnswered < 2500,
		'hunt: the higher-priority studio cut is loaded, not the faster one': !!audio?.[1].includes('kugou.mp3'),
		'cover: the top-priority art is used': !!cover?.[1].includes('mzstatic'),
		'cover: it is used as soon as it lands': out.cover.msAfterItunesAnswered !== null && out.cover.msAfterItunesAnswered < 120
	};
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	if (process.env.DEBUG) out.marks = marks;
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	await sleep(500);
	rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
	process.exitCode = out.verdict === 'PASS' ? 0 : 1;
}
