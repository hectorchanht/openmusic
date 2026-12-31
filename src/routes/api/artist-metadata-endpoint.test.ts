// coverage-261221 — artist / album / radio / related / MusicBrainz metadata routes had 0 coverage.
// They feed the artist and album pages and the up-next fallback. Shared contract: never throw, never
// pin a miss for the day-long TTL, and pick the famous exact-name artist rather than the first hit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/services/zh-convert', async (orig) => ({
	...(await orig<typeof import('$lib/services/zh-convert')>()),
	ensureFoldReady: async () => {}
}));

import { GET as artist } from './deezer/artist/+server';
import { GET as related } from './deezer/related/+server';
import { GET as radio } from './deezer/radio/+server';
import { GET as album } from './deezer/album/+server';
import { GET as mbArtist } from './musicbrainz/artist/+server';
import { GET as mbAlbums } from './musicbrainz/albums/+server';
import { GET as mbTracks } from './musicbrainz/tracks/+server';

const ORIGIN = 'https://openmusic.lol';
const MBID = 'a3cb23fc-acd3-4ce0-8f36-1e5aa6a18432';
type Handler = (event: never) => Response | Promise<Response>;

let urls: string[] = [];
let puts = 0;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
function stub(upstream: (url: string) => Response) {
	vi.stubGlobal('fetch', vi.fn(async (u: unknown) => (urls.push(String(u)), upstream(String(u)))));
}
beforeEach(() => {
	urls = [];
	puts = 0;
	vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => void puts++ } });
});
afterEach(() => vi.unstubAllGlobals());

async function call(h: unknown, qs: Record<string, string>) {
	const url = new URL(`${ORIGIN}/api/x?${new URLSearchParams(qs)}`);
	const res = await (h as Handler)({ url, request: new Request(url, { headers: { origin: ORIGIN } }) } as never);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return { status: res.status, body: (await res.json()) as any };
}

/** A namesake shell profile listed first, the real artist second. */
const hits = { data: [{ id: 1, name: 'Eason', nb_fan: 3 }, { id: 2, name: 'Eason', nb_fan: 90000 }] };
const dz = (second: () => Response) => (u: string) => (u.includes('/search/artist') ? json(hits) : second());

describe('Deezer artist-keyed routes', () => {
	it.each([
		['artist', artist, { name: 'Eason' }, '/artist/2'],
		['related', related, { artist: 'Eason' }, '/artist/2/related'],
		['radio', radio, { artist: 'Eason' }, '/artist/2/radio']
	])('%s resolves the popular exact-name artist, not the first hit', async (_n, h, qs, path) => {
		stub(dz(() => json({ id: 2, data: [] })));
		await call(h, qs);
		expect(new URL(urls[1]).pathname).toBe(path);
	});

	it.each([
		['artist', artist, { name: 'x' }, { picture: null, fans: null, albums: null }],
		['related', related, { artist: 'x' }, { artists: [] }],
		['radio', radio, { artist: 'x' }, { tracks: [] }],
		['album', album, { title: 'x' }, { cover: null, genres: [] }]
	])('%s: blank input is silent; a dead upstream is an uncached 200 empty', async (_n, h, qs, empty) => {
		stub(() => new Response('<html>', { status: 403 }));
		expect((await call(h, {})).body).toMatchObject(empty);
		expect(urls).toHaveLength(0);
		expect(await call(h, qs as Record<string, string>)).toMatchObject({ status: 200, body: empty });
		expect(puts).toBe(0);
	});

	// openmusic-lastfm-pro-required: the track list and the biography are read by these ids.
	it.each([
		['artist', artist, { name: 'Eason' }, { data: [{ id: 2, name: 'Eason', nb_fan: 9 }] }],
		['album', album, { title: 'U87', artist: 'Eason' }, { data: [{ id: 2, title: 'U87', artist: { name: 'Eason' } }] }]
	])('%s returns the Deezer id, also when the cached entry is from before it did', async (_n, h, qs, found) => {
		vi.stubGlobal('caches', { default: { match: async () => json({ fans: 1, tracks: 1 }), put: async () => void puts++ } });
		stub((u) => json(u.includes('/search/') ? found : { id: 2, name: 'Eason' }));
		expect((await call(h, qs as Record<string, string>)).body.id).toBe(2);
	});

	it('artist: a Deezer error envelope (HTTP 200, no id) is not cached as a real profile', async () => {
		stub(dz(() => json({ error: { code: 4, message: 'Quota limit exceeded' } })));
		expect((await call(artist, { name: 'Eason' })).body).toEqual({ picture: null, fans: null, albums: null });
		expect(puts).toBe(0);
	});

	it('radio: the same error envelope is not cached', async () => {
		stub(dz(() => json({ error: { code: 4, message: 'Quota limit exceeded' } })));
		expect((await call(radio, { artist: 'Eason' })).body).toEqual({ tracks: [] });
		expect(puts).toBe(0);
	});

	// KNOWN BUG (coverage-261221, reported not fixed): /api/deezer/related caches the empty list a
	// Deezer quota error produces, so one rate-limited request blanks "similar artists" for 24 h.
	// artist and radio both guard this. `it.fails` turns red once fixed: make it a plain `it` then.
	it.fails('related: the same error envelope is not cached', async () => {
		stub(dz(() => json({ error: { code: 4, message: 'Quota limit exceeded' } })));
		await call(related, { artist: 'Eason' });
		expect(puts).toBe(0);
	});

	it('radio drops rows that cannot become a name stub', async () => {
		stub(dz(() => json({ data: [{ title: 'A', artist: { name: 'B' } }, { title: 'no artist' }, { artist: { name: 'no title' } }] })));
		expect((await call(radio, { artist: 'Eason' })).body).toEqual({ tracks: [{ artist: 'B', title: 'A' }] });
		expect(puts).toBe(1);
	});

	it('album refuses a same-title album by another artist', async () => {
		stub((u) => (u.includes('/search/album') ? json({ data: [{ id: 9, title: 'U87', artist: { name: 'Someone Else' } }] }) : json({ id: 9, cover_xl: 'https://wrong' })));
		expect((await call(album, { title: 'U87', artist: 'Eason Chan' })).body.cover).toBeNull();
		expect(urls).toHaveLength(1);
	});
});

