import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	buildDeezerSearchUrl,
	deezerSongCover,
	deezerArtistCover,
	deezerArtist,
	deezerArtistWithFallbacks,
	deezerAlbum,
	deezerArtistAlbums,
	downsizeDeezerCover,
	deezerSongIsrc,
	__clearArtistNegCache
} from './deezer';
import { __clearSearchCache } from './ttl-cache';

// deezer.ts (quick-260606-wv8) is the thin, never-throws client that fetches the
// OWN-ORIGIN /api/deezer/search proxy (NOT api.deezer.com directly — the browser fetch to
// Deezer is CORS-blocked). It mirrors the prior cover client's never-throws + AbortSignal contract:
// a miss → null → the caller's gradient. These tests pin the URL build/encoding, the
// song/artist resolve, the empty-term + already-aborted-signal (no fetch) short-circuits,
// and the non-ok / null-field / malformed-JSON / fetch-throws → null paths — all node-
// runnable via vi.stubGlobal('fetch', ...) (NO live network).

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	// deezerArtist/deezerAlbum memoize via cached(); clear between cases so a prior
	// (possibly null) result for the same name does not leak into the next test.
	__clearSearchCache();
	__clearArtistNegCache();
});

/** A minimal `Response`-like ok JSON stub. */
function jsonResponse(body: unknown, ok = true): Response {
	// deezer.ts now fetches through the governed apiFetch, whose GET dedupe calls resp.clone() — so a
	// mock Response MUST expose clone() (self-returning: the mock body is read-only in these tests).
	const make = (): Response =>
		({ ok, status: ok ? 200 : 500, json: async () => body, clone: make }) as unknown as Response;
	return make();
}

const COVER = 'https://cdn-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg';
const PIC = 'https://cdn-images.dzcdn.net/images/artist/def/1000x1000-000000-80-0-0.jpg';

describe('buildDeezerSearchUrl — own-origin URL build + encoding', () => {
	it('builds /api/deezer/search?q=... pointed at the own-origin proxy', () => {
		const url = buildDeezerSearchUrl('Jay Chou Simple Love');
		expect(url.startsWith('/api/deezer/search?')).toBe(true);
		// q round-trips via URLSearchParams parsing.
		const params = new URLSearchParams(url.split('?')[1]);
		expect(params.get('q')).toBe('Jay Chou Simple Love');
	});

	it('quick-261102-tdc: a different artist\'s hit never lends its cover', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				jsonResponse({
					cover: COVER,
					results: [{ id: '9', title: 'Without you', artist: 'Lilcory_offical', album: '', cover: COVER, preview: null }]
				})
			)
		);
		await expect(deezerSongCover('高爾宣 OSN', 'Without You (Explicit)')).resolves.toBeNull();
	});

	it('encodes special chars in q (no raw spaces / & / / leak)', () => {
		const url = buildDeezerSearchUrl('A&B C/D');
		expect(url).not.toContain(' ');
		const params = new URLSearchParams(url.split('?')[1]);
		expect(params.get('q')).toBe('A&B C/D');
	});

	it('does NOT point at api.deezer.com (must go through the proxy for CORS)', () => {
		expect(buildDeezerSearchUrl('x')).not.toContain('api.deezer.com');
	});
});

describe('deezerSongCover — resolve cover via the proxy', () => {
	// quick-261102-tdc: the cover now comes from the first identity-matching hit in `results`.
	it('fetches the proxy for `${artist} ${title}` and returns the matching hit\'s cover', async () => {
		const fetchMock = vi.fn(async (_url: string) =>
			jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'Simple Love', artist: 'Jay Chou', album: '', cover: COVER, preview: null }] })
		);
		vi.stubGlobal('fetch', fetchMock);

		const out = await deezerSongCover('Jay Chou', 'Simple Love');
		expect(out).toBe(COVER);
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called.startsWith('/api/deezer/search?')).toBe(true);
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('q')).toBe('Jay Chou Simple Love');
	});

	it('returns null on an empty term (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ cover: COVER }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerSongCover('', '')).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null immediately on an already-aborted signal (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ cover: COVER }));
		vi.stubGlobal('fetch', fetchMock);
		const ac = new AbortController();
		ac.abort();
		await expect(deezerSongCover('X', 'Y', ac.signal)).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null on a non-ok response', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER }, false)));
		await expect(deezerSongCover('X', 'Y')).resolves.toBeNull();
	});

	it('returns null when the proxy returns { cover: null }', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: null, artistPicture: null })));
		await expect(deezerSongCover('X', 'Y')).resolves.toBeNull();
	});

	it('returns null on malformed JSON (json() throws)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					({
						ok: true,
						json: async () => {
							throw new Error('bad json');
						},
						clone() {
							return this;
						}
					}) as unknown as Response
			)
		);
		await expect(deezerSongCover('X', 'Y')).resolves.toBeNull();
	});

	it('returns null (never throws) when fetch itself throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		await expect(deezerSongCover('X', 'Y')).resolves.toBeNull();
	});
});

