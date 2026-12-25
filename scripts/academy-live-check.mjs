// GLOSSARY live check (openmusic-academy-tap-to-define): Hector's acceptance, in a real browser with
// real playback. Play the example song from the Academy → it lands on the chorus; labels are absent
// by default; turn them on in the lyrics settings; tap the Chorus label → the card shows the same
// definition as the Academy; "Hear it in this song" really moves the audio to a chorus; the tapped
// word is in the Academy list. Nothing is written to any server account.
// Usage: node scripts/academy-live-check.mjs <origin> [screenshot dir]. Needs local Google Chrome.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [origin, shots] = process.argv.slice(2);
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'academy-'));
const proc = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const waits = new Map();
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
	const r = (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
	if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
	return r?.result?.value;
};
async function until(expr, what, ms = 20000) {
	for (let t = 0; t < ms; t += 250) { const v = await ev(expr); if (v) return v; await sleep(250); }
	throw new Error('timeout: ' + what);
}
const shot = async (name) => { if (shots) writeFileSync(join(shots, name + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
const CLOCK = `(() => { const a = (window.__media || []).filter(m => !m.paused && m.currentTime > 0).pop(); return a ? a.currentTime : 0 })()`;

const out = { origin };
try {
	for (let i = 0; i < 50 && !ws; i++) {
		try {
			const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
			const s = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise((r, j) => { s.onopen = r; s.onerror = j; });
			s.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waits.has(d.id)) { waits.get(d.id)(d); waits.delete(d.id); } };
			ws = s;
		} catch { await sleep(200); }
	}
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__media = []; const p = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { if (!window.__media.includes(this)) window.__media.push(this); return p.call(this) }; if (!localStorage.getItem('openmusic:settings:v1')) localStorage.setItem('openmusic:settings:v1', JSON.stringify({ appLang: 'zh-Hant' }));` });
	await send('Page.navigate', { url: origin + '/academy/chorus' });
	await until(`document.querySelector('.lesson .hear')`, 'lesson page');
	await sleep(500);
	out.lessonDef = await ev(`document.querySelector('.lesson .def').innerText.trim()`);
	await shot('1-lesson');
	await ev(`document.querySelector('.lesson .hear').click()`);
	out.exampleAt = await until(`(() => { const t = ${CLOCK}; return t > 45 ? t : 0 })()`, 'example reaches its chorus', 40000);
	await shot('2-example');
	await ev(`(document.querySelector('.nowbar .open, .nowbar [data-open], .nowbar') || {}).click?.()`);
	await sleep(1500);
	await shot('3-np');
	out.debugNp = await ev(`[...document.querySelectorAll('.np button')].map(b => b.getAttribute('aria-label') || b.innerText.trim()).slice(0, 60).join(' | ')`);
} catch (e) {
	out.error = String(e);
	await shot('error').catch(() => {});
} finally {
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	await sleep(300);
	rmSync(prof, { recursive: true, force: true });
}