describe('MusicBrainz routes', () => {
	it.each([
		['albums', mbAlbums, 'mbid', { albums: [] }],
		['tracks', mbTracks, 'rgid', { tracks: [] }]
	])('%s: only a UUID reaches the upstream path', async (_n, h, key, empty) => {
		stub(() => json({}));
		for (const bad of ['', 'x', `${MBID}/../../x`, `${MBID}&inc=x`]) expect((await call(h, { [key]: bad })).body).toEqual(empty);
		expect(urls).toHaveLength(0);
	});

	it('artist: a low-confidence match is refused; aliases normalize with primary winning', async () => {
		const hit = (score: number) => ({
			artists: [{ id: MBID, name: '陳奕迅', score, aliases: [
				{ name: 'old', locale: 'zh_Hant' },
				{ name: '陳奕迅', locale: 'zh_Hant_HK', primary: true },
				{ name: 'Eason Chan', locale: 'en' }
			] }]
		});
		stub(() => json(hit(60)));
		expect((await call(mbArtist, { name: 'x' })).body.mbid).toBeNull();
		expect(puts).toBe(0);
		stub(() => json(hit(100)));
		expect((await call(mbArtist, { name: 'x' })).body).toMatchObject({ mbid: MBID, names: { 'zh-Hant': '陳奕迅', en: 'Eason Chan' } });
	});

	it('albums: partial dates widen, secondary type wins, art is a CAA url, junk ids drop', async () => {
		stub(() => json({ 'release-groups': [
			{ id: MBID, title: 'A', 'first-release-date': '2019', 'primary-type': 'Album', 'secondary-types': ['Compilation'] },
			{ id: 'junk', title: 'B' }
		] }));
		const { body } = await call(mbAlbums, { mbid: MBID });
		expect(body.albums).toEqual([{ id: MBID, title: 'A', releaseDate: '2019-01-01', type: 'compilation', cover: `https://coverartarchive.org/release-group/${MBID}/front-500` }]);
	});

	it('tracks: flattens discs, falls back to the caller artist, and never caches a miss', async () => {
		stub(() => json({ releases: [{ media: [{ tracks: [{ title: 'one', position: 1 }] }, { tracks: [{ recording: { title: 'two' } }] }] }] }));
		expect((await call(mbTracks, { rgid: MBID, artist: 'Z' })).body.tracks).toEqual([
			{ artist: 'Z', title: 'one', position: 1 },
			{ artist: 'Z', title: 'two', position: null }
		]);
		puts = 0;
		stub(() => json({ releases: [] }));
		await call(mbTracks, { rgid: MBID });
		expect(puts).toBe(0);
	});
});
