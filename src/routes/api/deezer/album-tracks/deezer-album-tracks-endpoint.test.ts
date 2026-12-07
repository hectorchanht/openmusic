import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import type { DeezerAlbumTracksResult } from './+server';

// coverage-burn-261207 — /api/deezer/album-tracks had no endpoint test. The album id is
// interpolated into a fixed upstream PATH, so the integer guard is a security control (T-23-16),
// and an empty tracklist must never be edge-cached for a day.

const ORIGIN = 'https://openmusic.lol';

beforeEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function call(params: Record<string, string>): Promise<{ res: Response; body: DeezerAlbumTracksResult }> {
	const url = new URL('https://openmusic.lol/api/deezer/album-tracks');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const res = await GET({ url, request: new Request(url, { headers: { origin: ORIGIN } }) } as any);
	return { res, body: JSON.parse(await res.clone().text()) as DeezerAlbumTracksResult };
}

function stubFetch(body: unknown, status = 200) {
	const f = vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
	vi.stubGlobal('fetch', f);
	return f;
}

describe('/api/deezer/album-tracks — id guard (T-23-16)', () => {
	it.each(['', 'abc', '-3', '0', '../../user/me', 'Infinity'])('id=%j → empty, no upstream fetch', async (id) => {
		const f = stubFetch({ data: [] });
		const { body } = await call({ id });
		expect(body).toEqual({ tracks: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('a fractional id is floored into the fixed path', async () => {
		const f = stubFetch({ data: [] });
		await call({ id: '302127.9' });
		expect(String(f.mock.calls[0]?.[0 as never])).toBe('https://api.deezer.com/album/302127/tracks?limit=50');
	});
});

describe('/api/deezer/album-tracks — limit clamp', () => {
	it.each([
		['5', 5],
		['999', 50],
		['0', 50],
		['-4', 1],
		['junk', 50]
	])('limit=%s → upstream limit=%i', async (limit, expected) => {
		const f = stubFetch({ data: [] });
		await call({ id: '1', limit });
		expect(String(f.mock.calls[0]?.[0 as never])).toBe(`https://api.deezer.com/album/1/tracks?limit=${expected}`);
	});
});

describe('/api/deezer/album-tracks — reshape', () => {
	it('keeps order, trims, falls back to title_short, drops rows missing artist/title', async () => {
		stubFetch({
			data: [
				{ title: ' One ', track_position: 1, artist: { name: ' Jay Chou ' } },
				{ title_short: 'Two', track_position: 2, artist: { name: 'Jay Chou' } },
				{ title: 'No artist', track_position: 3 },
				{ title: '   ', track_position: 4, artist: { name: 'Jay Chou' } },
				{ title: 'Five', track_position: 0, artist: { name: 'Jay Chou' } },
				{ title: 'Six', track_position: 'x', artist: { name: 'Jay Chou' } }
			]
		});
		const { body } = await call({ id: '1' });
		expect(body.tracks).toEqual([
			{ artist: 'Jay Chou', title: 'One', position: 1 },
			{ artist: 'Jay Chou', title: 'Two', position: 2 },
			{ artist: 'Jay Chou', title: 'Five', position: null },
			{ artist: 'Jay Chou', title: 'Six', position: null }
		]);
	});
});

describe('/api/deezer/album-tracks — failure + cache posture', () => {
	function fakeCache() {
		const put = vi.fn(async () => {});
		const match = vi.fn(async () => undefined);
		vi.stubGlobal('caches', { default: { put, match } });
		return { put, match };
	}

	it('Deezer error envelope (200 + {error}) → empty, not cached', async () => {
		const cache = fakeCache();
		stubFetch({ error: { type: 'DataException', code: 800 } });
		const { res, body } = await call({ id: '1' });
		expect(res.status).toBe(200);
		expect(body).toEqual({ tracks: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('404 upstream → empty 200, not cached', async () => {
		const cache = fakeCache();
		stubFetch('gone', 404);
		const { res, body } = await call({ id: '1' });
		expect(res.status).toBe(200);
		expect(body).toEqual({ tracks: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('a zero-track answer is NOT cached (no negative caching)', async () => {
		const cache = fakeCache();
		stubFetch({ data: [] });
		await call({ id: '1' });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('a real tracklist IS cached', async () => {
		const cache = fakeCache();
		stubFetch({ data: [{ title: 'One', artist: { name: 'A' } }] });
		await call({ id: '1' });
		expect(cache.put).toHaveBeenCalledTimes(1);
	});
});