describe('deezerArtistCover — resolve artist picture via the proxy', () => {
	// quick-261102-tdc: the picture is accepted only when the top hit's artist IS the request.
	it('fetches the proxy for the artist name and returns .artistPicture', async () => {
		const fetchMock = vi.fn(async (_url: string) =>
			jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'x', artist: 'Taylor Swift', album: '', cover: COVER, preview: null }] })
		);
		vi.stubGlobal('fetch', fetchMock);

		const out = await deezerArtistCover('Taylor Swift');
		expect(out).toBe(PIC);
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ artistPicture: PIC, results: [{ id: '2', title: 'x', artist: 'Someone Else', album: '', cover: null, preview: null }] })));
		await expect(deezerArtistCover('Taylor Swift Gate')).resolves.toBeNull();
		const called = String(fetchMock.mock.calls[0][0]);
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('q')).toBe('Taylor Swift');
	});

	it('returns null on an empty artist (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ artistPicture: PIC }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistCover('   ')).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null immediately on an already-aborted signal (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ artistPicture: PIC }));
		vi.stubGlobal('fetch', fetchMock);
		const ac = new AbortController();
		ac.abort();
		await expect(deezerArtistCover('X', ac.signal)).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null when the proxy returns { artistPicture: null }', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: null })));
		await expect(deezerArtistCover('X')).resolves.toBeNull();
	});

	it('returns null (never throws) when fetch throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		await expect(deezerArtistCover('X')).resolves.toBeNull();
	});

	// quick-261121-canon (brief §1.4/§5 test 4): a gate-rejected picture used to be cached
	// under the raw name for the full 7-day TTL — one collab top-hit stranded the artist for
	// a week. Now the null lives ONLY in the 1h canonical negative memo.
	it('a gate-rejected null is negative-memoised for ~1h, NOT pinned for 7 days', async () => {
		const fetchMock = vi.fn(async () =>
			jsonResponse({
				cover: COVER,
				artistPicture: PIC, // Maroon 5's photo — the top hit is NOT the requested artist
				results: [{ id: '1', title: 'Beautiful Mistakes', artist: 'Maroon 5', album: '', cover: COVER, preview: null }]
			})
		);
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistCover('Megan Thee Stallion')).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// Within the hour the memo answers — no re-fetch, still null (never the stranger's pic).
		await expect(deezerArtistCover('Megan Thee Stallion')).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// The memo is keyed canonically: another spelling of the same artist shares it.
		await expect(deezerArtistCover('megan thee stallion')).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// After ~1h it retries the network (a 7-day pin would still be silent here).
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61 * 60 * 1000);
		await expect(deezerArtistCover('Megan Thee Stallion')).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('a transient failure is never negative-memoised — the next call retries at once', async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('network down'))
			.mockResolvedValue(jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'x', artist: 'Retry Artist', album: '', cover: COVER, preview: null }] }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistCover('Retry Artist')).resolves.toBeNull();
		await expect(deezerArtistCover('Retry Artist')).resolves.toBe(PIC);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

// ---- Phase 17, ENRICH-04 — deezerArtist / deezerAlbum info enrichment client fns ----------
// These mirror the cover-client never-throws + own-origin contract: a miss → null → the
// page's Deezer section is silently absent (D-14). Pin the own-origin /api/deezer/* path +
// encoded params, the empty-arg + already-aborted short-circuits, and the non-ok / fetch-throws
// → null paths — all node-runnable via vi.stubGlobal('fetch', ...) (NO live network).

