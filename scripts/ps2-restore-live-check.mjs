// PS2 live check (platform-separation, openmusic-player-restore-source-default-2026-12-19): on a
// deployed origin, seed `openmusic:player:v1` with tracks that carry NO `source`, reload, force the
// pagehide flush, and read the blob back. The restored state must never file a track under a
// platform it did not come from:
//   A. current {uid:'jamendo:…'} + queue [legacy-…, qq:…]  → current.source 'jamendo', queue only qq:…
//   B. current {uid:'legacy-…'} (no source, no uid prefix) → not restored (the key is removed)
// The old reshape() defaulted to 'netease' and fails both. Every /api/* call is failed locally so the
// probe never reaches the server. Usage: node scripts/ps2-restore-live-check.mjs <origin>
// (e.g. https://openmusic.lol). Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.argv[2];
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'ps2-'));
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const waits = new Map(), listeners = [];
async function connect() {
	for (let i = 0; i < 50; i++) {
		try {
			const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
			const page = tabs.find((t) => t.type === 'page');
			ws = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
			ws.onmessage = (m) => {
				const msg = JSON.parse(m.data);
				if (msg.id && waits.has(msg.id)) { waits.get(msg.id)(msg); waits.delete(msg.id); }
				else listeners.forEach((f) => f(msg));
			};
			return;
		} catch { await sleep(200); }
	}
	throw new Error('no CDP');
}
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

const KEY = 'openmusic:player:v1';
const track = (uid, title) => ({ uid, songid: '', title, artist: 'PS2 probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 });
const BLOB_A = { v: 1, current: track('jamendo:ps2probe1', 'PS2 probe A'), queue: [track('legacy-ps2probe', 'PS2 drop me'), track('qq:ps2probe2', 'PS2 keep')], currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 };
const BLOB_B = { v: 1, current: track('legacy-ps2probe', 'PS2 probe B'), queue: [], currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 };

/** Seed `blob`, reload, let restore() run, flush via pagehide, return the blob read back. */
// Seeded from a new-document script, once per case: a plain setItem + reload loses the blob, since
// the OLD page's own pagehide flush (no current yet) removes the key before the new page boots.
async function roundTrip(blob, tag) {
	const flag = JSON.stringify('ps2-seeded-' + tag);
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!sessionStorage.getItem(${flag})) { sessionStorage.setItem(${flag}, '1'); localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(JSON.stringify(blob))}); }` });
	await send('Page.reload', { ignoreCache: true });
	await sleep(8000);
	await ev(`window.dispatchEvent(new Event('pagehide')); true`);
	await sleep(300);
	return ev(`localStorage.getItem(${JSON.stringify(KEY)})`);
}

const out = { origin };
try {
	await connect();
	await send('Page.enable');
	listeners.push((m) => { if (m.method === 'Fetch.requestPaused') send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }); });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
	await send('Page.navigate', { url: origin + '/' });
	await sleep(3000);

	const a = await roundTrip(BLOB_A, 'a');
	const pa = a ? JSON.parse(a) : null;
	out.A = pa ? { current: [pa.current?.uid, pa.current?.source], queue: (pa.queue ?? []).map((t) => [t.uid, t.source]) } : null;
	const passA = !!pa && pa.current?.uid === 'jamendo:ps2probe1' && pa.current?.source === 'jamendo' &&
		JSON.stringify(out.A.queue) === JSON.stringify([['qq:ps2probe2', 'qq']]) && !a.includes('"netease"');

	const b = await roundTrip(BLOB_B, 'b');
	out.B = b === null ? 'removed (not restored)' : JSON.parse(b).current;
	const passB = b === null;

	out.verdict = passA && passB ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	try { await ev(`localStorage.removeItem(${JSON.stringify(KEY)}); true`); } catch {}
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	process.exitCode = out.verdict === 'PASS' ? 0 : 1;
}
