// Popup position live check (canon conv-696, design-lint T42) on a deployed origin, 320x640: opens each popup
// that hangs on a trigger and asks whether it sits next to that trigger and can be seen whole (an
// IntersectionObserver ratio of 1: inside the view, and not cut off by a box around it).
//   tips    the key-tip bubbles of the mini player and of Now Playing, by mouse hover
//   menu    the video quality menu
//   hints   every settings hint on the pages below that is not inside a closed section
// Every /api/* call is failed locally, so the probe never reaches the server.
// Usage: node scripts/floating-ui-live-check.mjs <origin> [screenshot folder]
// Needs local Google Chrome. Exit 0 = PASS, 1 = FAIL.
import { launchOfflinePlayer, sleep } from './headless-chrome.mjs';

const [origin, shots] = process.argv.slice(2);
const { send, ev, waitFor, shot, start, openNowPlaying, openVideo, finish } = launchOfflinePlayer('floating-ui', origin, shots);
const move = (p) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
const centre = (js) => ev(`(() => { const r = (${js}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

const out = { origin, at: new Date().toISOString(), viewport: '320x640', checks: {} };
/** `popup` and `trigger` are page expressions. Next to = the nearest edges are 1 to 14 px apart. */
const judge = async (name, popup, trigger) => {
	const r = await ev(`(async () => { const p = ${popup}, t = ${trigger}; if (!p) return null;
		const ratio = await new Promise((ok) => { const io = new IntersectionObserver(([e]) => { io.disconnect(); ok(e.intersectionRatio); }); io.observe(p); });
		const a = p.getBoundingClientRect(), b = t.getBoundingClientRect(), s = getComputedStyle(p);
		const gap = Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
		return { seen: Math.round(ratio * 100) / 100, gap: Math.round(gap), shown: s.visibility === 'visible' && +s.opacity > 0.9, box: [a.left, a.right, a.top, a.bottom].map(Math.round), text: p.textContent.trim().replace(/\\s+/g, ' ').slice(0, 50) }; })()`);
	out.checks[name] = { ok: !!r && r.shown && r.seen > 0.98 && r.gap >= 1 && r.gap <= 14, ...r };
};
const tips = async (where) => {
	const hosts = `[...document.querySelectorAll('${where} .tip-host')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight; })`;
	const n = await ev(`${hosts}.length`);
	if (!n) throw new Error(`no key tip in ${where}`);
	for (let i = 0; i < n; i++) {
		const host = `${hosts}[${i}]`;
		await move(await centre(host));
		await sleep(400);
		await judge(`tip ${where} ${i + 1}`, `${host}.querySelector('.ktip')`, host);
		await shot(`tip${where.replace(/\W/g, '-')}-${i + 1}`);
	}
	await move({ x: 1, y: 1 });
};

try {
	await start({ touch: false });
	await openNowPlaying(() => tips('.nowbar'));
	await tips('.np');
	await openVideo();
	await ev(`document.querySelector('.v-qbtn').click()`);
	await sleep(300);
	await judge('menu', `document.querySelector('.v-menu')`, `document.querySelector('.v-qbtn')`);
	await shot('menu');

	for (const page of ['/settings', '/settings/playback', '/settings/home', '/settings/appearance', '/settings/translation']) {
		await send('Page.navigate', { url: origin + page });
		await waitFor(`a hint on ${page}`, `location.pathname === '${page}' && !!document.querySelector('.hint .info')`, 25_000);
		await sleep(700);
		const all = `[...document.querySelectorAll('.hint .info')].filter((e) => e.checkVisibility())`;
		const n = await ev(`${all}.length`);
		for (let i = 0; i < n; i++) {
			const b = `${all}[${i}]`;
			await ev(`${b}.scrollIntoView({ block: 'center' }); ${b}.click()`);
			await sleep(200);
			await judge(`hint ${page} ${i + 1}`, `${b}.nextElementSibling`, b);
			if (i === 0) await shot(`hint${page.replace(/\W/g, '-')}`);
			await ev(`${b}.click()`);
		}
	}
	out.failed = Object.keys(out.checks).filter((k) => !out.checks[k].ok);
	out.verdict = out.failed.length ? 'FAIL' : 'PASS';
} catch (e) {
	out.error = String(e);
	out.verdict = 'FAIL';
} finally {
	await finish(out);
}