const ARTIST_INFO = { picture: 'https://cdn-images.dzcdn.net/images/artist/x/1000x1000.jpg', fans: 5160298, albums: 36 };
const ALBUM_INFO = {
	cover: 'https://cdn-images.dzcdn.net/images/cover/y/1000x1000.jpg',
	releaseDate: '2001-03-07',
	tracks: 14,
	fans: 333926,
	label: 'Virgin',
	genres: ['Electro'],
	duration: 3662
};

describe('deezerArtist — resolve artist info via the own-origin proxy', () => {
	it('fetches /api/deezer/artist?name=<encoded> and returns the reshape', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);

		const out = await deezerArtist('Daft Punk');
		expect(out).toEqual(ARTIST_INFO);
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called.startsWith('/api/deezer/artist?')).toBe(true);
		// Never api.deezer.com directly (CORS / no-key posture).
		expect(called).not.toContain('api.deezer.com');
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('name')).toBe('Daft Punk');
	});

	it('encodes special chars in name (no raw spaces / & leak)', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await deezerArtist('A&B Band');
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called).not.toContain(' ');
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('name')).toBe('A&B Band');
	});

	it('forwards aliases as repeated `alias` params (quick-261010-exact)', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await deezerArtist('姜濤', undefined, ['Keung To', '姜涛']);
		const called = String(fetchMock.mock.calls[0][0]);
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('name')).toBe('姜濤');
		expect(params.getAll('alias')).toEqual(['Keung To', '姜涛']);
	});

	it('omits the alias params entirely when no aliases are given', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await deezerArtist('Daft Punk Aliasless');
		const called = String(fetchMock.mock.calls[0][0]);
		expect(new URLSearchParams(called.split('?')[1]).getAll('alias')).toEqual([]);
	});

	it('returns null on an empty name (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtist('   ')).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null immediately on an already-aborted signal (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ARTIST_INFO));
		vi.stubGlobal('fetch', fetchMock);
		const ac = new AbortController();
		ac.abort();
		await expect(deezerArtist('Aborted Artist', ac.signal)).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null on a non-ok response (never throws)', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(ARTIST_INFO, false)));
		await expect(deezerArtist('NonOk Artist')).resolves.toBeNull();
	});

	it('returns null (never throws) when fetch itself throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		await expect(deezerArtist('Throwing Artist')).resolves.toBeNull();
	});

	it('returns null on malformed JSON (json() throws — never throws)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					({
						ok: true,
						json: async () => {
							throw new Error('bad json');
						},
						clone() {
							return this;
						}
					}) as unknown as Response
			)
		);
		await expect(deezerArtist('Malformed Artist')).resolves.toBeNull();
	});
});

describe('deezerArtistWithFallbacks — name-form retries (2026-11-02 sunkis hero fix)', () => {
	const NO_INFO = { picture: null, fans: null, albums: null };
	/** Route the mock by the `name` param the client sent, like the real proxy search. */
	function byName(table: Record<string, unknown>) {
		return vi.fn(async (url: string) => {
			const params = new URLSearchParams(String(url).split('?')[1]);
			return jsonResponse(table[params.get('name') ?? ''] ?? NO_INFO);
		});
	}

	it('rescues a combined credited name via the canonical form (the sunkis shape)', async () => {
		const fetchMock = byName({ sunkis: ARTIST_INFO });
		vi.stubGlobal('fetch', fetchMock);
		const out = await deezerArtistWithFallbacks('sunkis 宋秉勤', ['sunkis', '宋秉勤', 'Chris Sung']);
		expect(out).toEqual(ARTIST_INFO);
		const names = fetchMock.mock.calls.map((c) => new URLSearchParams(String(c[0]).split('?')[1]).get('name'));
		// Primary search under the credited name first, then the canonical retry — the
		// alias that hits first stops the chain, so Chris Sung is never searched.
		expect(names).toEqual(['sunkis 宋秉勤', 'sunkis']);
	});

	it('does not retry at all when the primary lookup already has a picture', async () => {
		const fetchMock = byName({ 'Daft Punk': ARTIST_INFO });
		vi.stubGlobal('fetch', fetchMock);
		const out = await deezerArtistWithFallbacks('Daft Punk', ['Daft Punk Form Two']);
		expect(out).toEqual(ARTIST_INFO);
		expect(fetchMock.mock.calls.length).toBe(1);
	});

	it('keeps the first non-null result when no form yields a picture', async () => {
		const countsOnly = { picture: null, fans: 12, albums: 3 };
		const fetchMock = byName({ 'Form One': countsOnly });
		vi.stubGlobal('fetch', fetchMock);
		const out = await deezerArtistWithFallbacks('Form One', ['Form Two']);
		expect(out).toEqual(countsOnly);
	});

	it('yields no picture when every form misses, and an empty name short-circuits without fetching', async () => {
		const fetchMock = byName({});
		vi.stubGlobal('fetch', fetchMock);
		// The proxy answers a miss with a 200 null-fields body, so the contract the page
		// relies on is "no picture", whether the wrapper returns that body or null.
		const out = await deezerArtistWithFallbacks('Nobody', ['No One']);
		expect(out?.picture ?? null).toBeNull();
		const before = fetchMock.mock.calls.length;
		await expect(deezerArtistWithFallbacks('   ', ['No One'])).resolves.toBeNull();
		expect(fetchMock.mock.calls.length).toBe(before);
	});
});

