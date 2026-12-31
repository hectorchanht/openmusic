// MEDIA-CARD-GATE (media-card-flagship, Hector 2026-11-20: openmusic.lol links showed no card, or a
// flaky one, in WhatsApp). A crawler fetches a link ONCE, so each case here is one cold fetch.
//
// The live failure (2026-12-31): BIGBANG/LOSER answered the branded card on 2 of 4 fetches. The QQ
// upstream had started to hang, every resolve waited for it, and one slow cover CDN then ended the
// request. Upstream latencies below are the measured ones, on a virtual clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { buildOg, ogImageMeta, ogImageUrl } from '$lib/services/share';
import { FALLBACK_START, rewriteSiteFallback } from '$lib/proxy/head-fallback';
import { cardSizeUrl } from '$lib/proxy/og-cover';
import { ensureFoldReady } from '$lib/services/zh-convert';
import viteConfig from '../../../../vite.config';
import PageOg from '$lib/components/PageOg.svelte';
import { GET } from './[type]/[artist]/[[title]]/+server';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://openmusic.lol/song/BIGBANG/LOSER') }
}));

type Reply = { ms: number; json?: unknown; image?: string; type?: string; status?: number } | 'HANG';
const DZ = 'https://cdn-images.dzcdn.net/images/cover/73f9614becfcecc25782335cacc49cd2/500x500-000000-80-0-0.jpg';
const NE_PIC = 'http://p2.music.126.net/x1y2==/109951167700548966.jpg';
/** A music.163.com cloudsearch body with one song. */
const netease = (artist: string, name: string) => ({
	code: 200,
	result: { songs: [{ id: 1, name, dt: 219000, ar: [{ name: artist }], al: { name: 'MADE', picUrl: NE_PIC } }] }
});
const NE = netease('BIGBANG', 'LOSER');
const DEEZER_HIT = {
	data: [{ id: 1, title: 'LOSER', artist: { name: 'BIGBANG' }, album: { title: 'MADE', cover_big: DZ } }]
};

/** The first matching needle answers after its latency; 'HANG' answers only to an abort. */
function upstreams(table: [needle: string, reply: Reply][]) {
	const calls: string[] = [];
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push(url);
		const reply = table.find(([needle]) => url.includes(needle))?.[1] ?? 'HANG';
		return new Promise<Response>((resolve, reject) => {
			const abort = () => reject(new DOMException('aborted', 'AbortError'));
			if (init?.signal?.aborted) return abort();
			init?.signal?.addEventListener('abort', abort);
			if (reply === 'HANG') return;
			setTimeout(() => {
				resolve(
					reply.image
						? new Response(reply.image, { headers: { 'content-type': reply.type ?? 'image/jpeg' } })
						: new Response(JSON.stringify(reply.json ?? null), { status: reply.status ?? 200 })
				);
			}, reply.ms);
		});
	});
	return calls;
}

/** One cold fetch: what came back, and how long the crawler waited. */
async function crawl(params: { type: string; artist: string; title?: string }, env?: object) {
	const url = new URL(ogImageUrl('https://openmusic.lol', params.type as 'song', params.artist, params.title));
	const started = Date.now();
	let ms = -1;
	const pending = Promise.resolve(
		GET({ params, url, request: new Request(url), platform: env ? { env } : undefined } as unknown as Parameters<typeof GET>[0])
	).then((r) => {
		ms = Date.now() - started;
		return r;
	});
	await vi.advanceTimersByTimeAsync(20_000);
	const res = await pending;
	return { ms, fallback: res.headers.get('x-og-fallback') === '1', body: await res.text() };
}

const SONG = { type: 'song', artist: 'BIGBANG', title: 'LOSER' };

