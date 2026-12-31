// Seek bar live check (SEEKBAR-GATE, src/lib/components/SeekBar.svelte) on a deployed origin, at 320x640 with
// real touch input. The audio element is given a 200 s song at 50 s, with 0-80 s and 150-170 s downloaded:
//   mini     the grey parts show; a tap or a sideways drag on the top edge seeks, Now Playing stays shut;
//            an up/down drag does not seek; a tap on the song still opens Now Playing
//   full     the grey parts show; a tap past what is downloaded seeks there
//   rail     same line, same height for track, grey and played part
// Every /api/* call is failed locally, so the probe never reaches the server.
// Usage: node scripts/seek-bar-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, waitFor, shot, start, finish } = launchOfflinePlayer('seek-bar', origin, shots);
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
const check = (name, ok, detail) => { out.checks[name] = ok ? true : (detail ?? false); };
const touch = (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
const box = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
/** One song on the element, whatever the network does. `seeks` collects every position it is sent to. */
const fakeSong = () => ev(`(() => {
	const a = document.querySelector('audio');
	const parts = [[0, 80], [150, 170]];
	window.seeks ??= [];
	let at = 50;
	const props = { duration: { get: () => 200 }, buffered: { get: () => ({ length: parts.length, start: (i) => parts[i][0], end: (i) => parts[i][1] }) },
		currentTime: { get: () => at, set: (v) => { at = v; seeks.push(Math.round(v)); } } };
	for (const [k, d] of Object.entries(props)) Object.defineProperty(a, k, { configurable: true, ...d });
	a.play = () => Promise.resolve();
	for (const e of ['loadedmetadata', 'progress', 'timeupdate']) a.dispatchEvent(new Event(e));
})()`);
const seeks = () => ev(`seeks.splice(0)`);
const press = async (x, y) => { await touch('touchStart', x, y); await touch('touchEnd'); };
/** Do `act` on a bar and return where it seeked. While a song loads, a moving line takes the mini bar's place;
 *  a gesture that this cut short says nothing about the bar, so it is done again on the new one. */
const gesture = async (bar, act, want) => {
	for (let i = 0; i < 5; i++) {
		await waitFor(bar, `!!(window.bar = document.querySelector('${bar}'))`);
		await fakeSong();
		await sleep(100);
		await seeks();
		await act();
		for (let t = 0; t < 20 && want && !(await ev('seeks.length')); t++) await sleep(50);
		await sleep(150);
		if (await ev('bar.isConnected')) return seeks();
	}
	return ['the bar never stayed'];
};
const near = (list, want) => list.length === 1 && Math.abs(list[0] - want) <= 2;
const parts = (bar) => ev(`[...document.querySelectorAll('${bar} .seek-buf')].map((e) => [parseFloat(e.style.left), parseFloat(e.style.width)].map(Math.round)).join(' ')`);
const lines = (bar) => ev(`JSON.stringify(['.seek-buf', '.scrub-fill'].map((s) => { const r = document.querySelector('${bar} ' + s).getBoundingClientRect(); return [r.top, r.height]; }))`);
const npOpen = () => ev(`!!document.querySelector('.scrubber.full')`);

try {
	await start({ touch: true });
	// Offline the seeded song has no sound, so the app would move on to the next one mid-check: hide the error.
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('error', (e) => { if (e.target instanceof HTMLMediaElement) e.stopImmediatePropagation(); }, true)` });
	await send('Page.navigate', { url: `${origin}/settings` });
	await waitFor('the mini player', `!!document.querySelector('.np-open')`, 25_000);
	await sleep(1500);
	await fakeSong();
	await waitFor('the mini bar', `document.querySelectorAll('.scrubber.mini .seek-buf').length === 2`);
	await sleep(500);
	await seeks();
	await shot('mini');
	const mini = await box('.scrubber.mini');
	const [a, b] = JSON.parse(await lines('.scrubber.mini'));
	check('mini: grey shows what is downloaded', (await parts('.scrubber.mini')) === '0,40 75,10', await parts('.scrubber.mini'));
	check('rail, mini: grey and played part on one line', a.join() === b.join(), { a, b });

	const y = mini.y + 6;
	let got = await gesture('.scrubber.mini', () => press(288, y), 1);
	check('mini: a tap past the grey seeks there', near(got, 180), got);
	check('mini: that tap does not open Now Playing', !(await npOpen()));

	let label;
	got = await gesture('.scrubber.mini', async () => {
		await touch('touchStart', 80, y);
		for (const x of [90, 110, 140, 160]) { await touch('touchMove', x, y + 1); await sleep(30); }
		await sleep(200);
		label = await box('.seek-time');
		await shot('mini-drag');
		await touch('touchEnd');
	}, 1);
	check('mini: the drag shows its time inside the screen', label && label.x >= 0 && label.x + label.w <= 320, label);
	check('mini: a sideways drag seeks once, on release', near(got, 100), got);

	got = await gesture('.scrubber.mini', async () => {
		await touch('touchStart', 80, y);
		for (const dy of [12, 30, 60]) { await touch('touchMove', 82, y - dy); await sleep(30); }
		await touch('touchEnd');
	}, 0);
	check('mini: an up/down drag does not seek', got.length === 0, got);

	const title = await box('.np-open .np-title, .np-open .np-meta');
	await press(title.x + 20, title.y + title.h / 2);
	await waitFor('Now Playing', `!!document.querySelector('.scrubber.full')`);
	check('mini: a tap on the song opens Now Playing', true);
	await sleep(1200);
	await fakeSong();
	await sleep(400);
	await seeks();
	await shot('full');
	check('full: grey shows what is downloaded', (await parts('.scrubber.full')) === '0,40 75,10', await parts('.scrubber.full'));
	const [c, d] = JSON.parse(await lines('.scrubber.full'));
	check('rail, full: grey and played part on one line', c.join() === d.join(), { c, d });
	const full = await box('.scrubber.full');
	got = await gesture('.scrubber.full', () => press(full.x + full.w * 0.95, full.y + full.h / 2), 1);
	check('full: a tap past the grey seeks there', near(got, 190), got);
	out.verdict = Object.values(out.checks).every((v) => v === true) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.message ?? e);
	await shot('failure').catch(() => {});
}
await finish(out);
