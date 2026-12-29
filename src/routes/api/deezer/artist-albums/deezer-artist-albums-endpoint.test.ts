import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET, OPTIONS } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';
import type { DeezerArtistAlbumsResult } from './+server';

// coverage-burn-261207 — /api/deezer/artist-albums had no endpoint test. It is the artist page's
// discography source: a namesake-shell pick, a dropped page or a negative-cached rate-limit here
// silently empties or truncates the shelf for a full day (TTL 86400). These tests stub fetch (no
// live network) and, where caching matters, an in-memory caches.default.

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

function fakeEvent(q: string | null) {
	const url = new URL('https://openmusic.lol/api/deezer/artist-albums');
	if (q !== null) url.searchParams.set('q', q);
	return { url, request: new Request(url, { headers: { origin: ORIGIN } }) };
}

async function call(q: string | null): Promise<DeezerArtistAlbumsResult> {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const res = await GET(fakeEvent(q) as any);
	return JSON.parse(await res.text()) as DeezerArtistAlbumsResult;
}

function json(body: unknown, status = 200): Response {
	return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

function album(i: number, extra: Record<string, unknown> = {}) {
	return { id: 1000 + i, title: `Album ${i}`, nb_tracks: 10, cover_xl: COVER, release_date: '2020-01-01', record_type: 'album', ...extra };
}

/** Route fetch by URL: search → artist hits; albums → per-index page responder. */
function stubDeezer(
	hits: unknown,
	pages: (index: number, artistId: string) => Response
): { urls: string[] } {
	const urls: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL) => {
			const u = String(input);
			urls.push(u);
			if (u.startsWith('https://api.deezer.com/search/artist')) return json(hits);
			const m = u.match(/\/artist\/(\d+)\/albums\?limit=50&index=(\d+)/);
			if (m) return pages(Number(m[2]), m[1]);
			throw new Error(`unexpected upstream ${u}`);
		})
	);
	return { urls };
}

function fakeCache() {
	const store = new Map<string, Response>();
	const put = vi.fn(async (req: Request, res: Response) => {
		store.set(req.url, res);
	});
	const match = vi.fn(async (req: Request) => store.get(req.url)?.clone());
	vi.stubGlobal('caches', { default: { put, match } });
	return { store, put, match };
}

