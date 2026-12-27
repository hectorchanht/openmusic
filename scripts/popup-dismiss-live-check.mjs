// Popup light-dismiss live check (canon conv-679, design-lint T41) on a deployed origin, at 320x640:
// opens the video quality menu in Now Playing and a settings hint with real mouse and touch input, then
//   inside    a press on the popup's own padding keeps it open
//   outside   a press elsewhere closes it, and the layer under it stays (the video, the settings page)
//   escape    Escape closes the menu alone, Now Playing stays open
// Every /api/* call is failed locally, so the probe never reaches the server.
// Usage: node scripts/popup-dismiss-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, connectFirstPage, finish } = launchChrome('popup-dismiss', {
	flags: ['--lang=en'],
	onEvent: (m) => { if (m.method === 'Fetch.requestPaused') void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }); }
});
const track = { uid: 'ytmusic:popupprobe1', source: 'ytmusic', songid: 'popupprobe1', title: 'Popup probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
const SEED = {
	'openmusic:player:v1': { v: 1, current: track, queue: [track], currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: null, updatedAt: 0 },
	'openmusic:settings:v1': { videoEnabled: true }
};

const waitFor = async (what, expression, ms = 12_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression)) return;
	throw new Error(`timed out waiting for ${what}`);
};
const at = (sel, dx = 0.5, dy = 0.5) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width * ${dx}, y: r.top + r.height * ${dy} }; })()`);
const mouse = async (p) => {
	await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
	await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
	await sleep(350);
};
const touch = async (p) => {
	await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
	await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await sleep(350);
};
const shot = async (name) => { if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };

const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
const check = (name, ok) => { out.checks[name] = !!ok; };
try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
	await send('Emulation.setTouchEmulationEnabled', { enabled: true });
	await send('Network.enable');
	await send('Network.setBypassServiceWorker', { bypass: true });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) for (const [k, v] of Object.entries(${JSON.stringify(SEED)})) localStorage.setItem(k, JSON.stringify(v));` });

	// ---- the video quality menu ----
	await send('Page.navigate', { url: `${origin}/settings` });
	await waitFor('the mini player', `!!document.querySelector('.np-open')`, 25_000);
	await sleep(800);
	await ev(`document.querySelector('.np-open').click()`);
	await waitFor('the video button', `!!document.querySelector('.mv-icon')`);
	await sleep(600);
	await ev(`document.querySelector('.mv-icon').click()`);
	await waitFor('the video stage', `!!document.querySelector('.v-qbtn')`);
	await sleep(300);
	const menu = () => ev(`!!document.querySelector('.v-menu')`);
	const stage = () => ev(`!!document.querySelector('.vstage')`);
	for (const [how, press] of [['mouse', mouse], ['touch', touch]]) {
		await press(await at('.v-qbtn'));
		check(`menu, ${how}: its button opens it`, await menu());
		await shot(`menu-${how}-open`);
		if (how === 'mouse') { // a finger always lands on an item: the padding is 4px
			await press(await at('.v-menu', 0.5, 0.012));
			check(`menu, ${how}: a press on its own padding keeps it open`, await menu());
		}
		await press(await at('.vstage', 0.12, 0.12));
		check(`menu, ${how}: a press on the picture closes it, the video stays`, !(await menu()) && (await stage()));
		await shot(`menu-${how}-closed`);
		if (await menu()) await press(await at('.v-qbtn'));
	}
	await mouse(await at('.v-qbtn'));
	const opened = await menu();
	for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(600);
	check('menu: Escape closes it alone, the video stays', opened && !(await menu()) && (await stage()));

	// ---- a settings hint ----
	await send('Page.navigate', { url: `${origin}/settings/playback` });
	await waitFor('a settings hint', `!!document.querySelector('h2 .info')`, 25_000);
	await sleep(800);
	const hint = () => ev(`document.querySelector('h2 .info').getAttribute('aria-expanded') === 'true'`);
	await touch(await at('h2 .info'));
	check('hint, touch: its button opens it', await hint());
	await shot('hint-open');
	await touch(await at('h2 .desc'));
	check('hint, touch: a press on its text keeps it open', await hint());
	const clear = await ev(`(() => { const hot = [...document.querySelectorAll('a, button, input, select, label, summary, .desc.open, [role=button]')].map((e) => e.getBoundingClientRect()); const far = 14; // Chrome moves a tap onto a control next to it
		for (let y = 60; y < innerHeight - 60; y += 6) for (let x = 6; x < innerWidth; x += 12) if (!hot.some((r) => x > r.left - far && x < r.right + far && y > r.top - far && y < r.bottom + far)) return { x, y }; return null; })()`);
	if (!clear) throw new Error('no empty spot on the settings page to press');
	await touch(clear);
	check('hint, touch: a press elsewhere closes it', !(await hint()));
	await shot('hint-closed');
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	await finish(out);
}
