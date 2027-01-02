// Shelf live check (SHELF-SCOPE-GATE, conv-744 + conv-747) on a deployed origin, at 320x640.
// Offline part (every /api/* call is failed locally): a Liked list with a repeated song shows it once and
// Shuffle queues that list only; a chart pack whose files are on the device, all but one, counts them,
// keeps the count after leaving the page and coming back, and a run with every file present asks for nothing.
// Online part: Shuffle on all albums of an artist queues that artist's songs, each once.
// Usage: node scripts/shelf-scope-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { JPOP_2026 } from '../src/lib/data/jpop-2026.ts';
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, waitFor, shot, start, finish } = launchOfflinePlayer('shelf-scope', origin, shots);
const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
const check = (name, ok, detail) => { out.checks[name] = ok ? true : (detail ?? false); };
const go = (path) => send('Page.navigate', { url: `${origin}${path}` });
const press = (label) => ev(`document.querySelector('main button[aria-label="${label}"]').click()`);
const count = () => ev(`document.querySelector('[data-pack-progress]')?.textContent ?? null`);
const saved = async () => JSON.parse(await ev(`JSON.stringify(JSON.parse(localStorage.getItem('openmusic:player:v1')).queue.map((t) => ({ uid: t.uid, title: t.title, artist: t.artist })))`));
// What a press added. The songs played before it stay in front as history (conv-752), so they are left out. (Not
// "from the playing song on": offline the player skips songs it cannot fetch, so they turn into history too.)
let before = new Set();
const shuffleShelf = async () => { before = new Set((await saved()).map((t) => t.uid)); await press('Shuffle'); };
const queue = async () => (await saved()).filter((t) => !before.has(t.uid));
/** From now until the next full page load, a request that would fetch a song gets no answer, so a download stays under way. */
const hold = () => ev(`(() => { const real = fetch; window.fetch = (u, o) => { const x = new URL(String(u?.url ?? u), location.href); return x.origin === location.origin && !x.pathname.startsWith('/api/') ? real(u, o) : new Promise(() => {}); }; })()`);
const seen = (s) => waitFor(`"${s}"`, `!!document.body?.innerText.includes(${JSON.stringify(s)})`, 25_000);
const total = JPOP_2026.length;

try {
	await start({ touch: true });
	await go('/settings');
	await waitFor('the app', `document.readyState === 'complete' && !!document.querySelector('nav')`, 25_000);
	await ev(`new Promise((done, fail) => {
		const song = (n, title, artist, source = 'kuwo') => ({ uid: source + ':' + n, source, songid: '' + n, title, artist, album: '', cover: null, audioUrl: null, detailsLoaded: false });
		const pack = ${JSON.stringify(JPOP_2026.map(({ artist, title }) => ({ artist, title })))}.map((s, i) => song(100 + i, s.title, s.artist));
		const liked = [song(1, 'Hello', 'Adele'), song(1, 'Hello', 'Adele', 'qq'), song(2, 'Skyfall', 'Adele'), song(3, 'Yellow', 'Coldplay')];
		localStorage.setItem('openmusic:library:v1', JSON.stringify({ liked, playlists: [], downloads: pack, favArtists: [] }));
		const r = indexedDB.open('openmusic-blobs', 1);
		r.onupgradeneeded = () => r.result.createObjectStore('tracks');
		r.onerror = () => fail(r.error);
		r.onsuccess = () => {
			const t = r.result.transaction('tracks', 'readwrite');
			for (const s of pack.slice(1)) t.objectStore('tracks').put(new Blob([new Uint8Array(9000)], { type: 'audio/mpeg' }), s.uid);
			t.oncomplete = () => { r.result.close(); done(true); };
		};
	})`);

	await go('/library?tab=liked');
	await seen('Yellow');
	const rows = await ev(`[...document.querySelectorAll('main *')].filter((e) => !e.children.length && e.textContent.trim() === 'Hello').length`);
	check('Liked: a song saved from two sources is one row', rows === 1, rows);
	await shot('liked');
	await shuffleShelf();
	await sleep(1500);
	const q = (await queue()).map((t) => t.title).sort().join(', ');
	check('Liked: Shuffle queues the Liked songs only', q === 'Hello, Skyfall, Yellow', q);

	await go('/charts/jpop-2026');
	await waitFor('the pack', `!!document.querySelector('main button[aria-label="Download all"]')`, 25_000);
	await sleep(2000);
	await hold();
	await press('Download all');
	const want = `${total - 1}/${total}`;
	await waitFor(want, `document.querySelector('[data-pack-progress]')?.textContent === '${want}'`, 25_000).catch(() => {});
	check('pack: songs on the device are counted at once', (await count()) === want, await count());
	await shot('pack-running');
	await ev(`document.querySelector('nav a[href^="/library"]').click()`);
	await waitFor('the library', `location.pathname === '/library' && !document.querySelector('[data-pack-progress]')`);
	await ev('history.back()');
	await waitFor('the pack again', `location.pathname === '/charts/jpop-2026' && !!document.querySelector('main button[aria-label="Download all"]')`);
	check('pack: the count is still there after a page change', (await count()) === want, await count());
	check('pack: nothing is wider than the screen', await ev('document.documentElement.scrollWidth <= innerWidth'));
	await shot('pack-returned');

	// Put the last file in place and start again on a fresh page: a run with nothing to fetch.
	await ev(`new Promise((done) => { const r = indexedDB.open('openmusic-blobs', 1); r.onsuccess = () => { const t = r.result.transaction('tracks', 'readwrite'); t.objectStore('tracks').put(new Blob([new Uint8Array(9000)], { type: 'audio/mpeg' }), 'kuwo:100'); t.oncomplete = () => { r.result.close(); done(true); }; }; })`);
	await go('/charts/jpop-2026?again');
	await waitFor('the pack', `location.search === '?again' && document.readyState === 'complete' && !!document.querySelector('main button[aria-label="Download all"]')`, 25_000);
	await sleep(3000);
	await ev(`(() => { const real = fetch; window.__asked = []; window.fetch = (u, o) => { const s = String(u?.url ?? u); if (/stream|\\/detail|\\/search|\\.(mp3|flac|m4a)/.test(s)) window.__asked.push(s); return real(u, o); }; })()`);
	await press('Download all');
	await seen(`${total}/${total}`);
	const asked = JSON.parse(await ev('JSON.stringify(window.__asked)'));
	check('pack: with every file present a press fetches no song', asked.length === 0, asked.slice(0, 5));
	await shot('pack-again');

	await send('Fetch.disable');
	await go('/artist/Adele/albums');
	await waitFor('the albums', `document.querySelectorAll('main .list .al-name').length > 2`, 30_000);
	await shuffleShelf();
	await waitFor('the queue', `JSON.parse(localStorage.getItem('openmusic:player:v1')).queue.length > ${before.size + 20}`, 60_000).catch(() => {});
	const all = await queue();
	const strangers = all.filter((t) => !/adele/i.test(t.artist));
	const names = all.map((t) => `${t.artist} ${t.title}`.toLowerCase());
	out.artistQueue = all.length;
	check('all albums: Shuffle queues many songs of the artist', all.length > 20, all.length);
	check('all albums: nobody else is in the queue', strangers.length === 0, strangers.slice(0, 5));
	check('all albums: no song twice', new Set(names).size === names.length, names.filter((n, i) => names.indexOf(n) !== i));
	await shot('albums');
	out.verdict = Object.values(out.checks).every((v) => v === true) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.message ?? e);
	await shot('failure').catch(() => {});
}
await finish(out);
