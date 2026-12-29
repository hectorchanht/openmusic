// The audio-resolving and byte-piping /api/* routes (coverage-261228): migu, kugou, fivesing and
// bilibili resolve a playable URL; bilibili, ccmixter and bandcamp stream the bytes. None was
// executed by any test, though each one is what turns a tapped song into sound.
//
// The stream routes fetch media server-side, so their host check is a security boundary: a
// drifted or poisoned upstream answer must never make this proxy fetch another host.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://openmusic.lol';
type Handler = (event: never) => Promise<Response>;
/** Vite cannot follow a two-segment variable import, so each route is spelled out. */
const MODULES: Record<string, () => Promise<{ GET: unknown }>> = {
	'migu/url': () => import('./migu/url/+server'),
	'kugou/url': () => import('./kugou/url/+server'),
	'fivesing/url': () => import('./fivesing/url/+server'),
	'bilibili/resolve': () => import('./bilibili/resolve/+server'),
	'bilibili/stream': () => import('./bilibili/stream/+server'),
	'ccmixter/stream': () => import('./ccmixter/stream/+server'),
	'bandcamp/stream': () => import('./bandcamp/stream/+server')
};
type Call = { url: string; init: RequestInit };

let calls: Call[];
/** Answer upstream calls by URL; anything unmatched is a network error. */
function upstream(answer: (url: string, nth: number) => Response | undefined) {
	const seen = new Map<string, number>();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = String(input);
			calls.push({ url, init });
			const nth = seen.get(url) ?? 0;
			seen.set(url, nth + 1);
			const res = answer(url, nth);
			if (!res) throw new TypeError(`unexpected upstream ${url}`);
			return res;
		})
	);
}

// The routes memoize per isolate, so every call gets a freshly loaded module unless told otherwise.
async function get(route: string, query: string, opts: { range?: string; sameIsolate?: boolean } = {}) {
	if (!opts.sameIsolate) vi.resetModules();
	const { GET } = await MODULES[route]();
	const url = new URL(`${ORIGIN}/api/${route}?${query}`);
	const headers: Record<string, string> = { origin: ORIGIN };
	if (opts.range) headers.range = opts.range;
	return (GET as Handler)({ url, request: new Request(url, { headers }), platform: { env: {} } } as never);
}
const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);

beforeEach(() => {
	calls = [];
	// No Cache API here: these cases are about the upstream chain.
	vi.stubGlobal('caches', undefined);
	// Retry back-off without the wait. AbortSignal.timeout does not use setTimeout.
	vi.stubGlobal('setTimeout', (fn: () => void) => (queueMicrotask(fn), 0));
});
afterEach(() => vi.unstubAllGlobals());

describe('migu/url — three-leg chain', () => {
	const Q = 'contentId=600000000001&copyrightId=60000001';
	const V21 = '/v2.1/content/listen-url';
	const PC = '/strategy/pc/listen/v1.0';
	const LEGACY = '/v1.0/content/listen-url.do';
	const blocked = () => Response.json({ code: '000000', data: { url: 'https://x/no.mp3', cannotCode: '440001' } });

	it('stops at the first leg that answers', async () => {
		upstream((u) => (u.includes(V21) ? Response.json({ code: '000000', data: { url: 'https://m/1.mp3' } }) : undefined));
		expect(await (await get('migu/url', `${Q}&tone=hq`)).json()).toEqual({ url: 'https://m/1.mp3', tone: 'HQ' });
		expect(calls).toHaveLength(1);
		expect(header(calls[0], 'channel')).toBe('0146832');
	});

	it.each([
		['HQ', 'https://m/MP3_320_16_Stero/a.mp3', 'HQ'],
		['SQ', 'https://m/MP3_128_16_Stero/a.mp3', 'PQ']
	])('region-blocked leg 1 → leg 2; asked %s, reports the tone really delivered', async (tone, url, delivered) => {
		upstream((u) => {
			if (u.includes(V21)) return blocked();
			if (u.includes(PC)) return Response.json({ code: '000000', data: { url: 'https://m/MP3_128_16_Stero/a.mp3' } });
		});
		expect(await (await get('migu/url', `${Q}&tone=${tone}`)).json()).toEqual({ url, tone: delivered });
	});

	it('leg 3 captures the redirect without following it, even after the other legs throw', async () => {
		upstream((u) =>
			u.includes(LEGACY) ? new Response(null, { status: 302, headers: { location: 'https://freetyst/a.mp3' } }) : undefined
		);
		expect(await (await get('migu/url', Q)).json()).toEqual({ url: 'https://freetyst/a.mp3', tone: 'PQ' });
		expect(calls.at(-1)!.init.redirect).toBe('manual');
	});

	it('every leg refusing is { url: null }, so the player falls back to another source', async () => {
		upstream((u) => (u.includes(LEGACY) ? Response.json({ code: '299996' }) : blocked()));
		const res = await get('migu/url', Q);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ url: null });
	});
});

