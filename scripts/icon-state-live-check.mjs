// Icon state live check (ICON-STATE-GATE) on a deployed origin, at 320x640: the play button in the mini
// player and in Now Playing says Play while paused and Pause while a real song plays, in step with its
// glyph; the liked and download marks are named images; only the playing song is aria-current. Every
// visible button in the player has a name.
// Usage: node scripts/icon-state-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { judge, launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const chrome = launchOfflinePlayer('icon-state', origin, shots);
const { send, ev, waitFor, shot, start } = chrome;
const out = { origin, at: new Date().toISOString(), checks: {}, seen: {} };
const song = (n, title, artist) => ({ uid: `kuwo:${n}`, source: 'kuwo', songid: `${n}`, title, artist, album: '', cover: null, audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 });
const queue = [['Yellow', 'Coldplay'], ['Hello', 'Adele'], ['Clocks', 'Coldplay']].map((x, i) => song(900001 + i, ...x));
// Clocks is in the downloads list with no file behind it, so its row shows "File missing".
const seed = {
	'openmusic:player:v1': { v: 1, current: queue[1], queue, currentTime: 0, shuffle: false, repeatMode: 'off', upNextAnchorUid: queue[0].uid, updatedAt: 0 },
	'openmusic:library:v1': { liked: [queue[2]], playlists: [], downloads: [queue[2]], favArtists: [] },
	'openmusic:settings:v1': { appLang: 'en' }
};
/** A real tap: Chrome only lets a page start sound after one. */
const tap = async (sel) => {
	const { x, y } = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
};
/** The play button's name next to what its glyph shows. */
const button = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b.getAttribute('aria-label') + ' / ' + (b.querySelector('.play-glyph').classList.contains('is-playing') ? 'pause' : 'play') + ' glyph'; })()`);
const expectButton = async (name, sel, want) => { out.seen[name] = await button(sel); out.checks[name] = out.seen[name] === want; };
const unnamed = (root) => ev(`[...document.querySelectorAll(${JSON.stringify(`${root} button`)})].filter((b) => b.checkVisibility() && !b.closest('[aria-hidden=true]') && !b.getAttribute('aria-label') && !b.innerText.trim()).map((b) => b.className)`);

await judge(out, chrome, async () => {
	await start({ touch: true });
	await send('Fetch.disable');
	await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, JSON.stringify(v));` });
	await send('Page.navigate', { url: `${origin}/library?tab=liked` });
	await waitFor('the mini player', `!!document.querySelector('button.np-btn .play-glyph')`, 25_000);
	await sleep(1000);
	await expectButton('mini player, paused', 'button.np-btn', 'Play / play glyph');
	await tap('button.np-btn');
	await waitFor('the song to play', `!!document.querySelector('.nowbar .play-glyph.is-playing')`, 25_000);
	await expectButton('mini player, playing', 'button.np-btn', 'Pause / pause glyph');
	await shot('bar-playing');

	await tap('.np-open .np-title');
	await waitFor('Now Playing', `!!document.querySelector('.np button.play')`);
	await sleep(700);
	await expectButton('Now Playing, playing', '.np button.play', 'Pause / pause glyph');
	await shot('now-playing');
	await tap('.np button.play');
	await waitFor('the pause', `!document.querySelector('.np .play-glyph.is-playing')`, 5000);
	await expectButton('Now Playing, paused', '.np button.play', 'Play / play glyph');

	await ev(`document.querySelector('.np [data-tab=queue]').click()`);
	await waitFor('the Up Next rows', `document.querySelectorAll('.q-row').length >= 3`);
	await sleep(500);
	out.seen.queue = await ev(`[...document.querySelectorAll('.q-row')].slice(0, 3).map((r) => ({ title: r.querySelector('.r-title').textContent, current: r.getAttribute('aria-current'), marks: [...r.querySelectorAll('.rb')].map((m) => m.getAttribute('role') + ' ' + m.getAttribute('aria-label')) }))`);
	out.checks['Up Next: only the playing song is current'] = out.seen.queue.filter((r) => r.current).map((r) => r.title).join() === 'Hello';
	out.checks['Up Next: liked and file-missing marks are named images'] = out.seen.queue.find((r) => r.title === 'Clocks')?.marks.join() === 'img Liked,img File missing';
	out.seen.unnamed = await unnamed('.np');
	out.checks['Now Playing: every visible button has a name'] = out.seen.unnamed.length === 0;
	await shot('up-next');
});
