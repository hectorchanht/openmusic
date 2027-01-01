// Does a paid Netease song play past its 30 s preview in the real app?
// Netease hands out a 30 s clip for a paid song. The clip is valid audio, so only its length gives it away.
// Real liked songs go into a throwaway Chrome profile; each row is tapped, then the player jumps to 0:40.
// PASS = every song plays on from there, on Netease or on the source the app moved to.
// Usage: node scripts/netease-whole-song-live-check.mjs [origin=https://openmusic.lol]
// Needs Google Chrome (or CHROME=<path>). About a minute. Prints JSON; exit 0 = PASS, 1 = FAIL.
import { launchChrome, sleep } from './headless-chrome.mjs';

const origin = process.argv[2] ?? 'https://openmusic.lol';
// The last one carries no length, like a song saved from a list that reports none.
const SONGS = [
	['536622304', 'Lemon', '米津玄師', 256],
	['1409311773', '夜に駆ける', 'YOASOBI', 261],
	['3396263335', 'ロストライン', '茉ひる/Billy Choi', 198],
	['65766', '富士山下', '陈奕迅', undefined]
];
const liked = SONGS.map(([songid, title, artist, duration], i) => ({
	uid: `netease:${songid}`, source: 'netease', songid, title, artist, album: '', cover: null, lrc: null, duration,
	quality: null, qualityLabel: null, keyword: '', displayIndex: i + 1
}));
const seed = JSON.stringify({ liked, playlists: [], downloads: [] });

const { send, ev, connectFirstPage, finish } = launchChrome('netease-whole', {
	flags: ['--mute-audio', '--lang=en', '--autoplay-policy=no-user-gesture-required']
});
const audio = () => ev(`(() => { const a = [...document.querySelectorAll('audio')].find((x) => x.currentSrc && !x.paused); return a && { at: a.currentTime, length: a.duration, host: new URL(a.currentSrc, location.href).host }; })()`);

const out = { origin, at: new Date().toISOString(), songs: [] };
try {
	await connectFirstPage();
	await send('Page.enable');
	for (const s of liked) {
		const script = (await send('Page.addScriptToEvaluateOnNewDocument', {
			source: `if (location.origin === ${JSON.stringify(new URL(origin).origin)}) { localStorage.clear(); localStorage.setItem('openmusic:library:v1', ${JSON.stringify(seed)}); }`
		})).result.identifier;
		await send('Page.navigate', { url: `${origin}/library` });
		const row = `[...document.querySelectorAll('button.hit')].find((b) => (b.getAttribute('aria-label') ?? '').includes(${JSON.stringify(s.title)}))`;
		for (let i = 0; i < 60 && !(await ev(`!!${row}`).catch(() => false)); i++) await sleep(250);
		await sleep(700);
		await ev(`${row}.click()`);
		let a = null;
		for (let i = 0; i < 80 && !(a?.at > 0.3); i++) { await sleep(250); a = await audio(); }
		const r = { song: s.title, expected: s.duration ?? null, source: a?.host ?? null, length: a ? Math.round(a.length) : null, past30: false };
		if (a?.length > 45) {
			await ev(`[...document.querySelectorAll('audio')].find((x) => x.currentSrc && !x.paused).currentTime = 40`);
			for (let i = 0; i < 40 && !r.past30; i++) { await sleep(250); const n = await audio(); r.past30 = n?.at > 40.5; }
		}
		out.songs.push(r);
		await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script });
	}
	out.verdict = out.songs.every((r) => r.past30) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
}
await finish(out);
