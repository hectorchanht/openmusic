// Audio byte relays: /api/{bilibili,ccmixter,bandcamp}/stream and /api/audius/stream/[id].
// A break here is silent playback failure for the whole source, or an open proxy. Pinned: input
// screening, the host allow-list, the required upstream headers, Range pass-through (seeking),
// the single re-resolve on a stale URL, and own-origin CORS. Only `fetch` is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as audiusGET } from './audius/stream/[id]/+server';

const ORIGIN = 'https://openmusic.lol';
type Handler = (event: never) => Response | Promise<Response>;
interface Call {
	url: string;
	headers: Headers;
}

let calls: Call[];
let upstream: (url: string) => Response | Promise<Response>;

const call = (GET: unknown, path: string, headers: Record<string, string> = {}, params = {}) => {
	const url = new URL(path, ORIGIN);
	return (GET as Handler)({
		url,
		params,
		request: new Request(url, { headers: { origin: ORIGIN, ...headers } })
	} as never);
};

const audio = (status = 206) =>
	new Response(status === 206 || status === 200 ? 'BYTES' : 'no', {
		status,
		headers: {
			'content-type': 'audio/mp4',
			'content-length': '5',
			'content-range': 'bytes 0-4/100',
			'set-cookie': 'upstream=1',
			'access-control-allow-origin': '*'
		}
	});

