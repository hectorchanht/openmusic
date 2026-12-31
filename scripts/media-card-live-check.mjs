// Live check of the share cards: what WhatsApp's crawler gets from the deployed site.
//
// WHY: the card broke twice without anybody noticing until a link was already in a chat (Hector,
// 2026-11-20). The resolver rides third-party music hosts that die on their own schedule, so a
// passing unit suite says nothing about today. .github/workflows/media-card.yml runs this daily.
//
// It checks each page for exactly one complete tag set, then fetches the og:image --repeat times
// and requires a real cover each time: a JPEG of the declared size, ≤ 300 KB, never the branded
// fallback. `?probe=` on every other fetch skips the cached image, so the resolver itself is asked.
//
// Run: node scripts/media-card-live-check.mjs [--origin https://openmusic.lol] [--repeat 10]
// Exit: 0 every card is right · 1 a card is wrong.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const UA = 'WhatsApp/2.23.20.0';
const MAX_BYTES = 300_000;
/** A crawler reads the head, not the page. */
const HEAD_BYTES = 64_000;

const TAGS = [
	'og:type', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:type', 'og:image:width',
	'og:image:height', 'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'
];

const PAGES = [
	{ path: '/', branded: true },
	{ path: '/song/BIGBANG/LOSER' },
	{ path: `/song/${encodeURIComponent('茉ひる/Billy-Choi')}/${encodeURIComponent('ロストライン')}` },
	{ path: `/song/${encodeURIComponent('周杰倫')}/${encodeURIComponent('稻香')}` },
	{ path: '/artist/BIGBANG' },
	{ path: '/album/BIGBANG/MADE' }
];

/** Every value of one meta property, in document order. */
export function metaValues(html, key) {
	return [...html.matchAll(new RegExp(`<meta\\s+(?:property|name)="${key}"\\s+content="([^"]*)"`, 'g'))].map((m) => m[1]);
}

/** Problems with a page's tags (empty = right). */
export function tagProblems(html, url) {
	const out = [];
	for (const key of TAGS) {
		const n = metaValues(html, key).length;
		if (n !== 1) out.push(`${key} appears ${n} times`);
	}
	if (!metaValues(html, 'og:image')[0]?.startsWith('https://')) out.push('og:image is not absolute https');
	if (metaValues(html, 'og:url')[0] !== url) out.push(`og:url is ${metaValues(html, 'og:url')[0]}`);
	return out;
}

/** Width and height from a JPEG's frame header, or null. */
export function jpegSize(b) {
	if (b[0] !== 0xff || b[1] !== 0xd8) return null;
	for (let i = 2; i + 9 < b.length && b[i] === 0xff; ) {
		const m = b[i + 1];
		if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m))
			return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
		i += 2 + b.readUInt16BE(i + 2);
	}
	return null;
}

const get = (url) => fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });

async function checkPage(origin, page, repeat) {
	const url = origin + page.path;
	const html = (await (await get(url)).text()).slice(0, HEAD_BYTES);
	const problems = tagProblems(html, url);
	const image = metaValues(html, 'og:image')[0];
	const want = `${metaValues(html, 'og:image:width')[0]}x${metaValues(html, 'og:image:height')[0]}`;
	const shots = [];
	for (let i = 0; image && i < (page.branded ? 1 : repeat); i++) {
		const started = Date.now();
		const res = await get(i % 2 ? `${image}?probe=${started}` : image);
		const bytes = Buffer.from(await res.arrayBuffer());
		const size = jpegSize(bytes);
		const got = size ? `${size.width}x${size.height}` : 'not a JPEG';
		const bad = [
			!res.ok && `HTTP ${res.status}`,
			res.headers.has('x-og-fallback') && 'branded fallback',
			got !== want && `${got}, declared ${want}`,
			bytes.length > MAX_BYTES && `${bytes.length} bytes`
		].filter(Boolean);
		if (bad.length) problems.push(`image fetch ${i + 1}: ${bad.join(', ')}`);
		shots.push(`${bytes.length}B ${Date.now() - started}ms ${createHash('md5').update(bytes).digest('hex').slice(0, 8)}`);
	}
	return { path: decodeURI(page.path), title: metaValues(html, 'og:title')[0], problems, shots };
}

async function main() {
	const arg = (name, fallback) => {
		const i = process.argv.indexOf(name);
		return i < 0 ? fallback : process.argv[i + 1];
	};
	const origin = arg('--origin', 'https://openmusic.lol');
	const repeat = Number(arg('--repeat', '10'));
	const results = await Promise.all(
		PAGES.map((p) =>
			checkPage(origin, p, repeat).catch((e) => ({ path: p.path, problems: [String(e)], shots: [] }))
		)
	);
	for (const r of results) {
		console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${r.path} "${r.title}"`);
		for (const s of r.shots) console.log(`       ${s}`);
		for (const p of r.problems) console.log(`     ! ${p}`);
	}
	process.exitCode = results.some((r) => r.problems.length) ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
