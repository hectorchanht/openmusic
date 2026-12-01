// YouTube first-play probe (quick-261201-ytfp): reproduce the 《港耆》 "plays on the 2nd/3rd tap"
// flake from a COLD browser, exactly as a user meets it. Headless Chrome over CDP, no deps.
//
// usage: [LYRIC_NEEDLE=<a lyric line>] node scripts/yt-first-play-probe.mjs [baseUrl=https://openmusic.lol] [runs=5] [query=港耆]
//
// Each run: a fresh profile → /search?q=<query> → tap the first ytmusic row ONCE → wait up to 25 s
// for real audio (currentTime advancing). It prints, per run: did the first tap play, how many
// /api/ytmusic/stream requests it took with their statuses + gate headers, and the player's own
// action-log lines (load.retry / fallback / skip) so a failure names its path, not a guess.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [base = 'https://openmusic.lol', runsS = '5', query = '港耆'] = process.argv.slice(2);
const RUNS = +runsS;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function oneRun(n) {
	const port = 9400 + Math.floor(Math.random() * 400);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'om-ytfp-'));
	const chrome = spawn(
		CHROME,
		['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run',
			'--autoplay-policy=no-user-gesture-required', '--mute-audio', 'about:blank'],
		{ stdio: 'ignore' }
	);
	try {
		let target;
		for (let i = 0; i < 50 && !target; i++) {
			await sleep(200);
			try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {}
		}
		const ws = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((r) => (ws.onopen = r));
		let id = 0;
		const pending = new Map();
		const streams = new Map(); // requestId → { status, gate, urlcache, cache, t0 }
		const lyrics = new Map(); // requestId → status: the lyrics hop must still run (off the critical path)
		ws.onmessage = (m) => {
			const d = JSON.parse(m.data);
			if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
			if (d.method === 'Network.requestWillBeSent' && d.params.request.url.includes('/api/ytmusic/stream/')) {
				streams.set(d.params.requestId, { t0: d.params.timestamp, range: d.params.request.headers.Range ?? d.params.request.headers.range ?? '-' });
			}
			if (d.method === 'Network.requestWillBeSent' && d.params.request.url.includes('/api/ytmusic/lyrics')) lyrics.set(d.params.requestId, 'pending');
			if (d.method === 'Network.responseReceived' && lyrics.has(d.params.requestId)) lyrics.set(d.params.requestId, d.params.response.status);
			if (d.method === 'Network.responseReceived' && streams.has(d.params.requestId)) {
				const h = Object.fromEntries(Object.entries(d.params.response.headers).map(([k, v]) => [k.toLowerCase(), v]));
				Object.assign(streams.get(d.params.requestId), {
					status: d.params.response.status,
					ms: Math.round((d.params.timestamp - streams.get(d.params.requestId).t0) * 1000),
					gate: h['x-ytmusic-playability'] ?? '',
					hit: h['x-ytmusic-urlcache'] ? 'url' : h['x-ytmusic-cache'] ? 'audio' : ''
				});
			}
			if (d.method === 'Network.loadingFailed' && streams.has(d.params.requestId)) {
				Object.assign(streams.get(d.params.requestId), { status: streams.get(d.params.requestId).status ?? 'failed:' + d.params.errorText });
			}
		};
		const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
		const ev = async (expr) => {
			const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
			return r.result?.result?.value;
		};
		await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
		await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2.75, mobile: true });
		await send('Page.navigate', { url: `${base}/search?q=${encodeURIComponent(query)}` });
		// Wait for a ytmusic row whose label carries the query.
		let found = false;
		for (let i = 0; i < 100 && !found; i++) {
			await sleep(300);
			found = await ev(`[...document.querySelectorAll('button.hit')].some(b => (b.getAttribute('aria-label')||'').includes(${JSON.stringify(query)}))`);
		}
		if (!found) return { n, verdict: 'no-row' };
		// Prefer the row whose TITLE is the query (label = "<title> — <artist>"), else the first hit.
		const label = await ev(`(() => { const all = [...document.querySelectorAll('button.hit')].filter(b => (b.getAttribute('aria-label')||'').includes(${JSON.stringify(query)})); const b = all.find(b => /^\\W*${query}\\W/.test(b.getAttribute('aria-label')) || (b.getAttribute('aria-label')||'').startsWith('${query}')) ?? all[0]; b.click(); return b.getAttribute('aria-label'); })()`);
		const t0 = Date.now();
		let played = false, title = '';
		for (let i = 0; i < 100 && !played; i++) {
			await sleep(250);
			const s = await ev(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, src: a.currentSrc } : null })()`);
			played = !!s && s.t > 0.5;
			if (played) title = s.src;
		}
		const playMs = Date.now() - t0;
		await sleep(4000); // give the off-critical-path lyric backfill time to land
		// Open Now Playing on the Lyrics tab and read what the pane shows (the persisted shape strips
		// `lrc`, so the DOM is the honest check that the deferred backfill reached the screen).
		await ev(`document.querySelector('.np-open')?.click()`);
		await sleep(800);
		await ev(`document.querySelector('[data-tab="lyrics"]')?.click()`);
		await sleep(1500);
		const lyricsText = await ev(`(document.querySelector('[data-tab-panel="lyrics"], .lyrics, .lyric-lines, .lrc') ?? document.body).innerText.slice(0, 4000)`);
		const lyricsShown = process.env.LYRIC_NEEDLE ? lyricsText.includes(process.env.LYRIC_NEEDLE) : null;
		const el = await ev(`(() => { const a = document.querySelector('audio'); return a ? { src: a.currentSrc.slice(-60), err: a.error?.code ?? null, rs: a.readyState, ns: a.networkState, paused: a.paused, t: a.currentTime } : null })()`);
		const toast = await ev(`[...document.querySelectorAll('[role=status],[role=alert],.toast')].map(e => e.textContent.trim()).filter(Boolean).join(' | ').slice(0, 200)`);
		await sleep(1200); // let the throttled action-log write land
		const log = await ev(`(() => { try { return JSON.parse(localStorage.getItem('openmusic:action-log:v1')||'[]') } catch { return [] } })()`);
		const lines = (Array.isArray(log) ? log : log?.entries ?? [])
			.map((e) => `+${e.t - t0}ms ${e.ev}${e.n > 1 ? ' x' + e.n : ''}${e.d ? ' ' + JSON.stringify(e.d) : ''}`)
			.filter((l) => !/media\.(progress|suspend|timeupdate)|cover|lyric/.test(l));
		ws.close();
		return {
			n, label, played, onYt: title.includes('/api/ytmusic/stream/'), playMs,
			streams: [...streams.values()].map((s) => `${s.status}${s.gate ? '(' + s.gate + ')' : ''}${s.hit ? '[' + s.hit + ']' : ''} ${s.ms ?? '?'}ms`),
			lyricsReqs: [...lyrics.values()], lyricsShown, el, toast, log: played ? lines.slice(0, 6) : lines.slice(0, 40)
		};
	} finally {
		chrome.kill('SIGKILL');
		await sleep(300);
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

const out = [];
for (let n = 1; n <= RUNS; n++) {
	const r = await oneRun(n);
	out.push(r);
	console.log(JSON.stringify(r));
}
const ok = out.filter((r) => r.played && r.onYt).length;
console.log(`first-tap plays on YouTube source: ${ok}/${out.length}`);
