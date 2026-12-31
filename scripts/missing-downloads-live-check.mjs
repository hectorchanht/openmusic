// Missing downloads live check (RECONCILE-GATE, library.reconcileDownloads) on a deployed origin, at 320x640.
// Two songs are listed as downloaded and only the first has a file. After a launch the first keeps its tick,
// the second shows the "file missing" mark on Liked, and the Downloads tab offers to download it again.
// Every /api/* call is failed locally, so the probe never reaches the server.
// Usage: node scripts/missing-downloads-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, waitFor, shot, start, finish } = launchOfflinePlayer('missing-downloads', origin, shots);
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
const check = (name, ok, detail) => { out.checks[name] = ok ? true : (detail ?? false); };
const go = (path) => send('Page.navigate', { url: `${origin}${path}` });
/** The download mark on the row of a song: tick, alert, or none. */
const mark = (title) => ev(`(() => {
	const name = [...document.querySelectorAll('main *')].find((e) => !e.children.length && e.textContent.trim() === '${title}');
	let row = name;
	while (row && !row.querySelector('.lucide-check, .lucide-circle-alert')) row = row.parentElement;
	if (!row || (row.textContent.includes('Kept song') && row.textContent.includes('Gone song'))) return 'none';
	return row.querySelector('.lucide-circle-alert') ? 'alert' : 'tick';
})()`);

try {
	await start({ touch: true });
	// Offline the seeded song has no sound, so the app would play the kept song's fake file: hide the error.
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('error', (e) => { if (e.target instanceof HTMLMediaElement) e.stopImmediatePropagation(); }, true)` });
	await go('/settings');
	await waitFor('the app', `document.readyState === 'complete' && !!document.querySelector('nav')`, 25_000);
	await ev(`new Promise((done, fail) => {
		const song = (n, title) => ({ uid: 'kuwo:' + n, source: 'kuwo', songid: '' + n, title, artist: 'Artist ' + n, album: '', cover: null, audioUrl: null, detailsLoaded: false });
		const list = [song(1, 'Kept song'), song(2, 'Gone song')];
		localStorage.setItem('openmusic:library:v1', JSON.stringify({ liked: list, playlists: [], downloads: list, favArtists: [] }));
		const r = indexedDB.open('openmusic-blobs', 1);
		r.onupgradeneeded = () => r.result.createObjectStore('tracks');
		r.onerror = () => fail(r.error);
		r.onsuccess = () => {
			const t = r.result.transaction('tracks', 'readwrite');
			t.objectStore('tracks').put(new Blob([new Uint8Array(200000)], { type: 'audio/mpeg' }), 'kuwo:1');
			t.oncomplete = () => { r.result.close(); done(true); };
		};
	})`);
	for (const tab of ['liked', 'downloads']) {
		await go(`/library?tab=${tab}`);
		await waitFor(`the ${tab} rows`, `!!document.body?.innerText.includes("Gone song")`, 25_000);
		await sleep(4000); // the launch pass waits for the page to be idle
		check(`${tab}: the song with a file keeps its tick`, (await mark('Kept song')) === 'tick', await mark('Kept song'));
		// (the Downloads rows are a windowed list: at 640 px the second one may not be drawn)
		if (tab === 'liked') check('liked: the song without one shows the alert', (await mark('Gone song')) === 'alert', await mark('Gone song'));
		await shot(tab);
	}
	const card = await ev(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim() || b.ariaLabel).filter((t) => /missing/i.test(t)).join(' | ')`);
	check('downloads: one offer, for one song', /\b1\b/.test(card), card);
	check('nothing is wider than the screen', await ev('document.documentElement.scrollWidth <= innerWidth'));
	out.verdict = Object.values(out.checks).every((v) => v === true) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.message ?? e);
	await shot('failure').catch(() => {});
}
await finish(out);
