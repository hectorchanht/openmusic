#!/usr/bin/env node
// Live check of FRICTION-GATE in a real Chrome at 320x640: resets, recent searches and sign-out act at once
// and Undo puts them back, a playlist is named in the app, and the update banner can be closed, stays closed
// for that build, and applies itself on return to an idle app.
// Every /api/* call is answered here with a made-up account, so the probe never reaches the server.
// Usage: node scripts/friction-gate-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
let session = true, logouts = 0;
const { send, ev, connectFirstPage, finish } = launchChrome('friction-gate', {
	flags: ['--lang=en'],
	onEvent: (m) => {
		if (m.method === 'Page.javascriptDialogOpening') { nativeDialogs++; void send('Page.handleJavaScriptDialog', { accept: false }); }
		if (m.method !== 'Fetch.requestPaused') return;
		const { requestId, request } = m.params, path = new URL(request.url).pathname;
		if (path === '/api/auth/logout') { logouts++; session = false; }
		const body = path === '/api/auth/session' ? { user: session ? { id: 'probe', email: 'probe@example.com' } : null, supporter: null } : path === '/api/auth/logout' ? { ok: true } : null;
		if (!body) return void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
		void send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
	}
});
let nativeDialogs = 0;
const track = { uid: 'ytmusic:frictionprobe', source: 'ytmusic', songid: 'frictionprobe', title: 'Friction probe', artist: 'Probe', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 };
const SEED = {
	'openmusic:settings:v1': { appLang: 'en', fontScaleApp: 110, showRowMenu: true },
	'openmusic:library:v1': { liked: [track], playlists: [], downloads: [] },
	'openmusic:search-history:v1': [{ query: 'jay', ts: 2 }, { query: 'eason', ts: 1 }]
};
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
const check = (name, ok) => { out.checks[name] = !!ok; };
const waitFor = async (what, expression, ms = 20_000) => {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ev(expression).catch(() => false)) return;
	throw new Error(`timed out waiting for ${what}`);
};
const shot = async (file) => { if (shots) writeFileSync(join(shots, `${file}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };
const go = async (path, ready) => { await send('Page.navigate', { url: origin + path }); await waitFor(`${path}`, ready); await sleep(900); };
const label = (l) => `document.querySelector('button[aria-label="${l}"]')`;
const click = async (js) => { await ev(`${js}.click()`); await sleep(400); };
const UNDO = `document.querySelector('.toast .act')`;
const dialog = () => ev(`!!document.querySelector('[role="alertdialog"]')`);
const stored = (key) => ev(`JSON.parse(localStorage.getItem('${key}'))`);

try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
	await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
	await go('/settings', `!!document.querySelector('main')`);
	await ev(`for (const [k, v] of Object.entries(${JSON.stringify(SEED)})) localStorage.setItem(k, JSON.stringify(v))`);

	await go('/settings', `!!${label('Reset to default')}`);
	await click(label('Reset to default'));
	check('reset: no dialog, done at once', !(await dialog()) && (await stored('openmusic:settings:v1')).fontScaleApp === 100);
	await shot('reset-undo');
	await click(UNDO);
	check('reset: Undo brings the setting back', (await stored('openmusic:settings:v1')).fontScaleApp === 110);

	const recent = async () => (await stored('openmusic:search-history:v1')).map((e) => e.query).join();
	await go('/search', `!!document.querySelector('.recent-del')`);
	await click(`document.querySelector('.recent-del')`);
	check('search: one keyword goes at once', !(await dialog()) && (await recent()) === 'eason');
	await click(UNDO);
	check('search: Undo brings it back', (await recent()) === 'jay,eason');
	await click(`document.querySelector('.suggest-clear')`);
	check('search: all go at once', !(await dialog()) && (await recent()) === '');
	await click(UNDO);
	check('search: Undo brings all back', (await recent()) === 'jay,eason');

	await go('/library', `!!document.querySelector('.row-menu')`);
	await click(`document.querySelector('.row-menu')`);
	await click(label('Add to playlist'));
	await click(label('New playlist…'));
	check('playlist: the name field is in the app and focused', await ev(`document.activeElement === document.querySelector('.inline-text input')`));
	await shot('new-playlist');
	await send('Input.insertText', { text: 'Road trip' });
	await sleep(200);
	await click(`document.querySelector('.inline-text button[type="submit"]')`);
	check('playlist: made with the song in it', JSON.stringify((await stored('openmusic:library:v1')).playlists.map((p) => [p.name, p.tracks.length])) === '[["Road trip",1]]');

	const signedIn = `document.querySelector('p.email')?.textContent === 'probe@example.com'`;
	await go('/settings/account', signedIn);
	await click(`[...document.querySelectorAll('main button')].find((b) => /Sign out/.test(b.textContent + b.ariaLabel))`);
	check('sign-out: signed out at once, server not called yet', !(await dialog()) && !(await ev(signedIn)) && logouts === 0);
	await shot('sign-out-undo');
	await click(UNDO);
	await sleep(5500);
	check('sign-out: Undo keeps the session', (await ev(signedIn)) && logouts === 0);
	await click(`[...document.querySelectorAll('main button')].find((b) => /Sign out/.test(b.textContent + b.ariaLabel))`);
	await sleep(5800);
	check('sign-out: final after the window', logouts === 1 && !(await ev(signedIn)));

	// A second script address in the same scope is, to the browser, a new build: it installs and waits.
	const bar = `!!document.querySelector('.update-bar')`;
	await go('/settings', `!!navigator.serviceWorker.controller || (location.reload(), false)`);
	await ev(`navigator.serviceWorker.register('/service-worker.js?probe=2').then(() => true)`);
	await waitFor('the update banner', bar, 60_000);
	await sleep(300);
	await shot('update-banner');
	await click(`document.querySelector('.update-close')`);
	check('banner: closes', !(await ev(bar)));
	await go('/settings', `navigator.serviceWorker.ready.then((r) => !!r.waiting)`);
	check('banner: stays closed for this build after a reload', !(await ev(bar)));
	const comeBack = (minutes) => ev(`(() => {
		const say = (v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); };
		const now = Date.now; window.__same = true;
		say('hidden'); Date.now = () => now() + ${minutes} * 60000; say('visible'); Date.now = now;
	})()`);
	await comeBack(10);
	await sleep(2500);
	check('update: a short absence does not reload', await ev(`window.__same === true`));
	await comeBack(31);
	await waitFor('the reload', `window.__same === undefined && document.readyState === 'complete'`);
	check('update: a long absence applies it', await ev(`navigator.serviceWorker.ready.then((r) => !r.waiting)`));
	check('no native dialog was ever opened', nativeDialogs === 0);
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.stack ?? e);
	await shot('error').catch(() => {});
}
await finish(out);
