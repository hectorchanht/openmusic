// T28 live check: on a deployed origin, tap Settings → Activity → Upload while /api/diag is HELD,
// read the button 600ms later (must be disabled + aria-busy + in-place spinner, same size), then
// answer the held request with a fake 401 (never reaches the server) and read it again (must be
// enabled, icon back). Usage: node scripts/t28-live-check.mjs <origin>   (e.g. https://openmusic.lol)
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL. design-lint T28 / conv-558.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origin = process.argv[2];
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 't28-'));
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

const out = { origin };
try {
	await connect();
	await send('Page.enable');
	await send('Page.navigate', { url: origin + '/' });
	await sleep(3000);
	await ev(`localStorage.setItem('openmusic:diag:v1','t28-live-check-not-a-token'); localStorage.setItem('openmusic:action-log:v1', JSON.stringify([{t:Date.now(),ev:'t28.live-check'}])); true`);
	let held = null;
	listeners.push((m) => { if (m.method === 'Fetch.requestPaused') held = m.params; });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/diag*', requestStage: 'Request' }] });
	await send('Page.navigate', { url: origin + '/settings/activity' });
	await sleep(3500);
	const READ = `(() => { const b = [...document.querySelectorAll('button.item')].find(x => /upload/i.test(x.getAttribute('aria-label')||'') || x.querySelector('.lucide-upload, [data-busy-icon]'));
		if (!b) return { found: false, buttons: [...document.querySelectorAll('button')].map(x=>x.getAttribute('aria-label')).slice(0,20) };
		const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); const spin = b.querySelector('[data-busy-icon]');
		return { found: true, label: b.getAttribute('aria-label'), disabled: b.disabled, ariaBusy: b.getAttribute('aria-busy'), spinner: !!spin,
			spinnerAnim: spin ? getComputedStyle(spin).animationName : null, uploadIcon: !!b.querySelector('.lucide-upload'), w: Math.round(r.width), h: Math.round(r.height), opacity: cs.opacity }; })()`;
	out.before = await ev(READ);
	await ev(`(() => { const b = [...document.querySelectorAll('button.item')].find(x => x.querySelector('.lucide-upload')); b.click(); return true })()`);
	await sleep(600);
	out.heldRequest = held ? held.request.method + ' ' + held.request.url : null;
	out.pending = await ev(READ);
	if (held) await send('Fetch.fulfillRequest', { requestId: held.requestId, responseCode: 401, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{"error":"t28 live check"}').toString('base64') });
	await sleep(800);
	out.settled = await ev(READ);
	const p = out.pending, b = out.before, s = out.settled;
	out.verdict = !!(held && p?.disabled && p?.ariaBusy === 'true' && p?.spinner && !p?.uploadIcon && p.w === b.w && p.h === b.h && p.opacity === '1' && s && !s.disabled && !s.spinner && s.uploadIcon) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	process.exitCode = out.verdict === 'PASS' ? 0 : 1;
}
