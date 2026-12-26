// Which cover does each surface really paint FIRST on a deployed origin? (conv-670)
// Real songs with their real Netease pictures go into a throwaway Chrome profile as a liked library
// and as the song to resume. Now Playing is never opened. Every cover seen on screen is
// recorded per tile, frame by frame; a tile that shows a second, different cover = a wrong-cover flash.
// Usage: node scripts/cover-first-paint-check.mjs <origin> [resumed songs=4] [songs.json]
// With songs.json the first run saves its songs there and later runs reuse them (before / after).
// With "idle" as 4th argument it checks the everyday case instead: the app is open on Home for a
// minute (its idle warm-up runs), then the library opens for the first time. Leave two quiet minutes
// between runs: iTunes refuses an address that asks too often, and that shows up as unhealed covers.
// Needs Google Chrome (or CHROME=<path>). About 80 seconds. Prints JSON; exit 0 = PASS, 1 = FAIL.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.argv[2];
const resumes = Number(process.argv[3] ?? 4);
const saved = process.argv[4];
const idle = process.argv[5] === 'idle';
const IDLE_SONGS = 16;
const ARTISTS = ['陳奕迅', '周杰倫', '王菲', 'Taylor Swift', 'Coldplay', 'Adele', '五月天', '宇多田ヒカル', 'Radiohead', '林家謙'];
const PER_ARTIST = 4;
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const prof = mkdtempSync(join(tmpdir(), 'cover-first-'));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--mute-audio', '--lang=en', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const waits = new Map();
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
	const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
	if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'page error');
	return r?.result?.value;
};
const kind = (u) => (u.includes('type=pic') ? 'netease' : new URL(u).hostname);

