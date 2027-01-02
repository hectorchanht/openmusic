// Live check of the resolver rules (RESOLVER-RULES-GATE) on a deployed origin, with the REAL sources.
// Opens a bilingual song page in headless Chrome and reads what the shipped app does:
//   conv-756  no CN source is searched with the Latin half of the title
//   conv-755  audio loads, and the page names the original singer
//   conv-753  real calls leave measured speeds in openmusic:source-rank:v1
// Usage: node scripts/resolver-rules-live-check.mjs <origin>   Prints JSON; exit 0 = PASS, 1 = FAIL.
// Needs Google Chrome (or CHROME=<path>).
import { launchChrome, sleep } from './headless-chrome.mjs';

const origin = process.argv[2];
const ARTIST = '陳柏宇';
const TITLE = '車匙 - Car-Key';
const CN = /^\/api\/(joox|kuwo|kugou|qq|netease|gdnetease|migu)\//;
const asked = [];
const { send, ev, connectFirstPage, finish } = launchChrome('resolver-rules', {
	flags: ['--lang=en', '--autoplay-policy=no-user-gesture-required'],
	onEvent: (msg) => {
		if (msg.method !== 'Network.requestWillBeSent') return;
		const u = new URL(msg.params.request.url);
		if (!/search/.test(u.pathname)) return;
		const q = [...u.searchParams.values()].find((v) => /[车車匙]|car/i.test(v));
		if (q) asked.push({ path: u.pathname, q });
	}
});

const out = { origin, at: new Date().toISOString() };
try {
	await connectFirstPage();
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Network.enable');
	await send('Network.setBypassServiceWorker', { bypass: true });
	await send('Page.navigate', { url: `${origin}/song/${encodeURIComponent(ARTIST)}/${encodeURIComponent(TITLE)}` });
	for (let i = 0; i < 80; i++) {
		await sleep(500);
		out.audio = await ev(`document.querySelector('audio')?.currentSrc || ''`);
		if (out.audio && i > 10) break;
	}
	out.version = await ev(`fetch('/_app/version.json').then((r) => r.json()).then((v) => v.version)`);
	out.title = await ev('document.title');
	out.text = await ev(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300)`);
	out.rank = JSON.parse((await ev(`localStorage.getItem('openmusic:source-rank:v1')`)) || 'null');
	const cn = asked.filter((a) => CN.test(a.path));
	out.cn = [...new Set(cn.map((a) => `${a.path} ${a.q}`))];
	out.ytmusic = [...new Set(asked.filter((a) => /ytmusic/.test(a.path)).map((a) => a.q))];
	out.checks = {
		cnAskedCjkOnly: cn.length > 0 && cn.every((a) => !/car/i.test(a.q)),
		audioLoaded: Boolean(out.audio) && out.title.includes(ARTIST),
		measured: Object.keys(out.rank ?? {}).length > 0
	};
	out.verdict = Object.values(out.checks).every(Boolean) ? 'PASS' : 'FAIL';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
}
await finish(out);