describe('deezerAlbum — resolve album info via the own-origin proxy', () => {
	it('fetches /api/deezer/album?title=&artist= and returns the reshape', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ALBUM_INFO));
		vi.stubGlobal('fetch', fetchMock);

		const out = await deezerAlbum('Discovery', 'Daft Punk');
		expect(out).toEqual(ALBUM_INFO);
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called.startsWith('/api/deezer/album?')).toBe(true);
		expect(called).not.toContain('api.deezer.com');
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('title')).toBe('Discovery');
		expect(params.get('artist')).toBe('Daft Punk');
	});

	it('omits the artist param when no artist is given', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ALBUM_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await deezerAlbum('LonelyAlbum');
		const called = String(fetchMock.mock.calls[0][0]);
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('title')).toBe('LonelyAlbum');
		expect(params.has('artist')).toBe(false);
	});

	it('returns null on an empty title (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ALBUM_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerAlbum('   ', 'Someone')).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null immediately on an already-aborted signal (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ALBUM_INFO));
		vi.stubGlobal('fetch', fetchMock);
		const ac = new AbortController();
		ac.abort();
		await expect(deezerAlbum('Aborted Album', 'X', ac.signal)).resolves.toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns null on a non-ok response (never throws)', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(ALBUM_INFO, false)));
		await expect(deezerAlbum('NonOk Album', 'X')).resolves.toBeNull();
	});

	it('returns null (never throws) when fetch itself throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		await expect(deezerAlbum('Throwing Album', 'X')).resolves.toBeNull();
	});
});

// ---- WR-03 / T-17-13 — transient failures are NEVER negative-cached -----------------------
// The failure→null/[] sentinel mapping lives OUTSIDE cached(): a timeout/non-ok/abort REJECTS
// inside the factory (nothing stored), so the very next call re-fetches instead of serving a
// pinned "no result" for the 7-day TTL. A SUCCESSFUL response (even with null fields) IS cached.

describe('WR-03 — failed Deezer lookups retry on the next call (no negative caching)', () => {
	it('deezerArtist: a non-ok response is not cached — the next call refetches and succeeds', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({}, false)) // first call: upstream 500 → null
			.mockResolvedValueOnce(jsonResponse(ARTIST_INFO)); // second call: healthy again
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtist('Flaky Artist')).resolves.toBeNull();
		await expect(deezerArtist('Flaky Artist')).resolves.toEqual(ARTIST_INFO);
		expect(fetchMock).toHaveBeenCalledTimes(2); // second call hit the network (no pinned null)
	});

	it('deezerAlbum: a thrown fetch (timeout/abort) is not cached — the next call refetches', async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('aborted'))
			.mockResolvedValueOnce(jsonResponse(ALBUM_INFO));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerAlbum('Flaky Album', 'X')).resolves.toBeNull();
		await expect(deezerAlbum('Flaky Album', 'X')).resolves.toEqual(ALBUM_INFO);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('deezerSongCover: a SUCCESSFUL { cover: null } answer IS cached (genuine miss, no refetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ cover: null, artistPicture: null }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerSongCover('A', 'T')).resolves.toBeNull();
		await expect(deezerSongCover('A', 'T')).resolves.toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(1); // a real answer is memoized; only failures retry
	});
});

// ---- Phase 23, ART-01 / D-19 — deezerArtistAlbums (artist-albums list with nb_tracks) -------
// Mirrors the never-throws + own-origin + cached() + WR-03 posture of the other Deezer client
// fns: success → reshaped { title, nb_tracks, cover } array; any failure/abort/malformed → []
// (never throws), and that failure is NOT negative-cached (rejects inside the cached factory).