describe('kugou/url — getSongInfo, then the tracker ladder', () => {
	const HASH = 'A'.repeat(32);
	const LOW = 'b'.repeat(32);
	const HIGH = 'C'.repeat(32);
	const goods = () =>
		Response.json({
			data: [{ relate_goods: [
				{ hash: LOW, info: { bitrate: 128 } },
				{ hash: 'not-a-hash', info: { bitrate: 999 } },
				{ hash: HIGH, info: { bitrate: 320 } }
			] }]
		});

	it('leg 1: accepts a url list and sizes the cover', async () => {
		upstream(() => Response.json({ url: ['', 'https://k/a.mp3'], backup_url: {}, album_img: 'https://i/{size}/a.jpg' }));
		expect(await (await get('kugou/url', `hash=${HASH}`)).json()).toMatchObject({
			url: 'https://k/a.mp3',
			backupUrl: null,
			cover: 'https://i/240/a.jpg'
		});
		expect(calls).toHaveLength(1);
	});

	it('rate-limited leg 1 → tracker, best bitrate first, signed with the lower-case hash', async () => {
		upstream((u) => {
			if (u.includes('getSongInfo')) return Response.json({ errcode: 1002, url: 'https://k/ignored.mp3' });
			if (u.includes('get_res_privilege')) return goods();
			return Response.json({ errcode: 0, url: 'https://k/320.mp3' });
		});
		expect(await (await get('kugou/url', `hash=${HASH}`)).json()).toMatchObject({ url: 'https://k/320.mp3' });
		const q = new URL(calls.at(-1)!.url).searchParams;
		const h = HIGH.toLowerCase();
		expect(q.get('hash')).toBe(h);
		expect(q.get('key')).toBe(createHash('md5').update(`${h}kgcloudv2`).digest('hex'));
	});

	it('one refusing quality falls to the next one down', async () => {
		upstream((u) => {
			if (u.includes('getSongInfo')) return Response.json({});
			if (u.includes('get_res_privilege')) return goods();
			return u.includes(LOW) ? Response.json({ url: 'https://k/128.mp3' }) : Response.json({ errcode: 1001 });
		});
		expect(await (await get('kugou/url', `hash=${HASH}`)).json()).toMatchObject({ url: 'https://k/128.mp3' });
	});

	it('both legs down is { url: null }', async () => {
		upstream(() => undefined);
		expect(await (await get('kugou/url', `hash=${HASH}`)).json()).toEqual({ url: null });
	});
});

describe('fivesing/url', () => {
	it('passes the tiers through, and degrades to an empty answer when upstream is down', async () => {
		const body = { code: 0, data: { squrl: 'http://5/a.mp3' } };
		upstream(() => Response.json(body));
		expect(await (await get('fivesing/url', 'songid=9&songtype=yc')).json()).toEqual(body);
		upstream(() => undefined);
		expect(await (await get('fivesing/url', 'songid=9&songtype=yc')).json()).toEqual({ code: 0, data: {} });
	});
});

describe('bilibili/resolve', () => {
	it('picks the best audio stream; a video that is gone is { url: null }', async () => {
		upstream((u) =>
			u.includes('pagelist')
				? Response.json({ code: 0, data: [{ cid: 7 }] })
				: Response.json({ code: 0, data: { dash: { audio: [
						{ baseUrl: 'https://a.bilivideo.com/lo', bandwidth: 64 },
						{ base_url: 'https://a.bilivideo.com/hi', bandwidth: 192 }
					] } } })
		);
		expect(await (await get('bilibili/resolve', 'bvid=BV1xx411c7mD')).json()).toEqual({
			cid: 7,
			url: 'https://a.bilivideo.com/hi',
			bandwidth: 192
		});
		upstream(() => Response.json({ code: -404 }));
		expect(await (await get('bilibili/resolve', 'bvid=BV1xx411c7mD')).json()).toEqual({ url: null });
	});
});

describe('malformed input never reaches an upstream', () => {
	it.each([
		['migu/url', 'contentId=1;x&copyrightId=60000001'],
		['migu/url', 'contentId=600000000001&copyrightId=60000001&tone=LOUD'],
		['kugou/url', 'hash=xyz'],
		['kugou/url', `hash=${'a'.repeat(32)}&album_id=1%26x`],
		['fivesing/url', 'songid=9&songtype=zz'],
		['fivesing/url', 'songtype=yc'],
		['bilibili/resolve', 'bvid=https://evil.test'],
		['bilibili/stream', 'bvid=https://evil.test'],
		['ccmixter/stream', 'id=1/../2'],
		['bandcamp/stream', 'id=12']
	])('%s ?%s', async (route, query) => {
		upstream(() => undefined);
		const res = await get(route, query);
		expect(calls).toEqual([]);
		expect(res.status).toBe(route.endsWith('/stream') ? 400 : 200);
	});
});

