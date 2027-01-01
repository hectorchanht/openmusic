#!/usr/bin/env node
// Live check of VOICE-DIRECT-GATE in a real Chrome at 320x640, against the real search and sources:
// typed and spoken requests play with no confirm step, the old song is never silenced while the new one is
// fetched, Undo brings it back, and with the keyboard up nothing in the sheet overlaps or is cut off.
// The microphone is a stand-in that "hears" a sentence; everything after it is the real app.
// Usage: node scripts/voice-direct-live-check.mjs <origin> [screenshot folder] [play|seed]
// The two parts share nothing; run them side by side, or leave the last argument out for both.
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, sleep } from './headless-chrome.mjs';

const [origin, shots, part] = process.argv.slice(2);
const KEYBOARD = 300;
const { send, ev, connectFirstPage, finish } = launchChrome('voice-direct', { flags: ['--lang=en', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {}, seen: {} };
const check = (name, ok) => { out.checks[name] = !!ok; };
const waitFor = async (what, expression, ms = 40_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression).catch(() => false)) return;
	throw new Error(`timed out waiting for ${what}`);
};
const shot = async (file) => { if (shots) writeFileSync(join(shots, `${file}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };

// Runs before the app: a microphone we can speak into, a keyboard we can raise, and a log of the sound.
const PROBE = `(() => {
	window.SpeechRecognition = window.webkitSpeechRecognition = class {
		start() { window.__mic = this; }
		stop() { this.onend?.(); }
		abort() { this.onend?.(); }
		say(text) { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal: false })] }); }
	};
	const vv = new EventTarget();
	let keyboard = 0;
	Object.defineProperties(vv, { height: { get: () => innerHeight - keyboard }, width: { get: () => innerWidth }, offsetTop: { value: 0 }, offsetLeft: { value: 0 }, scale: { value: 1 } });
	Object.defineProperty(window, 'visualViewport', { value: vv });
	window.__keyboard = (px) => { keyboard = px; vv.dispatchEvent(new Event('resize')); };
	window.__log = [];
	for (const type of ['pause', 'playing', 'emptied']) document.addEventListener(type, (e) => e.target.tagName === 'AUDIO' && __log.push(type), true);
	localStorage.setItem('openmusic:settings:v1', JSON.stringify({ appLang: 'en', voiceLang: 'yue', ...JSON.parse(localStorage.getItem('openmusic:settings:v1') ?? '{}') }));
})()`;
const AUDIO = `[...document.querySelectorAll('audio')].find((a) => a.src)`;
const label = (l) => `document.querySelector(${JSON.stringify(`.sheet button[aria-label="${l}"]`)})`;
const click = async (js) => { await ev(`${js}.click()`); await sleep(300); };
const state = () => ev(`(() => { const s = JSON.parse(localStorage.getItem('openmusic:player:v1') ?? '{}'); return { uid: s.current?.uid, title: s.current?.title, artist: s.current?.artist, queue: (s.queue ?? []).map((t) => t.artist + ' — ' + t.title) }; })()`);
const sounding = `(() => { const a = ${AUDIO}; return !!a && !a.paused && a.currentTime > 0.5; })()`;
const toast = () => ev(`document.querySelector('.toast')?.textContent.trim()`);
const openSheet = async () => { await ev(`document.querySelector('[aria-label^="Voice"]').click()`); await waitFor('the sheet', `!!${label('Type instead')}`); await sleep(400); };
const type = (text) => ev(`(() => { const i = document.querySelector('.sheet form input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
/** Direct children of the sheet that are on screen: none may overlap another, or leave the visible part. */
const layout = (kb) => ev(`(() => {
	const sheet = document.querySelector('.sheet'), box = sheet.getBoundingClientRect(), floor = innerHeight - ${kb};
	const kids = [...sheet.children].map((e) => [e.className.split(' ')[0] || e.tagName, e.getBoundingClientRect()]).filter(([n, r]) => r.height && n !== 'x');
	const overlap = kids.flatMap(([a, p], i) => kids.slice(i + 1).filter(([, q]) => p.top < q.bottom - 1 && q.top < p.bottom - 1 && p.left < q.right - 1 && q.left < p.right - 1).map(([b]) => a + '/' + b));
	const below = ['.mic', '.type', '.done'].filter((s) => { const r = sheet.querySelector(s)?.getBoundingClientRect(); return !r || r.bottom > floor + 1 || r.top < 0; });
	return { overlap, below, wide: sheet.scrollWidth > sheet.clientWidth || box.right > innerWidth, top: Math.round(box.top), bottom: Math.round(box.bottom), mic: Math.round(sheet.querySelector('.mic')?.getBoundingClientRect().width ?? 0) };
})()`);
const fits = (l) => !l.overlap.length && !l.below.length && !l.wide;

try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
	await send('Emulation.setTouchEmulationEnabled', { enabled: true });
	await send('Network.enable');
	await send('Network.setBypassServiceWorker', { bypass: true });
	await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
	await send('Page.navigate', { url: `${origin}/` });
	await waitFor('the voice button', `!!document.querySelector('[aria-label^="Voice"]')`);
	await sleep(1500);

	if (part !== 'seed') {
	// The sheet
	await openSheet();
	out.seen.examples = await ev(`[...document.querySelectorAll('.examples li')].map((e) => e.textContent)`);
	check('three examples in the chip language', out.seen.examples.length === 3 && out.seen.examples.every((x) => /\p{Script=Han}/u.test(x)));
	await shot('1-listening');
	await click(label('Type instead'));
	check('the field has the focus', await ev(`document.activeElement === document.querySelector('.sheet form input')`));
	await shot('2-typing');
	await ev(`__keyboard(${KEYBOARD})`);
	await sleep(400);
	out.seen.keyboardUp = await layout(KEYBOARD);
	check('keyboard up: nothing overlaps, mic + field + Done above it', fits(out.seen.keyboardUp));
	await shot('3-typing-keyboard');

	// Typed: a singer plays at once, from nothing
	await type('方大同');
	await ev(`document.querySelector('.sheet form').requestSubmit()`);
	await shot('4-working');
	await waitFor('the first song to sound', sounding, 60_000);
	await ev(`__keyboard(0)`);
	out.seen.toast1 = await toast();
	check('typed singer plays with no further tap; the sheet is gone', !(await ev(`!!document.querySelector('.sheet')`)));
	check('the toast offers Undo', /Undo/.test(out.seen.toast1 ?? ''));
	await shot('5-playing');
	await sleep(1500);
	const first = (out.seen.first = await state());
	check('it is that singer, with at least 3 more songs after it', /方大同|Khalil/.test(first.artist) && first.queue.length >= 4);

	// Spoken: stops by itself; the old song sounds until the cut
	await openSheet();
	check('the music waits while the microphone is open', await ev(`${AUDIO}.paused`));
	await ev(`__mic.say('播陳奕迅嘅十年')`);
	await shot('6-heard');
	await waitFor('the old song back during the search', `!document.querySelector('.mic') && !${AUDIO}.paused`, 6_000);
	await ev(`__log.length = 0; window.__src = ${AUDIO}.src; window.__gap = 0; window.__t = setInterval(() => { const a = ${AUDIO}; if (a.src === __src && a.paused) __gap++; }, 20)`);
	await waitFor('the sheet to finish', `!document.querySelector('.sheet')`, 60_000);
	await waitFor('the new song', `${AUDIO}.src !== __src && ${sounding}`, 30_000);
	out.seen.silentTicksBeforeCut = await ev(`clearInterval(__t), __gap`);
	check('the old song was never silent before the cut', out.seen.silentTicksBeforeCut === 0);
	out.seen.toast2 = await toast();
	const second = (out.seen.second = await state());
	check('a different song plays now', second.uid && second.uid !== first.uid);

	// Undo, within the 5 s the toast stays
	out.seen.undoShown = await ev(`!!document.querySelector('.toast .act')`);
	await ev(`document.querySelector('.toast .act')?.click()`);
	await waitFor('the first song back', `JSON.parse(localStorage.getItem('openmusic:player:v1')).current?.uid === ${JSON.stringify(first.uid)} && ${sounding}`, 30_000);
	const back = (out.seen.back = await state());
	check('Undo: same song and the same queue, playing', back.queue.slice(0, 4).join() === first.queue.slice(0, 4).join());

	}
	if (part !== 'play') {
	const before = (await state()).uid ?? null;
	await openSheet();
	await click(label('Type instead'));
	await type('播陳奕迅嘅十年');
	await click(label("I'm done"));
	await waitFor('the seed song', `!document.querySelector('.sheet') && ${sounding} && JSON.parse(localStorage.getItem('openmusic:player:v1')).current?.uid !== ${JSON.stringify(before)}`, 60_000);
	await waitFor('songs after the seed', `JSON.parse(localStorage.getItem('openmusic:player:v1')).queue.length >= 4`, 60_000).catch(() => {});
	out.seen.seed = await state();
	await shot('7-seeded');
	check('one song seeds at least 3 more', out.seen.seed.queue.length >= 4);

	// Not sure: choices
	await openSheet();
	await click(label('Type instead'));
	await type('播幾首張學友');
	await ev(`document.querySelector('.sheet form').requestSubmit()`);
	await waitFor('the choices', `document.querySelectorAll('.sheet .row').length > 1`, 60_000);
	await sleep(800);
	out.seen.choices = await ev(`[...document.querySelectorAll('.sheet .row')].slice(0, 6).map((e) => e.textContent.trim())`);
	check('several songs asked for: a list to pick from, and Play all', !!(await ev(`!!document.querySelector('.sheet .all')`)));
	await shot('8-choices');
	}
} catch (e) {
	out.error = e.message;
	out.seen.atError = await state().catch(() => null);
	out.seen.sheet = await ev(`document.querySelector('.sheet')?.textContent.trim().slice(0, 300)`).catch(() => null);
	await shot('error').catch(() => {});
}
out.verdict = !out.error && Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
await finish(out);
