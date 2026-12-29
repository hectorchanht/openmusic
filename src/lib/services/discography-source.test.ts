// Which source fills an artist's albums (coverage-261228b, T9). Both artist pages depend on it.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	mbArtist: vi.fn(),
	mbAlbums: vi.fn(),
	deezerArtistAlbums: vi.fn(),
	getArtistTopAlbums: vi.fn()
}));
vi.mock('$lib/services/musicbrainz', () => ({ mbArtist: api.mbArtist, mbAlbums: api.mbAlbums }));
vi.mock('$lib/services/deezer', () => ({ deezerArtistAlbums: api.deezerArtistAlbums }));
vi.mock('$lib/services/lastfm', () => ({ getArtistTopAlbums: api.getArtistTopAlbums }));

import { isCjkName, isStubAlbumName, loadDiscography } from './discography-source';

const identity = { mbid: 'mb-1', name: '陳奕迅', country: 'HK', names: { en: 'Eason Chan' } };
const mb = (title: string, releaseDate: string | null) => ({ id: `rg-${title}`, title, releaseDate, type: 'album', cover: null });
const dz = (title: string, release_date: string | null) => ({ id: 7, title, release_date, record_type: 'ep', cover: 'https://c/x.jpg' });
const lf = (name: string) => ({ name, artist: 'a', image: null });
const names = (load: { entries: { name: string }[] }) => load.entries.map((e) => e.name);

beforeEach(() => {
	vi.resetAllMocks();
	api.mbArtist.mockResolvedValue(identity);
	api.mbAlbums.mockResolvedValue([]);
	api.deezerArtistAlbums.mockResolvedValue([]);
	api.getArtistTopAlbums.mockResolvedValue([]);
});

describe('loadDiscography', () => {
	it('a Chinese name uses MusicBrainz, newest first, and Deezer is not asked', async () => {
		api.mbAlbums.mockResolvedValue([mb('old', '1997-01-01'), mb('undated', null), mb('new', '2023-05-01')]);
		const load = await loadDiscography(' 陳奕迅 ');
		expect(names(load)).toEqual(['new', 'old', 'undated']);
		expect(load).toMatchObject({ source: 'musicbrainz', mbid: 'mb-1', names: { en: 'Eason Chan' }, canonicalName: '陳奕迅' });
		expect(load.entries[0]).toMatchObject({ id: null, mbid: 'rg-new', type: 'album' });
		expect(api.mbArtist).toHaveBeenCalledWith('陳奕迅');
		expect(api.deezerArtistAlbums).not.toHaveBeenCalled();
	});

	it('a Western name never spends the MusicBrainz budget', async () => {
		api.deezerArtistAlbums.mockResolvedValue([dz('Parachutes', '2000-07-10')]);
		const load = await loadDiscography('Coldplay');
		expect(load).toMatchObject({ source: 'deezer', mbid: null });
		expect(load.entries[0]).toMatchObject({ id: 7, mbid: null, releaseDate: '2000-07-10', type: 'ep' });
		expect(api.mbArtist).not.toHaveBeenCalled();
	});

	it('known to MusicBrainz without albums: Deezer albums, MusicBrainz identity', async () => {
		api.deezerArtistAlbums.mockResolvedValue([dz('U87', '2005-06-07')]);
		expect(await loadDiscography('陳奕迅')).toMatchObject({ source: 'deezer', mbid: 'mb-1', canonicalName: '陳奕迅' });
	});

	it.each([
		['throws', () => api.mbArtist.mockRejectedValue(new Error('503'))],
		['does not know the artist', () => api.mbArtist.mockResolvedValue({ ...identity, mbid: null })]
	])('MusicBrainz %s → Deezer, with no identity claimed', async (_name, arrange) => {
		arrange();
		api.deezerArtistAlbums.mockResolvedValue([dz('U87', '2005-06-07')]);
		expect(await loadDiscography('陳奕迅')).toMatchObject({ source: 'deezer', mbid: null, canonicalName: null });
	});

	it('Last.fm is the last resort and keeps its popularity order', async () => {
		api.deezerArtistAlbums.mockRejectedValue(new Error('down'));
		api.getArtistTopAlbums.mockResolvedValue([lf('Popular'), lf('(null)'), lf('Less popular')]);
		const load = await loadDiscography('Coldplay');
		expect(load.source).toBe('lastfm');
		expect(names(load)).toEqual(['Popular', 'Less popular']);
	});

	it('a source holding only stub names counts as empty', async () => {
		api.deezerArtistAlbums.mockResolvedValue([dz('Unknown Album', null)]);
		api.getArtistTopAlbums.mockResolvedValue([lf('Real')]);
		expect(await loadDiscography('Coldplay')).toMatchObject({ source: 'lastfm' });
	});

	it('every source down → empty, not a throw (a throw leaves the skeleton up)', async () => {
		Object.values(api).forEach((fn) => fn.mockRejectedValue(new Error('down')));
		expect(await loadDiscography('陳奕迅')).toMatchObject({ entries: [], source: 'none' });
	});

	it('a blank name asks nobody', async () => {
		expect((await loadDiscography('  ')).source).toBe('none');
		Object.values(api).forEach((fn) => expect(fn).not.toHaveBeenCalled());
	});
});

it.each(['', '  ', null, undefined, '(null)', 'NULL', 'undefined', 'Unknown', ' unknown album '])('stub album name: %j', (raw) => {
	expect(isStubAlbumName(raw)).toBe(true);
});
it('a real title containing "unknown" stays', () => {
	expect(isStubAlbumName('Unknown Pleasures')).toBe(false);
});
it.each([
	['周杰倫', true],
	['宇多田ヒカル', true],
	['아이유', true],
	['Björk', false]
])('isCjkName(%s) → %s', (name, expected) => {
	expect(isCjkName(name)).toBe(expected);
});
