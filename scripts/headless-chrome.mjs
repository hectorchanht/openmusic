// The one headless Chrome the live checks drive (*-live-check.mjs, cover-first-paint-check.mjs): a throwaway
// profile, a DevTools connection, and the shared ending (print the JSON, clean up, exit 0 = PASS / 1 = FAIL).
// Needs local Google Chrome (or CHROME=<path>).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `onEvent` gets every DevTools message that is not the answer to a `send`. */
export function launchChrome(name, { flags = [], onEvent } = {}) {
	const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	const port = 9300 + Math.floor(Math.random() * 500);
	const prof = mkdtempSync(join(tmpdir(), `${name}-`));
	const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--window-size=390,844', ...(process.env.CI ? ['--no-sandbox'] : []), ...flags, 'about:blank'], { stdio: 'ignore' });
	const waits = new Map();
	let ws, id = 0;

	const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
	/** Evaluate in the page; an exception in the page throws here. */
	const ev = async (expression) => {
		const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
		if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'page error');
		return r?.result?.value;
	};
	/** Chrome's own HTTP endpoint, e.g. `/json` lists the targets. */
	const http = async (path, method = 'GET') => (await fetch(`http://127.0.0.1:${port}${path}`, { method })).json();
	const connect = async (target) => {
		const s = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((r, j) => { s.onopen = r; s.onerror = j; });
		s.onmessage = (m) => {
			const msg = JSON.parse(m.data);
			if (msg.id) { waits.get(msg.id)?.(msg); waits.delete(msg.id); }
			else onEvent?.(msg);
		};
		ws = s;
	};
	/** Connect to the first tab, waiting up to 10 s for Chrome to start. */
	const connectFirstPage = async () => {
		for (let i = 0; ; i++) {
			try { return await connect((await http('/json')).find((t) => t.type === 'page')); }
			catch (e) { if (i > 50) throw e; await sleep(200); }
		}
	};
	const disconnect = () => { try { ws?.close(); } catch {} };
	const finish = async (out) => {
		console.log(JSON.stringify(out, null, 1));
		process.exitCode = out.verdict === 'PASS' ? 0 : 1;
		disconnect();
		proc.kill();
		await sleep(500);
		rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
	};
	return { send, ev, http, connect, connectFirstPage, disconnect, finish };
}

/** Run a live check's `body` and end it: PASS when every entry of `out.checks` is true. An error is a FAIL with a
 *  'failure' screenshot. */
export async function judge(out, { shot, finish }, body) {
	try {
		await body();
		out.verdict = Object.values(out.checks).every((v) => v === true) ? 'PASS' : 'FAIL';
	} catch (e) {
		Object.assign(out, { verdict: 'FAIL', error: String(e?.message ?? e) });
		await shot('failure').catch(() => {});
	}
	await finish(out);
}

/** A Chrome at 320x640 with one track in the player and video on, for checks of the UI alone: every /api/* call
 *  is failed locally, so the probe never reaches the server. Call `start` once, then navigate. */
export function launchOfflinePlayer(name, origin, shots) {
	const chrome = launchChrome(name, {
		flags: ['--lang=en'],
		onEvent: (m) => { if (m.method === 'Fetch.requestPaused') void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }); }
	});
	const { send, ev, connectFirstPage } = chrome;
	const track = { uid: 'ytmusic:popupprobe1', source: 'ytmusic', songid: 'popupprobe1', title: 'Popup probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
	const seed = {
		'openmusic:player:v1': { v: 1, current: track, queue: [track], currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 },
		'openmusic:settings:v1': { videoEnabled: true }
	};
	const waitFor = async (what, expression, ms = 12_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression)) return;
		throw new Error(`timed out waiting for ${what}`);
	};
	const shot = async (file) => { if (shots) writeFileSync(join(shots, `${file}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };
	/** `touch`: a phone (no hover); otherwise a narrow desktop window with a mouse. */
	const start = async ({ touch }) => {
		await connectFirstPage();
		await send('Page.enable');
		await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: touch });
		await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
		await send('Network.enable');
		await send('Network.setBypassServiceWorker', { bypass: true });
		await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
		await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, JSON.stringify(v));` });
	};
	/** Settings page → mini player → Now Playing, ready for the video button. */
	const openNowPlaying = async (before) => {
		await send('Page.navigate', { url: `${origin}/settings` });
		await waitFor('the mini player', `!!document.querySelector('.np-open')`, 25_000);
		await sleep(800);
		await before?.();
		await ev(`document.querySelector('.np-open').click()`);
		await waitFor('the video button', `!!document.querySelector('.mv-icon')`);
		await sleep(800);
	};
	const openVideo = async () => {
		await ev(`document.querySelector('.mv-icon').click()`);
		await waitFor('the video stage', `!!document.querySelector('.v-qbtn')`);
		await sleep(300);
	};
	return { ...chrome, waitFor, shot, start, openNowPlaying, openVideo };
}