// ---- byte pipes -----------------------------------------------------------------------------
interface Pipe {
	route: string;
	query: string;
	media: string;
	/** Upstream answers for the resolve hops, pointing playback at `media`. */
	resolve: (url: string, media: string) => Response | undefined;
	/** Failure status: ccmixter and bandcamp use 503 because Cloudflare replaces 502 bodies. */
	failure: number;
	referer: string | null;
}
const PIPES: Pipe[] = [
	{
		route: 'bilibili/stream',
		query: 'bvid=BV1xx411c7mD',
		media: 'https://cn.bilivideo.com/a.m4s',
		resolve: (u, media) => {
			if (u.includes('pagelist')) return Response.json({ code: 0, data: [{ cid: 7 }] });
			if (u.includes('playurl'))
				return Response.json({ code: 0, data: { dash: { audio: [{ baseUrl: media, bandwidth: 1 }] } } });
		},
		failure: 502,
		referer: 'https://www.bilibili.com/'
	},
	{
		route: 'ccmixter/stream',
		query: 'id=42',
		media: 'https://ccmixter.org/content/u/a.mp3',
		resolve: (u, media) =>
			u.includes('/api/query') ? new Response(`<track><location>${media}</location></track>`) : undefined,
		failure: 503,
		referer: 'https://ccmixter.org/'
	},
	{
		route: 'bandcamp/stream',
		query: 'id=12-34',
		media: 'https://t4.bcbits.com/stream/a',
		resolve: (u, media) => {
			if (u.includes('tralbum_details'))
				return Response.json({ tracks: [{ streaming_url: { 'mp3-128': 'https://bandcamp.com/redirect' } }] });
			if (u === 'https://bandcamp.com/redirect') return new Response(null, { status: 302, headers: { location: media } });
		},
		failure: 503,
		referer: null
	}
];

describe.each(PIPES)('$route — byte pipe', (p) => {
	const mediaCalls = () => calls.filter((c) => c.url === p.media);
	const serve = (media: (nth: number) => Response) =>
		upstream((u, nth) => (u === p.media ? media(nth) : p.resolve(u, p.media)));
	const partial = () =>
		new Response('bytes', {
			status: 206,
			headers: {
				'content-type': 'audio/mp4',
				'content-range': 'bytes 5-9/10',
				'set-cookie': 'secret=1',
				'access-control-allow-origin': '*'
			}
		});

	it('forwards Range, and returns only media headers with our own CORS', async () => {
		serve(partial);
		const res = await get(p.route, p.query, { range: 'bytes=5-9' });
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('bytes');
		expect(res.headers.get('content-range')).toBe('bytes 5-9/10');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('set-cookie')).toBeNull();
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(header(mediaCalls()[0], 'range')).toBe('bytes=5-9');
		expect(header(mediaCalls()[0], 'referer')).toBe(p.referer);
	});

	it('a seek reuses the resolved URL instead of resolving again', async () => {
		serve(partial);
		await get(p.route, p.query);
		const n = calls.length;
		await get(p.route, p.query, { sameIsolate: true });
		expect(calls).toHaveLength(n + 1);
	});

	it('an expired URL (403) is resolved again once, then plays', async () => {
		serve((nth) => (nth === 0 ? new Response('gone', { status: 403 }) : partial()));
		expect((await get(p.route, p.query)).status).toBe(206);
		expect(mediaCalls()).toHaveLength(2);
	});

	it('a 403 that persists fails after that one retry', async () => {
		serve(() => new Response('no', { status: 403 }));
		expect((await get(p.route, p.query)).status).toBe(p.failure);
		expect(mediaCalls()).toHaveLength(2);
	});

	it('never fetches a host other than the expected CDN', async () => {
		const evil = 'https://169.254.169.254/content/a.mp3';
		upstream((u) => p.resolve(u, evil));
		expect((await get(p.route, p.query)).status).toBe(p.failure);
		expect(calls.map((c) => c.url)).not.toContain(evil);
	});

	it('an upstream HTML error page is never passed off as audio', async () => {
		serve(() => new Response('<html>', { status: 404 }));
		const res = await get(p.route, p.query);
		expect(res.status).toBe(p.failure);
		expect(await res.text()).not.toContain('<html>');
	});
});