/** Runs in the page before the app: seed storage, then log every cover that is really on screen, frame by frame. */
const recorder = (seed) => `(() => { // seed null = a plain reopen, storage kept
	if (location.origin !== ${JSON.stringify(origin)}) return;
	const seed = ${JSON.stringify(seed)};
	if (seed) { localStorage.clear(); for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }
	const log = (window.__covers = []);
	const last = new WeakMap();
	const look = () => {
		for (const img of document.querySelectorAll('img.ca-fit')) {
			if (!img.complete || !img.naturalWidth || last.get(img) === img.currentSrc) continue;
			const box = img.getBoundingClientRect();
			if (box.bottom < 0 || box.top > innerHeight) continue;
			last.set(img, img.currentSrc);
			const row = img.closest('.np-art') ? 'mini-player' : img.closest('.art')?.parentElement?.querySelector('.hit')?.getAttribute('aria-label');
			if (row) log.push({ row, url: img.currentSrc, at: Math.round(performance.now()) });
		}
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
})()`;
let script = null;
async function open(path, seed) {
	if (script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
	script = (await send('Page.addScriptToEvaluateOnNewDocument', { source: recorder(seed) })).result.identifier;
	await send('Page.navigate', { url: origin + path });
}
/** Per tile: the first cover, the last cover, and whether it changed. */
function judge(log) {
	const tiles = new Map();
	for (const c of log) tiles.set(c.row, [...(tiles.get(c.row) ?? []), c]);
	return [...tiles].map(([row, cs]) => ({ row, first: kind(cs[0].url), last: kind(cs.at(-1).url), firstAtMs: cs[0].at, flashed: cs.some((c) => c.url !== cs[0].url) }));
}
const sum = (ts) => {
	const at = ts.map((t) => t.firstAtMs).sort((a, b) => a - b);
	return { painted: ts.length, flashed: ts.filter((t) => t.flashed).length, firstPaintNetease: ts.filter((t) => t.first === 'netease').length, medianFirstPaintMs: at[at.length >> 1] ?? null, maxFirstPaintMs: at.at(-1) ?? null };
};

const out = { origin, at: new Date().toISOString() };
try {
	let songs = saved && existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : null;
	if (!songs) {
		const lists = await Promise.all(ARTISTS.map(async (a) => {
			const r = await fetch(`https://music.163.com/api/cloudsearch/pc?type=1&limit=${PER_ARTIST}&s=${encodeURIComponent(a)}`, { headers: { 'user-agent': 'Mozilla/5.0' } }).catch(() => null);
			return (r?.ok ? (await r.json().catch(() => null))?.result?.songs : null)?.filter((s) => s.al?.pic_str ?? s.al?.pic) ?? [];
		}));
		songs = lists.flat().map((s, i) => {
			// The same picture url the app's own Netease source gives a song.
			const cover = `https://api.qijieya.cn/meting/?server=netease&type=pic&id=${s.al.pic_str ?? s.al.pic}`;
			return { uid: `netease:${s.id}`, source: 'netease', songid: String(s.id), title: s.name, artist: s.ar.map((x) => x.name).join('/'), album: '', cover, lrc: null, quality: null, qualityLabel: null, keyword: '', displayIndex: i + 1 };
		});
		if (songs.length < 20) throw new Error(`only ${songs.length} real songs: the Netease search is down, try later`);
		if (saved) writeFileSync(saved, JSON.stringify(songs));
	}
	out.songs = songs.length;

	for (let i = 0; !ws; i++) {
		try {
			const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
			ws = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
		} catch (e) { ws = undefined; if (i > 50) throw e; await sleep(200); }
	}
	ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id) { waits.get(msg.id)?.(msg); waits.delete(msg.id); } };
	await send('Page.enable');
	await send('Runtime.enable');

	// 1. the library list, scrolled top to bottom: first open ever, then a plain reopen
	const scroll = async (step, dwell) => {
		for (let y = 0; y < songs.length * 100; y += step) {
			await ev(`(() => { const els = [document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 200 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY))); els.forEach((e) => (e.scrollTop += ${step})); })()`);
			await sleep(dwell);
		}
	};
	const rows = async () => judge(await ev('window.__covers')).filter((t) => t.row !== 'mini-player');
	// iTunes turns away part of a burst, so a first-ever open of 40 unknown songs may keep a few own covers.
	const healed = (l) => l.firstPaintNetease <= l.painted * 0.25;
	const library = (liked) => ({ 'openmusic:library:v1': JSON.stringify({ liked, playlists: [], downloads: [] }) });
	if (idle) {
		songs = songs.filter((_, i) => i % 5 < 2).slice(0, IDLE_SONGS);
		await open('/', library(songs));
		await sleep(70_000);
		await open('/library', null);
		await sleep(3000);
		await scroll(400, 2500);
		const t = await rows();
		out.blankAtEnd = await ev(`[...document.querySelectorAll('.srow')].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight && !r.querySelector('img.ca-fit')?.naturalWidth; }).map((r) => r.querySelector('.hit')?.getAttribute('aria-label'))`);
		out.afterIdle = { ...sum(t), tiles: t };
		out.verdict = t.length >= IDLE_SONGS - 2 && healed(out.afterIdle) && !out.afterIdle.flashed && !out.blankAtEnd.length ? 'PASS' : 'FAIL';
	} else {
		await open('/library', library(songs));
		await sleep(5000);
		await scroll(500, 4000); // longer than the hold limit, so a late swap is caught
		const list = await rows();
		out.list = { ...sum(list), tiles: list };
		await open('/library', null);
		await sleep(2500);
		await ev(`document.querySelectorAll('*').forEach((e) => { if (e.scrollTop) e.scrollTop = 0; })`);
		await sleep(1000);
		await scroll(400, 1000);
		const again = await rows();
		out.reopen = { ...sum(again), tiles: again };

		// 2. the mini-player, one cold reopen per song
		const mini = [];
		for (const s of songs.filter((_, i) => i % PER_ARTIST === 0).slice(0, resumes)) {
			await open('/library', { 'openmusic:player:v1': JSON.stringify({ v: 1, current: s, queue: [s], currentTime: 0, shuffle: false, repeatMode: 'off' }) });
			await sleep(5000);
			const t = judge(await ev('window.__covers')).find((x) => x.row === 'mini-player');
			mini.push({ ...(t ?? { first: null, flashed: false }), row: `${s.artist} / ${s.title}` });
		}
		out.miniPlayer = { asked: mini.length, ...sum(mini.filter((t) => t.first)), tiles: mini };
		out.verdict = [out.list, out.reopen].every((l) => l.painted >= 20 && healed(l) && !l.flashed) && out.miniPlayer.painted >= mini.length - 1 && healed(out.miniPlayer) && !out.miniPlayer.flashed ? 'PASS' : 'FAIL';
	}
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	await sleep(500);
	rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
	process.exitCode = out.verdict === 'PASS' ? 0 : 1;
}
