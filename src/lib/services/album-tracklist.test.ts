// The album page's track list by artist + title. The transport is faked; the identity gate is real.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
	deezerAlbum: vi.fn(),
	deezerAlbumTracks: vi.fn(),
	getAlbumTracklist: vi.fn(),
	memoFetch: vi.fn()
}));
vi.mock('./deezer', () => ({ deezerAlbum: m.deezerAlbum, deezerAlbumTracks: m.deezerAlbumTracks }));
vi.mock('./lastfm', () => ({ getAlbumTracklist: m.getAlbumTracklist }));
vi.mock('./fetch-cache', () => ({ memoFetch: m.memoFetch }));

import { albumTracklistByName } from './album-tracklist';
import { __clearSearchCache as clearCache } from './ttl-cache';

const album = (collectionId: number, collectionName: string, artistName: string) => ({
	wrapperType: 'collection', collectionId, collectionName, artistName
});
const song = (trackName: string, artistName: string) => ({ wrapperType: 'track', kind: 'song', trackName, artistName });

/** iTunes by store: search answers `albums`, lookup answers the songs of the asked id. */
function itunes(stores: Record<string, { albums: unknown[]; songs?: Record<string, unknown[]> }>) {
	m.memoFetch.mockImplementation(async (u: string) => {
		const url = new URL(u);
		const store = stores[url.searchParams.get('country') ?? ''];
		const results = url.pathname === '/lookup' ? store?.songs?.[url.searchParams.get('id')!] : store?.albums;
		return new Response(JSON.stringify({ results: results ?? [] }));
	});
}

beforeEach(() => {
	clearCache();
	m.deezerAlbum.mockReset().mockResolvedValue(null);
	m.deezerAlbumTracks.mockReset().mockResolvedValue([]);
	m.getAlbumTracklist.mockReset().mockResolvedValue([]);
	itunes({});
});

describe('albumTracklistByName', () => {
	it('reads the Deezer list by the id the album search found, and asks nobody else', async () => {
		m.deezerAlbum.mockResolvedValue({ id: 7 });
		m.deezerAlbumTracks.mockResolvedValue([{ artist: 'Coldplay', title: 'Yellow', position: 5 }]);
		expect(await albumTracklistByName('Parachutes', 'Coldplay')).toEqual([{ artist: 'Coldplay', title: 'Yellow' }]);
		expect(m.deezerAlbumTracks).toHaveBeenCalledWith(7);
		expect(m.memoFetch).not.toHaveBeenCalled();
		expect(m.getAlbumTracklist).not.toHaveBeenCalled();
	});

	it('falls to iTunes, skips another artist and a longer title, and keeps the order', async () => {
		itunes({
			TW: {
				albums: [album(1, '依然范特西', '周杰倫'), album(2, '范特西', '別人'), album(3, '范特西 (Live)', '周杰倫'), album(4, '范特西', '周杰倫')],
				songs: { 4: [album(4, '范特西', '周杰倫'), song('愛在西元前', '周杰倫'), song('爸我回來了', '周杰倫')] }
			}
		});
		expect((await albumTracklistByName('范特西', '周杰倫')).map((t) => t.title)).toEqual(['愛在西元前', '爸我回來了']);
	});

	it('asks the Japanese store when the first store does not sell the album', async () => {
		itunes({ JP: { albums: [album(9, 'AMENITY', 'Snow Man')], songs: { 9: [song('One', 'Snow Man')] } } });
		expect(await albumTracklistByName('AMENITY', 'Snow Man')).toEqual([{ artist: 'Snow Man', title: 'One' }]);
	});

	it('never shows another album: no gate-passing hit → Last.fm → empty', async () => {
		itunes({ US: { albums: [album(1, 'Something Else', 'Adele')], songs: { 1: [song('X', 'Adele')] } } });
		expect(await albumTracklistByName('25', 'Adele')).toEqual([]);
		expect(m.getAlbumTracklist).toHaveBeenCalledWith('25', 'Adele');
	});

	it('never throws, and a failed store is asked again next time', async () => {
		m.memoFetch.mockRejectedValue(new Error('403'));
		expect(await albumTracklistByName('25', 'Adele')).toEqual([]);
		itunes({ US: { albums: [album(1, '25', 'Adele')], songs: { 1: [song('Hello', 'Adele')] } } });
		expect(await albumTracklistByName('25', 'Adele')).toHaveLength(1);
	});
});