const ARTIST_ALBUMS = {
	data: [
		{ title: 'Discovery', nb_tracks: 14, cover: 'https://cdn-images.dzcdn.net/images/cover/a/1000x1000.jpg' },
		{ title: 'Homework', nb_tracks: 16, cover: 'https://cdn-images.dzcdn.net/images/cover/b/1000x1000.jpg' }
	]
};

describe('deezerArtistAlbums — resolve an artist album list (with nb_tracks) via the own-origin proxy', () => {
	it('fetches /api/deezer/artist-albums?q=<encoded> and returns the reshaped array', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_ALBUMS));
		vi.stubGlobal('fetch', fetchMock);

		const out = await deezerArtistAlbums('Daft Punk');
		expect(out).toEqual(ARTIST_ALBUMS.data);
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called.startsWith('/api/deezer/artist-albums?')).toBe(true);
		// Never api.deezer.com directly (CORS / no-key posture).
		expect(called).not.toContain('api.deezer.com');
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('q')).toBe('Daft Punk');
		// Each reshaped album carries nb_tracks (D-19).
		expect(out[0].nb_tracks).toBe(14);
	});

	it('encodes special chars in the name (no raw spaces / & leak)', async () => {
		const fetchMock = vi.fn(async (_url: string) => jsonResponse(ARTIST_ALBUMS));
		vi.stubGlobal('fetch', fetchMock);
		await deezerArtistAlbums('A&B Band');
		const called = String(fetchMock.mock.calls[0][0]);
		expect(called).not.toContain(' ');
		const params = new URLSearchParams(called.split('?')[1]);
		expect(params.get('q')).toBe('A&B Band');
	});

	it('returns [] on an empty name (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ARTIST_ALBUMS));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistAlbums('   ')).resolves.toEqual([]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns [] immediately on an already-aborted signal (no fetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse(ARTIST_ALBUMS));
		vi.stubGlobal('fetch', fetchMock);
		const ac = new AbortController();
		ac.abort();
		await expect(deezerArtistAlbums('Aborted Artist', ac.signal)).resolves.toEqual([]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns [] on a non-ok response (never throws)', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(ARTIST_ALBUMS, false)));
		await expect(deezerArtistAlbums('NonOk Artist')).resolves.toEqual([]);
	});

	it('returns [] (never throws) when fetch itself throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network down');
			})
		);
		await expect(deezerArtistAlbums('Throwing Artist')).resolves.toEqual([]);
	});

	it('returns [] on malformed JSON (json() throws — never throws)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					({
						ok: true,
						json: async () => {
							throw new Error('bad json');
						},
						clone() {
							return this;
						}
					}) as unknown as Response
			)
		);
		await expect(deezerArtistAlbums('Malformed Artist')).resolves.toEqual([]);
	});

	it('a SUCCESSFUL empty ({ data: [] }) result IS cached (genuine miss, no refetch)', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ data: [] }));
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistAlbums('Empty Artist')).resolves.toEqual([]);
		await expect(deezerArtistAlbums('Empty Artist')).resolves.toEqual([]);
		expect(fetchMock).toHaveBeenCalledTimes(1); // a real answer is memoized; only failures retry
	});

	it('WR-03: a failed lookup is NOT cached — the next call refetches and succeeds', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({}, false)) // first call: upstream 500 → []
			.mockResolvedValueOnce(jsonResponse(ARTIST_ALBUMS)); // second call: healthy again
		vi.stubGlobal('fetch', fetchMock);
		await expect(deezerArtistAlbums('Flaky Artist')).resolves.toEqual([]);
		await expect(deezerArtistAlbums('Flaky Artist')).resolves.toEqual(ARTIST_ALBUMS.data);
		expect(fetchMock).toHaveBeenCalledTimes(2); // second call hit the network (no pinned [])
	});
});

