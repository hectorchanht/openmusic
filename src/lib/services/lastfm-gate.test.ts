// After Last.fm refuses the key once, the client must stop calling every Last.fm route.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/api-base', () => ({ apiFetch, apiUrl: (p: string) => p }));

import { enrichArtist, getArtistTopAlbums, getTagTopTracks } from './lastfm';
import { fetchSimilarTracks, getSimilarArtists } from './similar';
import { resetLastfmGate } from './lastfm-gate';
import { __clearSearchCache as clearCache } from './ttl-cache';
import { refusedFlag } from '$lib/proxy/lastfm-refused';

const lastfmCalls = () => apiFetch.mock.calls.filter(([u]) => /\/api\/(lastfm|similar)/.test(u)).length;
const answer = (body: unknown) => apiFetch.mockImplementation(async () => new Response(JSON.stringify(body)));

beforeEach(() => {
	resetLastfmGate();
	clearCache();
	apiFetch.mockReset();
});
afterEach(() => vi.useRealTimers());

it('one refusal stops every Last.fm route, and an hour later it is tried again', async () => {
	vi.useFakeTimers();
	answer({ refused: true });
	await enrichArtist('Adele');
	expect(lastfmCalls()).toBe(1);
	await enrichArtist('Queen');
	await getArtistTopAlbums('Queen');
	await getTagTopTracks('lo-fi');
	await fetchSimilarTracks('Queen', 'Bohemian Rhapsody');
	await getSimilarArtists('Queen');
	expect(lastfmCalls()).toBe(1);
	vi.advanceTimersByTime(61 * 60 * 1000);
	answer({ bio: 'back', tags: [] });
	expect((await enrichArtist('Queen')).bio).toBe('back');
});

it('similar artists still come from Deezer while Last.fm is refused', async () => {
	answer({ refused: true });
	await enrichArtist('Adele');
	answer({ artists: ['Sam Smith'] });
	expect(await getSimilarArtists('Adele')).toEqual(['Sam Smith']);
	expect(apiFetch.mock.calls.at(-1)![0]).toContain('/api/deezer/related');
});

it('a plain empty answer does not stop the next call', async () => {
	answer({ tags: [] });
	await enrichArtist('Adele');
	await enrichArtist('Queen');
	expect(lastfmCalls()).toBe(2);
});

it('only a refused key counts, not a miss or a rate limit', () => {
	expect([10, 26, 33].map(refusedFlag)).toEqual(Array(3).fill({ refused: true }));
	expect([6, 29, undefined].map(refusedFlag)).toEqual([{}, {}, {}]);
});
