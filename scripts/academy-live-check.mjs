// GLOSSARY live check (openmusic-academy-tap-to-define): Hector's acceptance, in a real browser with
// real playback. Play the example song from the Academy → it lands on the chorus; labels are absent
// by default; turn them on in the lyrics settings; tap the Chorus label → the card shows the same
// definition as the Academy; "Hear it in this song" really moves the audio to a chorus; the tapped
// word is in the Academy list. Nothing is written to any server account.
// Usage: node scripts/academy-live-check.mjs <origin> [screenshot dir]. Needs local Google Chrome.
// Exit 0 = PASS, 1 = FAIL.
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
	await ev(`document.querySelector('.np-open').click()`);
	await until(`document.querySelector('.np .lyrics p')`, 'lyrics pane');
	await sleep(1000);
	out.labelsOff = await ev(`document.querySelectorAll('.lyrics [data-term]').length`);
	await shot('3-labels-off');
	await ev(`[...document.querySelectorAll('.lyr-set')].find(b => b.offsetParent).click()`);
	await until(`document.querySelector('button.hit[aria-label="段落標籤"]')`, 'section label toggle');
	out.toggleDefault = await ev(`document.querySelector('button.hit[aria-label="段落標籤"]').getAttribute('aria-checked')`);
	await ev(`document.querySelector('button.hit[aria-label="段落標籤"]').scrollIntoView({ block: 'center' })`);
	await sleep(400);
	await shot('4-setting');
	await ev(`document.querySelector('button.hit[aria-label="段落標籤"]').click()`);
	await ev(`document.querySelector('button.hit[aria-label="段落標籤"]').closest('[role=dialog]').querySelector('.sheet-head button:last-child, .x').click()`);
	await until(`document.querySelector('.lyrics [data-term="chorus"]')`, 'chorus label');
	await sleep(700);
	out.labelsOn = await ev(`[...document.querySelectorAll('.lyrics [data-term]')].map(b => b.dataset.term)`);
	await shot('5-labels-on');
	const before = await ev(CLOCK);
	await ev(`document.querySelector('.lyrics [data-term="chorus"]').click()`);
	await until(`document.querySelector('[data-point-sheet="glossary"] .hear')`, 'definition card');
	await sleep(500);
	out.cardDef = await ev(`document.querySelector('[data-point-sheet="glossary"] .def').innerText.trim()`);
	out.button = await ev(`document.querySelector('[data-point-sheet="glossary"] .hear').innerText.trim()`);
	await shot('6-card');
	await ev(`document.querySelector('[data-point-sheet="glossary"] .hear').click()`);
	await sleep(1500);
	out.clock = { before, after: await ev(CLOCK) };
	out.singing = await until(`[...document.querySelectorAll('.lyrics p.active')].map(p => p.innerText.trim())[0]`, 'active line');
	await shot('7-after-listen');
	await ev(`document.querySelector('[data-point-sheet="glossary"] .more').click()`);
	await until(`location.pathname === '/academy/chorus' && !document.querySelector('.np')`, 'lesson from the card');
	await send('Page.navigate', { url: origin + '/academy' });
	out.learned = await until(`[...document.querySelectorAll('[data-testid="academy-learned"] li')].map(l => l.innerText.replace(/\\s+/g, ' ').trim()).join()`, 'learned list');
	await sleep(500);
	await shot('8-academy');
	await ev(`document.querySelector('.start').click()`);
	await until(`document.querySelector('.check .opt')`, 'check');
	await ev(`[...document.querySelectorAll('.check .opt')].find(o => o.innerText.trim() === '副歌').click()`);
	await sleep(300);
	await ev(`document.querySelector('.check .plain').click()`);
	await sleep(300);
	await shot('9-check');
	await ev(`document.querySelector('.check .go').click()`);
	out.afterCheck = await until(`document.querySelector('[data-testid="academy-learned"] .pill.learned')?.innerText.trim()`, 'learned pill');
	const moved = Math.abs(out.clock.after - out.clock.before);
	out.verdict = out.labelsOff === 0 && out.toggleDefault === 'false' && out.cardDef === out.lessonDef && moved > 20 && /原[諒谅]我/.test(out.singing) && /副歌/.test(out.learned) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
	await shot('error').catch(() => {});
} finally {
	console.log(JSON.stringify(out, null, 1));
	try { ws?.close(); } catch {}
	proc.kill();
	process.exitCode = out.verdict === 'PASS' ? 0 : 1;
	await sleep(300);
	rmSync(prof, { recursive: true, force: true });
}