describe('downsizeDeezerCover — 1000x1000- → 500x500- (quick-261006-o9t)', () => {
	it('rewrites the 1000x1000- size token to 500x500-', () => {
		expect(downsizeDeezerCover(COVER)).toBe(
			'https://cdn-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg'
		);
	});

	it('rewrites artist-picture URLs too (same token shape)', () => {
		expect(downsizeDeezerCover(PIC)).toBe(
			'https://cdn-images.dzcdn.net/images/artist/def/500x500-000000-80-0-0.jpg'
		);
	});

	it('returns the URL unchanged when the 1000x1000- token is absent', () => {
		const u = 'https://cdn-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg';
		expect(downsizeDeezerCover(u)).toBe(u);
	});

	it('returns null for empty / whitespace / null / undefined', () => {
		expect(downsizeDeezerCover('')).toBeNull();
		expect(downsizeDeezerCover('   ')).toBeNull();
		expect(downsizeDeezerCover(null)).toBeNull();
		expect(downsizeDeezerCover(undefined)).toBeNull();
	});
});

describe("deezerSongCover prefer — 'xl' vs 'big' (quick-261006-o9t)", () => {
	it("default ('xl') keeps the historic 1000px URL byte-identical", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'Simple Love', artist: 'Jay Chou', album: '', cover: COVER, preview: null }] })));
		await expect(deezerSongCover('Jay Chou', 'Simple Love')).resolves.toBe(COVER);
	});

	it("'big' returns the 500px variant", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'Simple Love', artist: 'Jay Chou', album: '', cover: COVER, preview: null }] })));
		await expect(deezerSongCover('Jay Chou', 'Simple Love', undefined, 'big')).resolves.toBe(
			'https://cdn-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg'
		);
	});

	it("'big' and 'xl' do not read each other's cache entries", async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'Song', artist: 'Cache Split', album: '', cover: COVER, preview: null }] }));
		vi.stubGlobal('fetch', fetchMock);
		// Same term, different rungs → two network calls (distinct cache keys), distinct sizes.
		const xl = await deezerSongCover('Cache Split', 'Song', undefined, 'xl');
		const big = await deezerSongCover('Cache Split', 'Song', undefined, 'big');
		expect(xl).toBe(COVER);
		expect(big).toContain('500x500-');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("'big' maps a null cover to null (never throws)", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: null, artistPicture: null })));
		await expect(deezerSongCover('X', 'Y', undefined, 'big')).resolves.toBeNull();
	});
});

describe("deezerArtistCover prefer — 'xl' vs 'big' (quick-261006-o9t)", () => {
	it("'big' returns the 500px artist-picture variant", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'x', artist: 'Jay Chou', album: '', cover: COVER, preview: null }] })));
		await expect(deezerArtistCover('Jay Chou', undefined, 'big')).resolves.toBe(
			'https://cdn-images.dzcdn.net/images/artist/def/500x500-000000-80-0-0.jpg'
		);
	});

	it("default ('xl') keeps the historic 1000px URL byte-identical", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, artistPicture: PIC, results: [{ id: '1', title: 'x', artist: 'Jay Chou', album: '', cover: COVER, preview: null }] })));
		await expect(deezerArtistCover('Jay Chou')).resolves.toBe(PIC);
	});
});

// quick-261130-isrc HARVEST seam: Deezer's search hits carry `isrc`. The identity gate is
// stricter than the cover gate — same artist credit AND same version-aware title. A live cut,
// a different artist, or a hit without the field must never donate a code (absence, not a guess).
describe('deezerSongIsrc — identity-gated ISRC harvest (quick-261130-isrc)', () => {
	const hit = (title: string, artist: string, isrc: string | null) => ({ id: '1', title, artist, album: '', cover: COVER, preview: null, isrc });
	it('returns the hit ISRC for the same artist + same title', async () => {
		__clearSearchCache();
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, results: [hit('Shape of You', 'Ed Sheeran', 'GBAHS1600463')] })));
		await expect(deezerSongIsrc('Ed Sheeran', 'Shape of You')).resolves.toBe('GBAHS1600463');
	});
	it('a live cut / other artist / missing field never donates a code', async () => {
		__clearSearchCache();
		vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ cover: COVER, results: [hit('Shape of You (Live)', 'Ed Sheeran', 'GBAHS1700001'), hit('Shape of You', 'Cover Band', 'USX9P1700002'), hit('Shape of You', 'Ed Sheeran', null)] })));
		await expect(deezerSongIsrc('Ed Sheeran', 'Shape of You')).resolves.toBeNull();
	});
	it('a transport failure is null and never throws', async () => {
		__clearSearchCache();
		vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net'); }));
		await expect(deezerSongIsrc('Ed Sheeran', 'Shape of You')).resolves.toBeNull();
	});
});