beforeEach(async () => {
	await ensureFoldReady(); // real I/O, so before the clock is virtual
	vi.useFakeTimers();
	// AbortSignal.timeout is not on the virtual clock by itself.
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		const ac = new AbortController();
		setTimeout(() => ac.abort(new DOMException('timeout', 'TimeoutError')), ms);
		return ac.signal;
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('MEDIA-CARD-GATE: one cold crawler fetch gets the real cover', () => {
	it('QQ and kuwo hang: the netease cover is served without waiting for them', async () => {
		upstreams([
			['cloudsearch', { ms: 1300, json: NE }],
			['music.126.net', { ms: 700, image: 'NETEASE' }]
		]);
		const card = await crawl(SONG);
		expect(card).toMatchObject({ fallback: false, body: 'NETEASE' });
		expect(card.ms).toBeLessThan(3000);
	});

	it('the resolved cover’s CDN hangs: another source’s cover is served, not the branded card', async () => {
		upstreams([
			['cloudsearch', { ms: 1300, json: NE }],
			['api.deezer.com', { ms: 450, json: DEEZER_HIT }],
			['dzcdn.net', { ms: 350, image: 'DEEZER' }]
		]);
		const card = await crawl(SONG);
		expect(card).toMatchObject({ fallback: false, body: 'DEEZER' });
		expect(card.ms).toBeLessThan(6000);
	});

	it('the seam’s cover beats a faster text-search cover', async () => {
		upstreams([
			['cloudsearch', { ms: 1900, json: NE }],
			['music.126.net', { ms: 900, image: 'NETEASE' }],
			['api.deezer.com', { ms: 100, json: DEEZER_HIT }],
			['dzcdn.net', { ms: 100, image: 'DEEZER' }]
		]);
		expect(await crawl(SONG)).toMatchObject({ body: 'NETEASE' });
	});

	it('a cover past 300 KB, or not a JPEG, loses to a clean one but beats the branded card', async () => {
		const heavy = 'x'.repeat(333_053);
		const seam: [string, Reply][] = [
			['cloudsearch', { ms: 1300, json: NE }],
			['music.126.net', { ms: 100, image: heavy, type: 'image/png' }]
		];
		upstreams(seam);
		expect(await crawl(SONG)).toMatchObject({ fallback: false, body: heavy });
		upstreams([...seam, ['api.deezer.com', { ms: 900, json: DEEZER_HIT }], ['dzcdn.net', { ms: 300, image: 'DEEZER' }]]);
		expect(await crawl(SONG)).toMatchObject({ body: 'DEEZER' });
	});

	it('a song resolved once survives every search upstream hanging (the global memo)', async () => {
		const store = new Map<string, string>();
		const env = {
			TRANSLATE_CACHE: {
				get: async (k: string) => store.get(k) ?? null,
				put: async (k: string, v: string) => void store.set(k, v)
			}
		};
		upstreams([
			['cloudsearch', { ms: 1300, json: NE }],
			['music.126.net', { ms: 700, image: 'NETEASE' }]
		]);
		await crawl(SONG, env);
		expect(store.size).toBe(1);
		upstreams([['music.126.net', { ms: 700, image: 'NETEASE' }]]);
		const card = await crawl(SONG, env);
		expect(card).toMatchObject({ fallback: false, body: 'NETEASE' });
		expect(card.ms).toBeLessThan(1000);
	});

	it('everything hangs: the branded card still comes, inside the cap, and is never memoised', async () => {
		const put = vi.fn();
		upstreams([]);
		const card = await crawl(SONG, { TRANSLATE_CACHE: { get: async () => null, put } });
		expect(card.fallback).toBe(true);
		expect(card.ms).toBeLessThanOrEqual(9000);
		expect(put).not.toHaveBeenCalled();
	});

	it('an album card searches ALBUMS', async () => {
		const calls = upstreams([
			['api.deezer.com/search/album', { ms: 400, json: { data: [{ id: 2, title: 'MADE', cover_big: DZ, artist: { name: 'BIGBANG' } }] } }],
			['dzcdn.net', { ms: 300, image: 'DEEZER' }]
		]);
		expect(await crawl({ type: 'album', artist: 'BIGBANG', title: 'MADE' })).toMatchObject({ fallback: false, body: 'DEEZER' });
		expect(calls.some((c) => c.includes('api.deezer.com/search?'))).toBe(false);
	});
});

/** Every property a card needs, each exactly once. */
const REQUIRED = [
	'og:type', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:type', 'og:image:width',
	'og:image:height', 'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'
];
const count = (html: string, key: string) =>
	html.match(new RegExp(`<meta\\s+(?:property|name)="${key}"\\s`, 'g'))?.length ?? 0;
const appHtml = readFileSync('src/app.html', 'utf8');

describe('MEDIA-CARD-GATE: every page carries exactly one complete tag set', () => {
	it.each(REQUIRED)('homepage shell: one %s', (key) => {
		expect(count(rewriteSiteFallback(appHtml, 'https://openmusic.lol'), key)).toBe(1);
	});

	it('homepage shell: the tags come before the CSS SvelteKit inlines', () => {
		const html = appHtml.replace('%sveltekit.head%', `<style>${'x'.repeat(200_000)}</style>`);
		expect(html.lastIndexOf('property="og:')).toBeGreaterThan(0);
		expect(html.lastIndexOf('property="og:')).toBeLessThan(10_000);
	});

	it('song page: one of each, and the shell’s set is dropped', () => {
		const image = ogImageUrl('https://openmusic.lol', 'song', 'BIGBANG', 'LOSER');
		const og = { ...buildOg({ title: 'LOSER', artist: 'BIGBANG' }), image };
		const { head } = render(PageOg, { props: { og } });
		const html = rewriteSiteFallback(appHtml.replace('%sveltekit.head%', head), 'https://openmusic.lol');
		expect(html).not.toContain(FALLBACK_START);
		for (const key of [...REQUIRED, 'description']) expect(count(html, key), key).toBe(1);
		expect(html).toContain('<meta property="og:image:width" content="500"');
		expect(html).toContain(`<meta property="og:image" content="${image}"`);
	});

	it('a size is declared only when it is known', () => {
		expect(ogImageMeta('https://openmusic.lol/og.jpg')).toMatchObject({ width: 1200, height: 630 });
		expect(ogImageMeta('https://y.gtimg.cn/x.jpg')).toBeNull();
		expect(ogImageMeta('')).toBeNull();
	});

	it('every provider’s cover is fetched at the declared size', () => {
		const hash = '95f31bcdc1e942d3c24daa08dbf0e654';
		for (const [from, to] of [
			['https://cdn-images.dzcdn.net/images/cover/ab/1000x1000-000000-80-0-0.jpg', 'https://cdn-images.dzcdn.net/images/cover/ab/500x500-000000-80-0-0.jpg'],
			['https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/600x600bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/500x500bb.jpg'],
			['https://p2.music.126.net/a==/1.jpg?param=300y300', 'https://p2.music.126.net/a==/1.jpg?param=500y500'],
			['https://y.gtimg.cn/music/photo_new/T002R800x800M000x.jpg', 'https://y.gtimg.cn/music/photo_new/T002R500x500M000x.jpg'],
			['https://img2.kuwo.cn/star/albumcover/120/s4s0/9/1.jpg', 'https://img2.kuwo.cn/star/albumcover/500/s4s0/9/1.jpg'],
			[`https://lastfm.freetls.fastly.net/i/u/300x300/${hash}.png`, `https://lastfm.freetls.fastly.net/i/u/500x500/${hash}.jpg`]
		]) expect(cardSizeUrl(from)).toBe(to);
	});
});

describe('MEDIA-CARD-GATE: Traditional Chinese names', () => {
	it('a Traditional request finds a Simplified catalog row', async () => {
		upstreams([
			['cloudsearch', { ms: 1300, json: netease('陈奕迅', '富士山下') }],
			['music.126.net', { ms: 300, image: 'NETEASE' }]
		]);
		expect(await crawl({ type: 'song', artist: '陳奕迅', title: '富士山下' })).toMatchObject({ body: 'NETEASE' });
	});

	it('the converter and its dictionaries are bundled by Vite, not left to the Pages build', () => {
		// Left external, it works here and in local workerd, and silently does nothing on the edge.
		expect(viteConfig).toMatchObject({
			ssr: { noExternal: expect.arrayContaining(['@dawn-studio/zh-convert', 'tongwen-dict', 'opencc-js']) }
		});
	});
});
