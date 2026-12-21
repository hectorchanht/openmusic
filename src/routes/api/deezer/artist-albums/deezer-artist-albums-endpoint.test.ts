import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET, OPTIONS } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/deezer/artist-albums (Phase 23 ART-01, paging quick-260831-qkx) — coverage burn
// 2026-12-14. Drives the artist-page discography shelf. Contract under test:
//  - search → numeric id → paged /artist/{id}/albums (≤3 × 50), stopping on a short page;
//  - each album reshaped to the narrow shape with validated id / date / type / dzcdn cover;
//  - transient failures (non-ok, 200+{error}, throw) → { data: [] } and NO cache write;
//  - a genuine "no artist" answer IS cached; hits re-apply CORS for the caller's origin.
// Upstream fetch + caches.default are stubbed; no live network.

useAutoAdvancingTimers();

const ORIGIN = 'https://openmusic.lol';
const COVER = 'https://cdn-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg';

beforeEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function call(q: string | null, origin = ORIGIN) {
	const url = new URL('https://openmusic.lol/api/deezer/artist-albums');
	if (q !== null) url.searchParams.set('q', q);
	const request = new Request(url, { headers: { origin } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request } as any) as Promise<Response>;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function memCache() {
	const store = new Map<string, string>();
	const cache = {
		match: vi.fn(async (r: Request) => (store.has(r.url) ? new Response(store.get(r.url)) : undefined)),
		put: vi.fn(async (r: Request, res: Response) => {
			store.set(r.url, await res.text());
		}),
		delete: vi.fn(async () => true)
	};
	vi.stubGlobal('caches', { default: cache });
	return { cache, store };
}

const ARTIST_HIT = { data: [{ id: 892, name: 'Coldplay', nb_fan: 10_000_000 }] };

function album(i: number) {
	return { id: 1000 + i, title: `A${i}`, nb_tracks: 10, cover_xl: COVER, release_date: '2020-01-01', record_type: 'album' };
}

function stubDeezer(pages: Array<unknown | (() => Response)>, search: unknown = ARTIST_HIT) {
	const fn = vi.fn(async (input: RequestInfo | URL) => {
		const u = new URL(String(input));
		expect(u.host).toBe('api.deezer.com');
		if (u.pathname === '/search/artist') return json(search);
		const m = u.pathname.match(/^\/artist\/(\d+)\/albums$/);
		if (m) {
			const idx = Number(u.searchParams.get('index')) / 50;
			const p = pages[idx];
			if (p === undefined) throw new Error('page not stubbed: ' + idx);
			return typeof p === 'function' ? (p as () => Response)() : json(p);
		}
		throw new Error('unexpected ' + u);
	});
	vi.stubGlobal('fetch', fn);
	return fn;
}

describe('GET /api/deezer/artist-albums — reshape', () => {
	it('empty q short-circuits with no upstream fetch', async () => {
		const f = stubDeezer([]);
		expect(await (await call('  ')).json()).toEqual({ data: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('reshapes albums and sanitizes every untrusted field', async () => {
		stubDeezer([
			{
				data: [
					album(1),
					{
						id: -5,
						nb_tracks: '-3',
						cover_xl: 'https://evil-dzcdn.net/x.jpg',
						release_date: '2020',
						record_type: '<script>'
					},
					{ id: '77', title: 'Str id', nb_tracks: 4.9, cover_medium: COVER, record_type: 'ep' }
				]
			}
		]);
		const res = await call('Coldplay');
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		const { data } = (await res.json()) as { data: Array<{ id: number }> };
		expect(data).toEqual([
			{ id: 1001, title: 'A1', nb_tracks: 10, cover: COVER, release_date: '2020-01-01', record_type: 'album' },
			{ id: null, title: '', nb_tracks: 0, cover: null, release_date: null, record_type: null },
			{ id: 77, title: 'Str id', nb_tracks: 4, cover: COVER, release_date: null, record_type: 'ep' }
		]);
	});

	it('the user query only ever reaches Deezer as an encoded value', async () => {
		const f = stubDeezer([{ data: [] }]);
		await call('a/b?c=1&host=evil.com');
		const searchUrl = new URL(String(f.mock.calls[0][0]));
		expect(searchUrl.pathname).toBe('/search/artist');
		expect(searchUrl.searchParams.get('q')).toBe('a/b?c=1&host=evil.com');
	});
});

describe('GET /api/deezer/artist-albums — paging', () => {
	it('pages until a short page (50 + 50 + 7 = 107 albums, 3 album calls)', async () => {
		const full = (off: number) => ({ data: Array.from({ length: 50 }, (_, i) => album(off + i)) });
		const f = stubDeezer([full(0), full(50), { data: Array.from({ length: 7 }, (_, i) => album(100 + i)) }]);
		const { data } = (await (await call('Coldplay')).json()) as { data: Array<{ id: number }> };
		expect(data).toHaveLength(107);
		expect(f.mock.calls.filter((c) => String(c[0]).includes('/albums')).length).toBe(3);
	});

	it('stops at the 3-page cap even when every page is full', async () => {
		const full = (off: number) => ({ data: Array.from({ length: 50 }, (_, i) => album(off + i)) });
		const f = stubDeezer([full(0), full(50), full(100), full(150)]);
		const { data } = (await (await call('Coldplay')).json()) as { data: Array<{ id: number }> };
		expect(data).toHaveLength(150);
		expect(f.mock.calls.filter((c) => String(c[0]).includes('/albums')).length).toBe(3);
	});

	it('a failure on page 2 keeps page 1', async () => {
		const full = { data: Array.from({ length: 50 }, (_, i) => album(i)) };
		stubDeezer([full, () => json({ error: { code: 4, message: 'Quota limit exceeded' } })]);
		const { data } = (await (await call('Coldplay')).json()) as { data: Array<{ id: number }> };
		expect(data).toHaveLength(50);
	});
});

describe('GET /api/deezer/artist-albums — transient failures never negative-cache', () => {
	it.each([
		['search 200 + {error}', () => stubDeezer([], { error: { code: 4 } })],
		['albums page 1 200 + {error}', () => stubDeezer([() => json({ error: { code: 4 } })])],
		['albums page 1 throws', () => stubDeezer([() => { throw new TypeError('reset'); }])]
	])('%s → { data: [] } with no cache.put', async (_label, setup) => {
		const { cache } = memCache();
		setup();
		const res = await call('Coldplay');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('search 503 (after retries) → { data: [] } with no cache.put', async () => {
		const { cache } = memCache();
		vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
		expect(await (await call('Coldplay')).json()).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('no artist match IS a genuine answer and is cached', async () => {
		const { cache } = memCache();
		stubDeezer([], { data: [] });
		expect(await (await call('zzzz-no-such-artist')).json()).toEqual({ data: [] });
		expect(cache.put).toHaveBeenCalledTimes(1);
	});
});

describe('GET /api/deezer/artist-albums — edge cache', () => {
	it('caches a CORS-free copy and serves the hit with THIS caller\'s CORS, no upstream', async () => {
		const { store } = memCache();
		const f = stubDeezer([{ data: [album(1)] }]);
		await call('Coldplay');
		expect(f).toHaveBeenCalledTimes(2);
		const [cachedBody] = [...store.values()];
		expect(JSON.parse(cachedBody).data).toHaveLength(1);

		f.mockClear();
		const hit = await call('Coldplay');
		expect(f).not.toHaveBeenCalled();
		expect(hit.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(((await hit.json()) as { data: Array<{ id: number }> }).data[0].id).toBe(1001);
	});

	it('the cache key is the own-origin request URL, never api.deezer.com', async () => {
		const { cache } = memCache();
		stubDeezer([{ data: [album(1)] }]);
		await call('Coldplay');
		const key = cache.put.mock.calls[0][0] as Request;
		expect(new URL(key.url).host).toBe('openmusic.lol');
	});
});

describe('OPTIONS /api/deezer/artist-albums', () => {
	it('answers the preflight scoped to the own origin (never *)', async () => {
		const request = new Request('https://openmusic.lol/api/deezer/artist-albums', {
			method: 'OPTIONS',
			headers: { origin: ORIGIN }
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = (await OPTIONS({ request } as any)) as Response;
		expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
	});
});
