// Click-to-play live check (CLICK-PLAY-QUEUE-GATE, conv-752) on a deployed origin, at 320x640 (and /tv wide).
// Two songs were played, one is playing, two are lined up. A click on a song in Library, Search, an artist
// page or /tv must land right after the playing song, under every played one; the Play button of a
// chart pack must keep the played songs above the pack while its first song is still loading.
// Usage: node scripts/click-play-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, waitFor, shot, start, finish } = launchOfflinePlayer('click-play', origin, shots);
const out = { origin, at: new Date().toISOString(), checks: {}, seen: {} };
const PLAYED = ['Yellow', 'Clocks', 'Fix You'];
const LINED_UP = ['Sparks', 'Trouble'];
const song = (n, title, artist) => ({ uid: `kuwo:${n}`, source: 'kuwo', songid: `${n}`, title, artist, album: '', cover: null, audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 });
const queue = [...PLAYED, ...LINED_UP].map((x, i) => song(900001 + i, x, 'Coldplay'));
const seed = {
	'openmusic:player:v1': { v: 1, current: queue[2], queue, currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: queue[0].uid, updatedAt: 0 },
	'openmusic:library:v1': { liked: [song(900011, 'Hello', 'Adele'), song(900012, 'Skyfall', 'Adele')], playlists: [], downloads: [], favArtists: [] }
};
/** The saved queue, as titles. */
const titles = async () => JSON.parse(await ev(`JSON.stringify(JSON.parse(localStorage.getItem('openmusic:player:v1')).queue.map((t) => t.title))`));
/** The clicked song sits right after the playing one, under every played song; with the Up Next setting on
 *  "Preserve" the lined-up songs follow it (on "Generate", the default, similar songs replace them). */
async function expectSplice(name, { keep = false, title } = {}) {
	await waitFor('the queue', `((q) => q[3] && q[3].title !== 'Sparks')(JSON.parse(localStorage.getItem('openmusic:player:v1')).queue)`, 15_000).catch(() => {});
	const q = (await titles()).slice(0, 7);
	out.seen[name] = q;
	out.checks[name] = q.slice(0, 3).join() === PLAYED.join() && !!q[3] && (title ? q[3] === title : !LINED_UP.includes(q[3])) && (!keep || q.slice(4, 6).join() === LINED_UP.join()) || q;
}
/** Each visit starts again from the seeded queue. */
async function visit(path, ready) {
	await send('Page.navigate', { url: 'about:blank' });
	await sleep(1500); // the page left behind saves its queue once more while it goes away
	await send('Page.navigate', { url: `${origin}${path}` });
	await waitFor(`${path} to be ready`, `location.pathname === '${path.split('?')[0]}' && document.readyState === 'complete' && (${ready})`, 40_000);
	await sleep(1000);
	const q = await titles();
	if (q.join() !== [...PLAYED, ...LINED_UP].join()) throw new Error(`${path} did not start from the seeded queue: ${q.slice(0, 7)}`);
}
/** What the Up Next pane shows: every row's title, and whether it is drawn as played. */
async function pane() {
	await ev(`document.querySelector('.np-open').click()`);
	await waitFor('the Up Next tab', `!!document.querySelector('[data-tab="queue"]')`);
	await ev(`document.querySelector('[data-tab="queue"]').click()`);
	await waitFor('the Up Next rows', `document.querySelectorAll('.q-row').length >= 4`);
	await sleep(800);
	return JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.q-row')].slice(0, 8).map((r) => ({ text: r.innerText.split('\\n').map((x) => x.trim()).filter(Boolean)[0], played: !!r.closest('li.is-played') })))`));
}

try {
	await start({ touch: true });
	await send('Fetch.disable');
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, JSON.stringify(v));` });
	const rowNamed = (title) => `[...document.querySelectorAll('main *')].find((e) => !e.children.length && e.textContent.trim() === ${JSON.stringify(title)})`;
	const clickRow = (title) => ev(`(() => { const e = ${rowNamed(title)}; (e.closest('button') ?? e.closest('li').querySelector('button')).click(); })()`);

	await visit('/library?tab=liked', `!!${rowNamed('Hello')}`);
	await clickRow('Hello');
	await expectSplice('library', { title: 'Hello' });
	const rows = await pane();
	out.seen.pane = rows;
	out.checks['Up Next shows the played songs, dimmed, above the clicked one'] = rows.slice(0, 3).map((r) => r.text).join() === PLAYED.join() && rows.slice(0, 3).every((r) => r.played) ? true : rows;
	await shot('up-next');

	await visit('/search?q=adele%20hello', `!!${rowNamed('Hello')}`);
	await clickRow('Hello');
	await expectSplice('search', { title: 'Hello' });
	await shot('search');

	const first = `[...document.querySelectorAll('main li')].find((li) => li.querySelector('.row-menu') && li.querySelector('button'))`;
	await visit('/artist/Adele', `!!${first}`);
	await ev(`${first}.querySelector('button').click()`);
	await expectSplice('artist');
	await shot('artist');

	await visit('/charts/cantopop-2026', `!!document.querySelector('main button[aria-label="Play"]')`);
	await ev(`document.querySelector('main button[aria-label="Play"]').click()`);
	await waitFor('the pack in the queue', `JSON.parse(localStorage.getItem('openmusic:player:v1')).queue.length > 20`, 60_000);
	const pack = await titles();
	out.seen.pack = pack.slice(0, 6);
	out.checks['pack Play: the played songs stay above the pack'] = pack.slice(0, 3).join() === PLAYED.join() ? true : pack.slice(0, 6);
	await shot('pack');

	await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
	await visit('/tv', `document.querySelectorAll('[data-tv-row="cantopop-2026"] .tv-tile').length > 5`);
	await ev(`document.querySelectorAll('[data-tv-row="cantopop-2026"] .tv-tile')[3].click()`);
	await expectSplice('TV shelf');
	await shot('tv');

	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) localStorage.setItem('openmusic:settings:v1', JSON.stringify({ tapUpnext: 'preserve' }));` });
	await visit('/library?tab=liked', `!!${rowNamed('Hello')}`);
	await clickRow('Hello');
	await expectSplice('library, Preserve: the lined-up songs stay too', { keep: true, title: 'Hello' });
	out.verdict = Object.values(out.checks).every((v) => v === true) ? 'PASS' : 'FAIL';
} catch (e) {
	out.verdict = 'FAIL';
	out.error = String(e?.message ?? e);
	await shot('failure').catch(() => {});
}
await finish(out);
