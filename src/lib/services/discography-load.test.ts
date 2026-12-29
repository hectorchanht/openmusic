import { describe, it, expect, vi, beforeEach } from 'vitest';

// Artist discography source order + pack resolution — coverage burn 2026-12-21b.

const m = vi.hoisted(() => ({
	deezerArtistAlbums: vi.fn(),
	deezerAlbumTracks: vi.fn(),
	getArtistTopAlbums: vi.fn(),
	getAlbumTracklist: vi.fn(),
	mbArtist: vi.fn(),
	mbAlbums: vi.fn(),
	mbTracks: vi.fn(),
	resolveStub: vi.fn()
}));
vi.mock('$lib/services/deezer', () => ({
	deezerArtistAlbums: m.deezerArtistAlbums,
	deezerAlbumTracks: m.deezerAlbumTracks
}));
vi.mock('$lib/services/lastfm', () => ({
	getArtistTopAlbums: m.getArtistTopAlbums,
	getAlbumTracklist: m.getAlbumTracklist
}));
vi.mock('$lib/services/musicbrainz', () => ({ mbArtist: m.mbArtist, mbAlbums: m.mbAlbums, mbTracks: m.mbTracks }));
vi.mock('$lib/services/discovery', () => ({ resolveStub: m.resolveStub }));

import { loadDiscography } from './discography-source';
import { fetchAlbumTracklist, resolvePackTracks } from './discography-pack';
import type { DiscographyEntry } from './discography';

const dzAlbum = (title: string, release_date: string) => ({ id: 1, title, cover: null, release_date, record_type: 'album' });
const mbAlbum = (title: string, releaseDate: string) => ({ id: 'mb', title, cover: null, releaseDate, type: 'album' });

beforeEach(() => {
	for (const f of Object.values(m)) f.mockReset().mockResolvedValue([]);
	m.mbArtist.mockResolvedValue(null);
});

describe('loadDiscography', () => {
	it('a CJK artist loads from MusicBrainz, newest first, stubs dropped', async () => {
		m.mbArtist.mockResolvedValue({ mbid: 'id', name: '陳奕迅', names: { en: 'Eason Chan' } });
		m.mbAlbums.mockResolvedValue([mbAlbum('舊', '2001-01-01'), mbAlbum('(null)', '2030-01-01'), mbAlbum('新', '2020-01-01')]);
		const r = await loadDiscography(' 陳奕迅 ');
		expect(r).toMatchObject({ source: 'musicbrainz', mbid: 'id', names: { en: 'Eason Chan' } });
		expect(r.entries.map((e) => e.name)).toEqual(['新', '舊']);
		expect(m.deezerArtistAlbums).not.toHaveBeenCalled();
	});

	it('identity without releases keeps the names and takes Deezer albums', async () => {
		m.mbArtist.mockResolvedValue({ mbid: 'id', name: '陳奕迅', names: { en: 'Eason Chan' } });
		m.deezerArtistAlbums.mockResolvedValue([dzAlbum('U87', '2005-06-07')]);
		expect(await loadDiscography('陳奕迅')).toMatchObject({ source: 'deezer', mbid: 'id', canonicalName: '陳奕迅' });
	});

	it('a Western artist never spends the MusicBrainz budget', async () => {
		m.deezerArtistAlbums.mockResolvedValue([dzAlbum('Parachutes', '2000-07-10')]);
		expect(await loadDiscography('Coldplay')).toMatchObject({ source: 'deezer', mbid: null });
		expect(m.mbArtist).not.toHaveBeenCalled();
	});

	it('Deezer down → Last.fm in its own order; everything down → an empty load', async () => {
		m.mbArtist.mockRejectedValue(new Error('down'));
		m.deezerArtistAlbums.mockRejectedValue(new Error('down'));
		m.getArtistTopAlbums.mockResolvedValue([{ name: 'B', image: null }, { name: 'undefined' }, { name: 'A', image: null }]);
		const r = await loadDiscography('陳奕迅');
		expect(r.source).toBe('lastfm');
		expect(r.entries.map((e) => e.name)).toEqual(['B', 'A']);
		m.getArtistTopAlbums.mockRejectedValue(new Error('down'));
		expect(await loadDiscography('陳奕迅')).toMatchObject({ source: 'none', entries: [] });
	});
});

describe('fetchAlbumTracklist', () => {
	const album = { id: 9, mbid: 'mb', name: 'X', image: null, releaseDate: null, type: null } as DiscographyEntry;
	const row = (title: string) => ({ artist: 'A', title, position: 1 });

	it('walks MusicBrainz → Deezer → Last.fm, stopping at the first with tracks', async () => {
		m.getAlbumTracklist.mockResolvedValue([{ artist: 'A', title: 'lf' }]);
		expect(await fetchAlbumTracklist(album, 'A')).toEqual([{ artist: 'A', title: 'lf' }]);
		m.deezerAlbumTracks.mockResolvedValue([row('dz')]);
		expect(await fetchAlbumTracklist(album, 'A')).toEqual([{ artist: 'A', title: 'dz' }]);
		m.mbTracks.mockResolvedValue([row('mb')]);
		expect(await fetchAlbumTracklist(album, 'A')).toEqual([{ artist: 'A', title: 'mb' }]);
		expect(m.getAlbumTracklist).toHaveBeenCalledTimes(1);
	});
});

describe('resolvePackTracks', () => {
	it('keeps album order, skips misses and throws, and runs at most four at once', async () => {
		let live = 0;
		let peak = 0;
		m.resolveStub.mockImplementation(async (_artist: string, title: string) => {
			peak = Math.max(peak, ++live);
			await new Promise((r) => setTimeout(r, title === '0' ? 20 : 1));
			live--;
			if (title === '3') throw new Error('x');
			return title === '5' ? null : { title };
		});
		const progress: number[] = [];
		const stubs = Array.from({ length: 10 }, (_, i) => ({ artist: 'A', title: String(i) }));
		const out = await resolvePackTracks(stubs, (done) => progress.push(done));
		expect(out.map((t) => t.title)).toEqual(['0', '1', '2', '4', '6', '7', '8', '9']);
		expect(peak).toBe(4);
		expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	});
});
