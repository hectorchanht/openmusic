import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET as artistGET } from './artist/+server';
import { GET as albumGET } from './album/+server';
import { GET as albumTracksGET } from './album-tracks/+server';
import { GET as relatedGET } from './related/+server';
import { GET as radioGET } from './radio/+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// The five Deezer entity proxies behind the artist page, the album page and Up Next — coverage
// burn 2026-12-21b. What would break silently: resolving a namesake shell instead of the artist,
// and pinning a rate-limit answer at the edge for a day. Deezer reports quota as a 200 with an
// `{"error":…}` body, so "it parsed" is never proof of success.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const QUOTA = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } };

function call(get: unknown, path: string, params: Record<string, string>) {
	const url = new URL(`https://openmusic.lol/api/deezer/${path}`);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return (get as (e: unknown) => Promise<Response>)({ url, request: new Request(url) });
}
function stubCache() {
	const store = new Map<string, Response>();
	const cache = {
		match: vi.fn(async (r: Request) => store.get(r.url)?.clone()),
		put: vi.fn(async (r: Request, res: Response) => void store.set(r.url, res))
	};
	vi.stubGlobal('caches', { default: cache });
	return cache;
}
/** First matching fragment wins; a function builds its own Response, anything else is a JSON 200. */
function stubUpstream(routes: Record<string, unknown>) {
	const fn = vi.fn(async (input: RequestInfo | URL) => {
		const u = String(input);
		for (const [frag, body] of Object.entries(routes)) {
			if (u.includes(frag)) return typeof body === 'function' ? body() : Response.json(body);
		}
		throw new Error(`unexpected upstream ${u}`);
	});
	vi.stubGlobal('fetch', fn);
	return fn;
}
const urls = (fn: ReturnType<typeof stubUpstream>) => fn.mock.calls.map((c) => String(c[0]));

// Position 0 is the namesake shell Deezer really returns for this query.
const COLDPLAY_HITS = {
	data: [
		{ id: 316813311, name: 'Coldplay', nb_fan: 91 },
		{ id: 892, name: 'Coldplay', nb_fan: 18_367_520 },
		{ id: 5, name: 'Coldplay Tribute', nb_fan: 99_000_000 }
	]
};