describe('/api/deezer/artist-albums — input + artist pick', () => {
	it('empty/whitespace q → { data: [] } with NO upstream fetch', async () => {
		const f = vi.fn();
		vi.stubGlobal('fetch', f);
		expect(await call(null)).toEqual({ data: [] });
		expect(await call('   ')).toEqual({ data: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('sends q only as an encoded VALUE and picks the exact-name artist over a namesake shell', async () => {
		const { urls } = stubDeezer(
			{
				data: [
					{ id: 316813311, name: 'Coldplay Tribute', nb_fan: 999999 },
					{ id: 892, name: 'Coldplay', nb_fan: 10 }
				]
			},
			() => json({ data: [album(1)] })
		);
		const out = await call('Coldplay/../x?y=1');
		// Search URL: fixed host + encoded q; no raw q leaks into a path.
		expect(urls[0]).toContain(`q=${encodeURIComponent('Coldplay/../x?y=1')}`);
		expect(out.data).toHaveLength(1);

		const { urls: urls2 } = stubDeezer(
			{
				data: [
					{ id: 316813311, name: 'Coldplay Tribute', nb_fan: 999999 },
					{ id: 892, name: 'Coldplay', nb_fan: 10 }
				]
			},
			() => json({ data: [album(1)] })
		);
		await call('Coldplay');
		expect(urls2[1]).toBe('https://api.deezer.com/artist/892/albums?limit=50&index=0');
	});

	it('no artist hit → empty AND cached (a genuine "no albums" answer)', async () => {
		const cache = fakeCache();
		stubDeezer({ data: [] }, () => json({ data: [] }));
		expect(await call('nobody-at-all')).toEqual({ data: [] });
		expect(cache.put).toHaveBeenCalledTimes(1);
	});
});

describe('/api/deezer/artist-albums — reshape guards (untrusted upstream JSON)', () => {
	it('keeps only safe ids / covers / dates / record types and clamps nb_tracks', async () => {
		stubDeezer({ data: [{ id: 7, name: 'X' }] }, () =>
			json({
				data: [
					album(1),
					{
						id: -5,
						title: undefined,
						nb_tracks: -3,
						cover_xl: 'http://cdn-images.dzcdn.net/insecure.jpg',
						release_date: '2020/01/01',
						record_type: '<img src=x>'
					},
					{ id: '12abc', nb_tracks: 'garbage', cover_big: 'https://evil.example.com/a.jpg', record_type: 'single' },
					{ id: 9.9, nb_tracks: 4.7, cover: COVER, release_date: '2024-03-05', record_type: 'EP' }
				]
			})
		);
		const { data } = await call('X');
		expect(data[0]).toEqual({
			id: 1001,
			title: 'Album 1',
			nb_tracks: 10,
			cover: COVER,
			release_date: '2020-01-01',
			record_type: 'album'
		});
		expect(data[1]).toEqual({
			id: null,
			title: '',
			nb_tracks: 0,
			cover: null,
			release_date: null,
			record_type: null
		});
		expect(data[2].id).toBeNull();
		expect(data[2].nb_tracks).toBe(0);
		expect(data[2].cover).toBeNull(); // off-allowlist host
		expect(data[2].record_type).toBe('single');
		expect(data[3].id).toBe(9); // floored
		expect(data[3].nb_tracks).toBe(4);
		expect(data[3].cover).toBe(COVER); // falls back to `cover`
		expect(data[3].record_type).toBeNull(); // uppercase refused by /^[a-z]{1,20}$/
	});
});

describe('/api/deezer/artist-albums — paging (quick-260831-qkx)', () => {
	const full = (offset: number) => Array.from({ length: 50 }, (_, i) => album(offset + i));

	it('pages until a short page, advancing index by 50', async () => {
		const { urls } = stubDeezer({ data: [{ id: 892, name: 'Coldplay' }] }, (index) =>
			index === 0 ? json({ data: full(0) }) : json({ data: full(50).slice(0, 23) })
		);
		const { data } = await call('Coldplay');
		expect(data).toHaveLength(73);
		expect(urls.filter((u) => u.includes('/albums?'))).toEqual([
			'https://api.deezer.com/artist/892/albums?limit=50&index=0',
			'https://api.deezer.com/artist/892/albums?limit=50&index=50'
		]);
	});

	it('is bounded at 3 pages (150 releases) even when every page is full', async () => {
		const { urls } = stubDeezer({ data: [{ id: 1, name: 'Big' }] }, (index) => json({ data: full(index) }));
		const { data } = await call('Big');
		expect(data).toHaveLength(150);
		expect(urls.filter((u) => u.includes('/albums?'))).toHaveLength(3);
	});

	it('a later-page failure keeps the pages already collected', async () => {
		stubDeezer({ data: [{ id: 1, name: 'Big' }] }, (index) =>
			index === 0 ? json({ data: full(0) }) : json({ error: { type: 'Exception', code: 4 } })
		);
		expect((await call('Big')).data).toHaveLength(50);
	});
});

describe('/api/deezer/artist-albums — transient failures are never negative-cached (WR-05)', () => {
	it('search answering 200 + {error} (Deezer quota) → empty, NO cache.put', async () => {
		const cache = fakeCache();
		stubDeezer({ error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }, () =>
			json({ data: [] })
		);
		expect(await call('Coldplay')).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('first albums page 404 → empty, NO cache.put', async () => {
		const cache = fakeCache();
		stubDeezer({ data: [{ id: 892, name: 'Coldplay' }] }, () => json('nope', 404));
		expect(await call('Coldplay')).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('malformed upstream JSON → empty 200, NO cache.put, never a 5xx', async () => {
		const cache = fakeCache();
		vi.stubGlobal('fetch', vi.fn(async () => json('<html>not json</html>')));
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await GET(fakeEvent('Coldplay') as any);
		expect(res.status).toBe(200);
		expect(JSON.parse(await res.text())).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('a successful result is cached under the OWN-ORIGIN url and served on the next hit without fetch', async () => {
		const cache = fakeCache();
		stubDeezer({ data: [{ id: 892, name: 'Coldplay' }] }, () => json({ data: [album(1)] }));
		const first = await call('Coldplay');
		expect(cache.put).toHaveBeenCalledTimes(1);
		const key = (cache.put.mock.calls[0][0] as Request).url;
		expect(key.startsWith('https://openmusic.lol/api/deezer/artist-albums')).toBe(true);

		const f = vi.fn();
		vi.stubGlobal('fetch', f);
		expect(await call('Coldplay')).toEqual(first);
		expect(f).not.toHaveBeenCalled();
	});
});

// Kept from the 2026-12-14 burn: the cases the suite above did not have.
describe('/api/deezer/artist-albums — retries, thrown fetch and CORS', () => {
	it('search 503 (after retries) → empty, NO cache.put', async () => {
		const cache = fakeCache();
		vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
		expect(await call('Coldplay')).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('albums page 1 throws → empty, NO cache.put', async () => {
		const cache = fakeCache();
		stubDeezer({ data: [{ id: 892, name: 'Coldplay' }] }, () => {
			throw new TypeError('reset');
		});
		expect(await call('Coldplay')).toEqual({ data: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it("a cache hit carries THIS caller's CORS header", async () => {
		fakeCache();
		stubDeezer({ data: [{ id: 892, name: 'Coldplay' }] }, () => json({ data: [album(1)] }));
		await call('Coldplay');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const hit = (await GET(fakeEvent('Coldplay') as any)) as Response;
		expect(hit.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});

	it('the preflight is scoped to the own origin (never *)', async () => {
		const request = new Request('https://openmusic.lol/api/deezer/artist-albums', {
			method: 'OPTIONS',
			headers: { origin: ORIGIN }
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = (await OPTIONS({ request } as any)) as Response;
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});
});