beforeEach(() => {
	calls = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: unknown, init: RequestInit = {}) => {
			calls.push({ url: String(url), headers: new Headers(init.headers) });
			return upstream(String(url));
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

interface Source {
	name: string;
	load: () => Promise<{ GET: unknown }>;
	good: string;
	bad: string[];
	/** Answers the resolve hops so they yield `media`; null when `url` is not a resolve hop. */
	resolve: (url: string, media: string) => Response | null;
	media: string;
	offHost: string;
	referer: string | null;
	failStatus: number;
}

const SOURCES: Source[] = [
	{
		name: 'bilibili',
		load: () => import('./bilibili/stream/+server'),
		good: '/api/bilibili/stream?bvid=BV1xx411c7mD',
		bad: ['', '?bvid=BV1', '?bvid=https://evil.test/a', '?bvid=BV1xx411c7mD0'],
		resolve: (url, media) =>
			url.includes('/x/player/pagelist')
				? Response.json({ code: 0, data: [{ cid: 7 }] })
				: url.includes('/x/player/playurl')
					? Response.json({
							code: 0,
							data: {
								dash: {
									audio: [
										{ id: 1, baseUrl: 'https://low.bilivideo.com/low.m4s', bandwidth: 64 },
										{ id: 2, base_url: media, bandwidth: 192 }
									]
								}
							}
						})
					: null,
		media: 'https://cdn.bilivideo.com/best.m4s',
		offHost: 'https://bilivideo.com.evil.test/best.m4s',
		referer: 'https://www.bilibili.com/',
		failStatus: 502
	},
	{
		name: 'ccmixter',
		load: () => import('./ccmixter/stream/+server'),
		good: '/api/ccmixter/stream?id=123',
		bad: ['', '?id=abc', '?id=12345678901', '?id=../1'],
		resolve: (url, media) =>
			url.startsWith('https://ccmixter.org/api/query')
				? new Response(
						`<playlist><trackList><track><title>t</title><location>${media}</location></track></trackList></playlist>`
					)
				: null,
		media: 'https://ccmixter.org/content/a/b.mp3',
		offHost: 'https://evil.test/content/a/b.mp3',
		referer: 'https://ccmixter.org/',
		failStatus: 503
	},
	{
		name: 'bandcamp',
		load: () => import('./bandcamp/stream/+server'),
		good: '/api/bandcamp/stream?id=11-22',
		bad: ['', '?id=11', '?id=11-x', '?id=https://evil.test'],
		resolve: (url, media) =>
			url.includes('/tralbum_details')
				? Response.json({
						tracks: [{ duration: 9, streaming_url: { 'mp3-128': 'https://bandcamp.com/stream_redirect' } }]
					})
				: url.endsWith('/stream_redirect')
					? new Response(null, { status: 302, headers: { location: media } })
					: null,
		media: 'https://t4.bcbits.com/stream/x',
		offHost: 'https://evil.test/stream/x',
		referer: null,
		failStatus: 503
	}
];

describe.each(SOURCES)('/api/$name/stream', (s) => {
	let GET: unknown;
	const mediaCalls = () => calls.filter((c) => s.resolve(c.url, s.media) === null);
	const serve = (media: string, respond: () => Response) => {
		upstream = (url) => s.resolve(url, media) ?? respond();
	};

	beforeEach(async () => {
		vi.resetModules(); // each route memoizes resolves per isolate
		GET = (await s.load()).GET;
	});

	it('refuses malformed input with 400 before any upstream request', async () => {
		serve(s.media, audio);
		for (const q of s.bad) {
			expect((await call(GET, s.good.split('?')[0] + q)).status).toBe(400);
		}
		expect(calls).toHaveLength(0);
	});

	it('relays the bytes with Range, the upstream headers it needs, and nothing extra', async () => {
		serve(s.media, audio);
		const res = await call(GET, s.good, { range: 'bytes=0-4' });
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('BYTES');
		expect(mediaCalls().map((c) => c.url)).toEqual([s.media]);
		expect(mediaCalls()[0].headers.get('range')).toBe('bytes=0-4');
		expect(mediaCalls()[0].headers.get('referer')).toBe(s.referer);
		expect(res.headers.get('content-range')).toBe('bytes 0-4/100');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(res.headers.get('set-cookie')).toBeNull();
	});

	it('never fetches a resolved URL outside the CDN allow-list', async () => {
		serve(s.offHost, audio);
		expect((await call(GET, s.good)).status).toBe(s.failStatus);
		expect(calls.some((c) => c.url === s.offHost)).toBe(false);
	});

	it('a seek reuses the memoized resolve', async () => {
		serve(s.media, audio);
		await call(GET, s.good);
		const hops = calls.length - 1;
		await call(GET, s.good, { range: 'bytes=50-' });
		expect(calls).toHaveLength(hops + 2);
	});

	it('a stale URL (403) re-resolves once and recovers', async () => {
		let n = 0;
		serve(s.media, () => audio(n++ === 0 ? 403 : 206));
		expect((await call(GET, s.good)).status).toBe(206);
		expect(mediaCalls()).toHaveLength(2);
	});

	it('a persistent 403 or a network failure ends in the failure status, not a loop', async () => {
		serve(s.media, () => audio(403));
		expect((await call(GET, s.good)).status).toBe(s.failStatus);
		expect(mediaCalls()).toHaveLength(2);
		serve(s.media, () => {
			throw new TypeError('reset');
		});
		expect((await call(GET, s.good)).status).toBe(s.failStatus);
	});
});

describe('/api/audius/stream/[id]', () => {
	it('missing id → 400, no upstream request', async () => {
		expect((await call(audiusGET, '/api/audius/stream/x', {}, { id: ' ' })).status).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it('path-encodes the id, forwards Range and returns the partial content', async () => {
		upstream = () => audio();
		const res = await call(audiusGET, '/api/audius/stream/x', { range: 'bytes=0-4' }, { id: '../../evil' });
		expect(calls[0].url).toBe(
			'https://api.audius.co/v1/tracks/..%2F..%2Fevil/stream?app_name=musicsquare'
		);
		expect(calls[0].headers.get('range')).toBe('bytes=0-4');
		expect(res.status).toBe(206);
		expect(res.headers.get('content-range')).toBe('bytes 0-4/100');
		expect(res.headers.get('set-cookie')).toBeNull();
		expect(await res.text()).toBe('BYTES');
	});

	it('an unreachable upstream → 503 (Cloudflare would replace a 502 body)', async () => {
		upstream = () => {
			throw new TypeError('down');
		};
		expect((await call(audiusGET, '/api/audius/stream/x', {}, { id: 'abc' })).status).toBe(503);
	});
});
