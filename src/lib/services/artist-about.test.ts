import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiFetch: vi.fn(), deezerArtist: vi.fn(), mbArtist: vi.fn(), enrichArtist: vi.fn() }));
vi.mock('./api-base', () => ({ apiFetch: m.apiFetch }));
vi.mock('./deezer', () => ({ deezerArtist: m.deezerArtist, deezerArtistAlbums: vi.fn() }));
vi.mock('./musicbrainz', () => ({ mbArtist: m.mbArtist, mbAlbums: vi.fn() }));
vi.mock('./lastfm', () => ({ enrichArtist: m.enrichArtist, getArtistTopAlbums: vi.fn() }));

import { artistAbout, artistProperName } from './artist-about';
import { __clearSearchCache as clearCache } from './ttl-cache';

const MBID = '86119d30-0000-4000-8000-000000000000';
const ADELE = { name: 'Adele', names: ['Adele', '愛黛兒'], tags: ['soul'], bio: 'A singer.', bioUrl: 'https://en.wikipedia.org/wiki/Adele' };
const NOTHING = { tags: [], bio: null, bioUrl: null, lastfmArt: null };
const asked = () => m.apiFetch.mock.calls.map(([u]) => u as string);

beforeEach(() => {
	clearCache();
	m.apiFetch.mockReset().mockImplementation(async () => new Response(JSON.stringify(ADELE)));
	m.deezerArtist.mockReset().mockResolvedValue({ id: 75798, name: 'Adele' });
	m.mbArtist.mockReset().mockResolvedValue({ mbid: null, name: null, country: null, names: {} });
	m.enrichArtist.mockReset().mockResolvedValue(NOTHING);
});

describe('artistAbout', () => {
	it('reads the biography by the Deezer id, without Last.fm', async () => {
		expect(await artistAbout('Adele', 'en')).toMatchObject({ bio: 'A singer.', tags: ['soul'] });
		expect(asked()).toEqual(['/api/artist-about?deezer=75798&lang=en']);
		expect(m.enrichArtist).not.toHaveBeenCalled();
	});
	it('uses the MusicBrainz identity first for a CJK name, in either script', async () => {
		m.mbArtist.mockResolvedValue({ mbid: MBID, name: '陳奕迅', country: 'HK', names: {} });
		await artistAbout('陈奕迅', 'zh-Hans');
		expect(asked()).toEqual([`/api/artist-about?mbid=${MBID}&lang=zh-Hans`]);
	});
	it('never shows the biography of an artist with another name', async () => {
		m.deezerArtist.mockResolvedValue({ id: 1, name: 'Adele' });
		expect(await artistAbout('Queen', 'en')).toEqual(NOTHING);
	});
	it('finds a CJK artist Deezer files under a romanised name when MusicBrainz is down', async () => {
		m.deezerArtist.mockResolvedValue({ id: 78489662, name: 'Fujii Kaze' });
		m.apiFetch.mockResolvedValue(new Response(JSON.stringify({ ...ADELE, names: ['Fujii Kaze', '藤井風'] })));
		expect((await artistAbout('藤井 風', 'ja')).bio).toBe('A singer.');
	});
	it('a failed request falls through to Last.fm and is not remembered', async () => {
		m.apiFetch.mockRejectedValueOnce(new Error('timeout'));
		expect(await artistAbout('Adele', 'en')).toEqual(NOTHING);
		expect((await artistAbout('Adele', 'en')).bio).toBe('A singer.');
	});
	it('gives the proper name for the hyphen question', async () => {
		m.deezerArtist.mockResolvedValue({ id: 1309, name: 'JAY Z' });
		m.apiFetch.mockResolvedValue(new Response(JSON.stringify({ name: 'Jay-Z' })));
		expect(await artistProperName('Jay-Z', 'en')).toBe('Jay-Z');
	});
});
