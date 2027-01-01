// Kit controls check in a real Chrome at 320x640, dark with the default accent and light with a changed
// one. Dialogs, switches and radios come from @dawn-studio/astryx-svelte; this drives them by keyboard:
//   sheets    focus starts inside, Tab and Shift+Tab never leave, Escape closes the top one only and
//             focus returns to the opener; a tap on the page works again while a sheet slides away
//   switch    Enter and a tap anywhere on its row flip it, in the accent colour; the (i) stays its own
//   arrows    language radio, icon tabs, video quality menu
// verify.mjs runs it on every build. Every /api/* call is failed locally.
// Usage: node scripts/kit-controls-live-check.mjs <origin> [screenshot folder]
// Needs Google Chrome (or CHROME=<path>). Exit 0 = PASS, 1 = FAIL.
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const MODES = [{ theme: 'dark' }, { theme: 'light', accent: '#2a5bd7' }];

/** One theme, in a Chrome of its own. */
async function run({ theme, accent }) {
	const { send, ev, waitFor, shot, start, openNowPlaying, openVideo, finish } = launchOfflinePlayer(`kit-controls-${theme}`, origin, shots);
	const KEYS = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
	const press = async (key, modifiers = 0) => {
		const k = { key, code: key, windowsVirtualKeyCode: KEYS[key], modifiers, ...(key === 'Enter' && { text: '\r' }) };
		await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
		await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
		await sleep(60);
	};
	const click = async (x, y) => {
		for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		await sleep(60);
	};
	const clickOn = async (sel, dx = 0.5) => {
		const p = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width * ${dx}, y: r.top + r.height / 2 }; })()`);
		await click(p.x, p.y);
	};
	const goto = async (path, ready) => {
		await send('Page.navigate', { url: origin + path });
		await waitFor(`${path}: ${ready}`, `document.readyState === 'complete' && location.pathname === ${JSON.stringify(path)} && !!document.querySelector(${JSON.stringify(ready)})`, 25_000);
		await sleep(700);
	};
	/** How many sheets are open. */
	const dialogs = () => ev(`document.querySelectorAll('dialog:modal').length`);
	const settled = (n) => waitFor(`${n} open sheet(s)`, `document.querySelectorAll('dialog').length === ${n} && document.querySelectorAll('dialog:modal').length === ${n}`, 4000).then(() => sleep(250));
	const focusIn = () => ev(`[...document.querySelectorAll('dialog:modal')].at(-1)?.contains(document.activeElement) === true`);
	const mark = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); e.focus(); window.__opener = e; return document.activeElement === e; })()`);
	const atOpener = () => ev(`document.activeElement === window.__opener`);

	const out = { origin, at: new Date().toISOString(), viewport: '320x640', theme, accent: accent ?? 'default', checks: {} };
	const check = (name, ok) => { out.checks[name] = !!ok; };

	/** The open sheet: focus inside, Tab stays, the panel fits and wears the app's look. */
	async function inside(name) {
		check(`${name}: focus starts inside`, await focusIn());
		const stops = await ev(`[...document.querySelectorAll('dialog:modal')].at(-1).querySelectorAll('button, input, a[href], textarea, select').length`);
		let left = 0;
		for (let i = 0; i < Math.min(stops + 3, 40); i++) { await press('Tab'); if (!(await focusIn())) left++; }
		for (let i = 0; i < 4; i++) { await press('Tab', 8); if (!(await focusIn())) left++; }
		check(`${name}: Tab stays inside`, left === 0);
		const look = await ev(`(() => { const d = [...document.querySelectorAll('dialog:modal')].at(-1), p = d.querySelector('.inner > *'), r = p.getBoundingClientRect(), s = getComputedStyle(p); return { name: d.getAttribute('aria-label'), fits: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight + 1 && r.height > 60 && p.scrollWidth <= p.clientWidth + 1, font: s.fontFamily === getComputedStyle(document.body).fontFamily, ink: s.color === getComputedStyle(document.body).color }; })()`);
		check(`${name}: has a name, fits 320px, the app's font and ink`, look.name && look.fits && look.font && look.ink);
	}

	try {
		await start({ touch: false });
		const song = { uid: 'ytmusic:popupprobe1', source: 'ytmusic', songid: 'popupprobe1', title: 'Popup probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
		// A recogniser that only listens, so the voice sheet stays on its language choice.
		await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.SpeechRecognition = window.webkitSpeechRecognition = class { start() {} stop() {} abort() {} };` });

		const settings = { videoEnabled: true, appLang: 'en', theme, ...(accent && { accent }) };
		await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('openmusic:settings:v1', ${JSON.stringify(JSON.stringify(settings))}); localStorage.setItem('openmusic:library:v1', ${JSON.stringify(JSON.stringify({ liked: [song], playlists: [], downloads: [] }))});` });

		// ---- the song menu, then a sheet opened from it ----
		await goto('/library', '.row-menu');
		await mark('.row-menu');
		await press('Enter');
		await settled(1);
		await inside('song menu');
		await shot(`${theme}-menu`);
		await press('Escape');
		await settled(0);
		check('song menu: Escape closes it, focus returns, the page stays', (await atOpener()) && (await ev(`location.pathname === '/library'`)));
		await press('Enter');
		await settled(1);
		// The sheet is still sliding away: the page under it must already take the tap.
		await ev(`void (window.__freed = new Promise((done) => { const d = document.querySelector('dialog'); const look = () => (d.matches(':modal') ? requestAnimationFrame(look) : done(d.isConnected && !document.elementFromPoint(160, 300).closest('dialog'))); look(); }))`);
		await click(160, 8);
		check('song menu: a tap outside closes it and frees the page at once', await ev(`Promise.race([window.__freed, new Promise((r) => setTimeout(r, 3000, false))])`));
		await settled(0);

		await mark('.row-menu');
		await press('Enter');
		await settled(1);
		await ev(`[...document.querySelectorAll('dialog button')].find((b) => b.textContent.trim() === 'Info').focus()`);
		await press('Enter');
		await waitFor('the song info sheet', `!!document.querySelector('dialog:modal .detail')`);
		await sleep(400);
		await inside('song info, opened from the menu');
		for (let i = 0; i < 2 && (await dialogs()); i++) { await press('Escape'); await sleep(450); }
		check('song info: closed, focus is back on the row that opened the menu', (await dialogs()) === 0 && (await atOpener()));

		// ---- switches ----
		await goto('/settings', '.setting-toggle input[role=switch]');
		const sw = `document.querySelector('.setting-toggle input[role=switch]')`;
		const on = () => ev(`${sw}.checked`);
		await mark('.setting-toggle input[role=switch]');
		const was = await on();
		await press('Enter');
		check('switch: Enter flips it', (await on()) === !was);
		await clickOn('.setting-toggle', 0.3);
		check('switch: a press on its row flips it', (await on()) === was);
		if (!was) await press('Enter');
		await sleep(300);
		const paint = await ev(`(() => { const t = ${sw}.nextElementSibling, r = t.getBoundingClientRect(), d = document.body.appendChild(document.createElement('i')); d.style.color = 'var(--color-primary)'; const row = t.closest('.setting-toggle').getBoundingClientRect(); const o = { accent: getComputedStyle(t).backgroundColor === getComputedStyle(d).color, size: r.width + 'x' + r.height, right: row.right - r.right < 24, color: getComputedStyle(d).color }; d.remove(); return o; })()`);
		check('switch: 40x22, at the end of the row, in the accent colour', paint.accent && paint.size === '40x22' && paint.right);
		if (accent) check('the changed accent is the one in use', paint.color === 'rgb(42, 91, 215)');
		await shot(`${theme}-switch`);
		const hinted = '.setting-toggle .info';
		if (await ev(`!!document.querySelector('${hinted}')`)) {
			const before = await ev(`document.querySelector('${hinted}').closest('.setting-toggle').querySelector('input').checked`);
			await clickOn(hinted);
			check('switch: its (i) opens the hint and does not flip it', await ev(`document.querySelector('${hinted}').getAttribute('aria-expanded') === 'true' && document.querySelector('${hinted}').closest('.setting-toggle').querySelector('input').checked === ${before}`));
		}
		await goto('/settings/home', '.rrow input[role=switch]');
		const home = `document.querySelector('.rrow input[role=switch]').checked`;
		const shown = await ev(home);
		await clickOn('.rrow .om-switch');
		check('switch on the home list: a press flips it', (await ev(home)) === !shown);
		await shot(`${theme}-home-switches`);

		// ---- icon tabs ----
		await goto('/settings/translation', '[role=tablist] [role=tab]');
		await mark('[role=tablist] [aria-selected=true]');
		await press('ArrowRight');
		check('tabs: the right arrow opens the next one', await ev(`(() => { const t = [...document.querySelectorAll('[role=tablist] [role=tab]')]; return t[1] === document.activeElement && t[1].getAttribute('aria-selected') === 'true' && t.filter((x) => x.tabIndex === 0).length === 1; })()`));

		// ---- the voice sheet's language ----
		await ev(`document.querySelector('.voice-fab').focus()`);
		await mark('.voice-fab');
		await press('Enter');
		await settled(1);
		await waitFor('the language choice', `!!document.querySelector('dialog input[type=radio]')`);
		await inside('voice');
		await ev(`(document.querySelector('dialog input[type=radio]:checked') ?? document.querySelector('dialog input[type=radio]')).focus()`);
		const lang = () => ev(`document.querySelector('dialog input[type=radio]:checked')?.value`);
		const spoke = await lang();
		await press('ArrowRight');
		await sleep(150);
		check('language: the right arrow picks the next one', (await lang()) !== spoke && (await focusIn()));
		await shot(`${theme}-voice`);
		await press('Escape');
		await settled(0);
		check('voice: Escape closes it, focus returns', await atOpener());

		// ---- Now Playing: its tabs, a sheet above it, the video menu ----
		await openNowPlaying();
		await ev(`document.querySelector('.np [data-tab=queue]').click()`);
		await sleep(400);
		await mark('.np [data-tab=queue]');
		await press('ArrowRight');
		check('player tabs: the right arrow opens Lyrics', await ev(`document.activeElement.dataset.tab === 'lyrics' && document.activeElement.getAttribute('aria-selected') === 'true'`));
		await waitFor('the lyrics settings button', `!!document.querySelector('.np .lyr-set')`);
		await sleep(500);
		await mark('.np .lyr-set');
		await press('Enter');
		await settled(1);
		await inside('lyrics settings');
		await shot(`${theme}-lyrics-settings`);
		await press('Escape');
		await settled(0);
		check('lyrics settings: Escape closes it alone, focus returns', (await atOpener()) && (await ev(`!!document.querySelector('.np')`)));
		await openVideo();
		await mark('.v-qbtn');
		await press('Enter');
		await sleep(200);
		const item = () => ev(`[...document.querySelectorAll('.v-menu [role=menuitemradio]')].indexOf(document.activeElement)`);
		const from = await item();
		await press('ArrowDown');
		const to = await item();
		await shot(`${theme}-video-menu`);
		await press('Escape');
		check('video quality: focus opens on the chosen one, the down arrow moves, Escape returns it', from >= 0 && to >= 0 && to !== from && (await atOpener()) && !(await ev(`!!document.querySelector('.v-menu')`)));
		out.failed = Object.keys(out.checks).filter((k) => !out.checks[k]);
		out.verdict = out.failed.length ? 'FAIL' : 'PASS';
	} catch (e) {
		out.error = String(e);
		await shot(`${theme}-failure`).catch(() => {});
		out.verdict = 'FAIL';
	} finally {
		await finish(out);
	}
	return out.verdict === 'PASS';
}

const passed = await Promise.all(MODES.map(run));
process.exitCode = passed.every(Boolean) ? 0 : 1;
