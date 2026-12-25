// Real batch tagging run on a deployed origin (conv-663 stop/resume, conv-665 skip fully tagged).
// Real songs (Free Music Charts 2011, Creative Commons, archive.org) go into a throwaway Chrome
// profile as downloads with their original tags, and the real Settings → Downloads controls drive it:
//   run 1  start → Stop → wait → Resume → crash the tab mid-run → reopen (resumes by itself) → done
//   run 2  the same songs again: every one is skipped, no write, same SHA-256
// Writes are counted at IndexedDB itself. Nothing is sent to the origin beyond normal page loads.
// Usage: node scripts/retag-batch-live-check.mjs <origin> [songs=12]
// Needs Google Chrome (or CHROME=<path>). Prints JSON; exit 0 = PASS, 1 = FAIL.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.argv[2];
const count = Number(process.argv[3] ?? 12);
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ITEM = 'freemusiccharts.songs2011';
const QUEUE = 'openmusic:retag-queue:v1';
const PAGE = `${origin}/settings/downloads`;
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'retag-live-'));
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=en', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const puts = [];
let ws, id = 0;
const waits = new Map();
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
	const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
	if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'page error');
	return r?.result?.value;
};
async function until(what, fn, ms = 60_000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(15)) {
		const v = await fn();
		if (v) return v;
	}
	throw new Error(`timed out: ${what}`);
}
/** Attach to a page target; every page records its audio writes through a CDP binding. */
async function attach(target) {
	ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
	ws.onmessage = (m) => {
		const msg = JSON.parse(m.data);
		if (msg.id) { waits.get(msg.id)?.(msg); waits.delete(msg.id); }
		else if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
		else if (msg.method === 'Runtime.bindingCalled') puts.push(msg.params.payload);
	};
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Runtime.addBinding', { name: 'probePut' });
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (v, k) { if (this.name === 'tracks' && !window.__seeding) probePut(String(k)); return put.apply(this, arguments); };` });
	await send('Emulation.setCPUThrottlingRate', { rate: 6 }); // a phone, and a run long enough to stop
}
const http = async (path, method = 'GET') => (await fetch(`http://127.0.0.1:${port}${path}`, { method })).json();
const record = () => ev(`(() => { const r = JSON.parse(localStorage.getItem('${QUEUE}') ?? '[]'); return Array.isArray(r) ? { left: r.length } : { left: r.entries.length, total: r.total, tagged: r.tagged, skipped: r.skipped, paused: r.paused }; })()`);
const click = (label) => until(`button ${label}`, () => ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') ?? '').startsWith('${label}')); if (!b || b.disabled) return false; b.click(); return true; })()`));
const text = (re) => ev(`document.body.innerText.match(${re})?.[0] ?? null`);
const open = async (url) => { await send('Page.navigate', { url }); await until('app', () => ev(`location.href === '${url}' && document.readyState === 'complete'`)); };
const hashes = () => ev(`new Promise((ok, no) => { const o = indexedDB.open('openmusic-blobs', 1); o.onerror = () => no(o.error); o.onsuccess = async () => { const out = {}; for (const uid of ${JSON.stringify(songs.map((s) => s.uid))}) { const b = await new Promise((r) => { const q = o.result.transaction('tracks').objectStore('tracks').get(uid); q.onsuccess = () => r(q.result); }); const h = await crypto.subtle.digest('SHA-256', await b.arrayBuffer()); out[uid] = [...new Uint8Array(h)].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join(''); } o.result.close(); ok(out); }; })`);

const out = { origin, at: new Date().toISOString() };
let songs = [];
const check = (name, ok) => { (out.checks ??= {})[name] = !!ok; };
try {
	const files = (await (await fetch(`https://archive.org/metadata/${ITEM}/files`)).json()).result
		.filter((f) => f.name.endsWith('.mp3') && f.title && f.artist && Number(f.size) < 12e6)
		.sort((a, b) => a.size - b.size).slice(0, count);
	songs = files.map((f, i) => ({ uid: `archive:retagprobe${i}`, source: 'archive', songid: `retagprobe${i}`, title: `${f.title} · retag`, artist: f.artist, album: 'Free Music Charts 2011', cover: null, lrc: null, quality: null, qualityLabel: null, keyword: '', displayIndex: i + 1, url: `https://archive.org/download/${ITEM}/${encodeURIComponent(f.name)}` }));
	out.songs = songs.length;

	for (let i = 0; !ws; i++) {
		try { await attach((await http('/json')).find((t) => t.type === 'page')); }
		catch (e) { if (i > 50) throw e; await sleep(200); }
	}
	await open(`${origin}/settings`);
	for (const s of songs) {
		const res = await fetch(s.url);
		if (!res.ok) throw new Error(`${s.url} → ${res.status}`);
		const b64 = Buffer.from(await res.arrayBuffer()).toString('base64');
		await ev(`(async () => { window.__seeding = true; const bytes = await (await fetch('data:audio/mpeg;base64,${b64}')).blob(); await new Promise((ok, no) => { const o = indexedDB.open('openmusic-blobs', 1); o.onupgradeneeded = () => o.result.createObjectStore('tracks'); o.onerror = () => no(o.error); o.onsuccess = () => { const t = o.result.transaction('tracks', 'readwrite'); t.objectStore('tracks').put(bytes, '${s.uid}'); t.oncomplete = () => { o.result.close(); ok(); }; t.onerror = () => no(t.error); }; }); window.__seeding = false; })()`);
	}
	// From a new-document script, once: the old page's own save must not win over the seed.
	const rows = songs.map(({ url: _url, ...t }) => t);
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!localStorage.getItem('retagprobe-seeded')) { localStorage.setItem('retagprobe-seeded', '1'); localStorage.setItem('openmusic:library:v1', ${JSON.stringify(JSON.stringify({ liked: [], playlists: [], downloads: rows }))}); }` });
	await open(PAGE);
	const original = await hashes();

	// ── run 1 ──
	await click('Retag');
	await until('3 songs done', async () => songs.length - (await record()).left >= 3);
	await click('Pause');
	await sleep(1500);
	const stopped = await record();
	const putsStopped = puts.length;
	await sleep(2500);
	out.stop = { ...stopped, line: await text('/Paused.*/') };
	check('stop: nothing moves while stopped', puts.length === putsStopped && (await record()).left === stopped.left && stopped.left > 0);
	check('stop: every finished song is counted', putsStopped === songs.length - stopped.left && stopped.tagged === putsStopped);

	await click('Resume');
	await until('3 more songs', async () => stopped.left - (await record()).left >= 3);
	const dead = ws;
	send('Page.crash'); // the renderer dies mid-run; its storage stays
	await sleep(1500);
	out.crash = { putsBefore: puts.length };
	dead.close();
	await attach(await http('/json/new?about:blank', 'PUT'));
	await open(PAGE);
	const first = await until('run 1 report', () => text('/Tagged \\d+ of \\d+\\. Skipped \\d+\\./'));
	out.run1 = { report: first, writes: puts.length };
	const per = songs.map((s) => puts.filter((p) => p === s.uid).length);
	check('run 1: every song written exactly once', per.every((n) => n === 1));
	check('run 1: report covers the whole run', first.includes(`of ${songs.length}.`));
	check('run 1: queue empty', (await record()).left === 0);
	const tagged = await hashes();
	check('run 1: every file really changed', songs.every((s) => tagged[s.uid] !== original[s.uid]));

	// ── run 2 ──
	puts.length = 0;
	await sleep(3500); // let the first report's flash go
	await click('Retag');
	const second = await until('run 2 report', () => text('/Tagged \\d+ of \\d+\\. Skipped \\d+\\./'));
	out.run2 = { report: second, writes: puts.length };
	check('run 2: all skipped', second === `Tagged 0 of ${songs.length}. Skipped ${songs.length}.`);
	check('run 2: no write, same bytes', puts.length === 0 && JSON.stringify(await hashes()) === JSON.stringify(tagged));
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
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