describe('GET /api/deezer/artist', () => {
	const params = { name: 'Coldplay' };
	const good = { id: 892, picture_xl: 'https://e-cdns-images.dzcdn.net/p.jpg', nb_fan: 7, nb_album: 3 };

	it('picks the real artist over a namesake shell, then serves the repeat from cache', async () => {
		stubCache();
		const f = stubUpstream({ '/search/artist': COLDPLAY_HITS, '/artist/892': good });
		const want = { picture: good.picture_xl, fans: 7, albums: 3 };
		const first = await call(artistGET, 'artist', params);
		expect(await first.json()).toEqual(want);
		expect(first.headers.get('cache-control')).toBe('public, max-age=86400');
		expect(await (await call(artistGET, 'artist', params)).json()).toEqual(want);
		expect(f).toHaveBeenCalledTimes(2);
	});

	it('an alias lets the romanized profile beat an exact-spelled impostor', async () => {
		const f = stubUpstream({
			'/search/artist': {
				data: [
					{ id: 1, name: '姜濤', nb_fan: 13 },
					{ id: 2, name: 'Keung To', nb_fan: 128 }
				]
			},
			'/artist/2': { id: 2 }
		});
		await call(artistGET, 'artist', { name: '姜濤', alias: 'Keung To' });
		expect(urls(f)[1]).toBe('https://api.deezer.com/artist/2');
	});

	it.each([
		['a quota error body', { '/search/artist': COLDPLAY_HITS, '/artist/892': QUOTA }],
		['no search hit', { '/search/artist': { data: [] } }],
		['an upstream 500', { '/search/artist': COLDPLAY_HITS, '/artist/892': () => new Response('x', { status: 500 }) }]
	])('%s → empty shape, never cached', async (_name, routes) => {
		const cache = stubCache();
		stubUpstream(routes);
		const res = await call(artistGET, 'artist', params);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ picture: null, fans: null, albums: null });
		expect(res.headers.get('cache-control')).toBeNull();
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/deezer/album', () => {
	const params = { title: 'Parachutes', artist: 'Coldplay' };
	const hits = {
		data: [
			{ id: 1, title: 'Parachutes', artist: { name: 'bEzii' } },
			{ id: 301663, title: 'Parachutes', artist: { name: 'Coldplay' } }
		]
	};

	it('skips a same-title album by another artist and reshapes the right one', async () => {
		const f = stubUpstream({
			'/search/album': hits,
			'/album/301663': {
				id: 301663,
				cover_xl: 'https://c/x.jpg',
				release_date: '2000-07-10',
				nb_tracks: 10,
				label: 'Parlophone',
				genres: { data: [{ name: ' Rock ' }, { name: '' }, {}] }
			}
		});
		expect(await (await call(albumGET, 'album', params)).json()).toEqual({
			cover: 'https://c/x.jpg',
			releaseDate: '2000-07-10',
			tracks: 10,
			fans: null,
			label: 'Parlophone',
			genres: ['Rock'],
			duration: null
		});
		expect(urls(f)).toHaveLength(2);
	});

	it.each([
		['only wrong-artist hits', { '/search/album': { data: [hits.data[0]] } }],
		['a quota error body', { '/search/album': hits, '/album/301663': QUOTA }]
	])('%s → empty shape, never cached', async (_name, routes) => {
		const cache = stubCache();
		stubUpstream(routes);
		const body = (await (await call(albumGET, 'album', params)).json()) as { cover: unknown; genres: unknown };
		expect(body).toMatchObject({ cover: null, genres: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/deezer/album-tracks', () => {
	it.each(['', '0', '-3', 'abc', '../user/1'])('id %j is refused before any upstream call', async (id) => {
		const f = stubUpstream({});
		expect(await (await call(albumTracksGET, 'album-tracks', { id })).json()).toEqual({ tracks: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('keeps album order, drops incomplete rows and caps the page size', async () => {
		const f = stubUpstream({
			'/album/301663/tracks': {
				data: [
					{ title: "Don't Panic", track_position: 1, artist: { name: 'Coldplay' } },
					{ title: 'No artist', track_position: 2 },
					{ title_short: 'Shiver', track_position: 0, artist: { name: 'Coldplay' } }
				]
			}
		});
		expect(await (await call(albumTracksGET, 'album-tracks', { id: '301663', limit: '9999' })).json()).toEqual({
			tracks: [
				{ artist: 'Coldplay', title: "Don't Panic", position: 1 },
				{ artist: 'Coldplay', title: 'Shiver', position: null }
			]
		});
		expect(urls(f)[0]).toContain('limit=50');
	});

	it.each([
		['a quota error body', QUOTA],
		['an exhausted 429', () => new Response('{}', { status: 429 })],
		['an empty list', { data: [] }]
	])('%s → no tracks, never cached', async (_name, body) => {
		const cache = stubCache();
		stubUpstream({ '/album/1/tracks': body });
		const res = await call(albumTracksGET, 'album-tracks', { id: '1' });
		expect(await res.json()).toEqual({ tracks: [] });
		expect(res.headers.get('cache-control')).toBeNull();
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/deezer/related', () => {
	it('uses the real artist id and returns trimmed names within the limit', async () => {
		const f = stubUpstream({
			'/search/artist': COLDPLAY_HITS,
			'/artist/892/related': { data: [{ name: ' Keane ' }, {}, { name: 'Travis' }, { name: 'Muse' }] }
		});
		const res = await call(relatedGET, 'related', { artist: 'Coldplay', limit: '2' });
		expect(await res.json()).toEqual({ artists: ['Keane', 'Travis'] });
		expect(urls(f)[1]).toBe('https://api.deezer.com/artist/892/related?limit=2');
	});

	it('a network failure → empty list, never cached', async () => {
		const cache = stubCache();
		vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))));
		expect(await (await call(relatedGET, 'related', { artist: 'Coldplay' })).json()).toEqual({ artists: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	// PRODUCT BUG (reported, not fixed): unlike its four siblings this route checks neither
	// relRes.ok nor the `error` body, so one rate-limited moment pins "no related artists" for 24 h.
	// Drop `.fails` when the route is fixed.
	it.fails('a quota error on the related call must not be cached', async () => {
		const cache = stubCache();
		stubUpstream({ '/search/artist': COLDPLAY_HITS, '/artist/892/related': QUOTA });
		await call(relatedGET, 'related', { artist: 'Coldplay' });
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/deezer/radio', () => {
	it('returns {artist,title,image?} rows, dropping incomplete pairs, cached 6 h', async () => {
		const cache = stubCache();
		stubUpstream({
			'/search/artist': COLDPLAY_HITS,
			'/artist/892/radio': {
				data: [
					{ title: 'Yellow', artist: { name: 'Coldplay' }, album: { cover_medium: 'm', cover_big: 'b' } },
					{ title: 'Orphan' },
					{ title_short: 'Hysteria', artist: { name: 'Muse' } }
				]
			}
		});
		const res = await call(radioGET, 'radio', { artist: 'Coldplay' });
		expect(await res.json()).toEqual({
			tracks: [
				{ artist: 'Coldplay', title: 'Yellow', image: 'b' },
				{ artist: 'Muse', title: 'Hysteria' }
			]
		});
		expect(res.headers.get('cache-control')).toBe('public, max-age=21600');
		expect(cache.put).toHaveBeenCalledTimes(1);
	});

	it('a quota error → empty, never cached', async () => {
		const cache = stubCache();
		stubUpstream({ '/search/artist': COLDPLAY_HITS, '/artist/892/radio': QUOTA });
		const res = await call(radioGET, 'radio', { artist: 'Coldplay' });
		expect(await res.json()).toEqual({ tracks: [] });
		expect(res.headers.get('cache-control')).toBeNull();
		expect(cache.put).not.toHaveBeenCalled();
	});
});
