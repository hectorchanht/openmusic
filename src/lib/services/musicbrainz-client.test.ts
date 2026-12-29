import { beforeEach, describe, expect, it, vi } from 'vitest';

// The three MusicBrainz client calls. They cache for 24 h, so the contract that matters is that a
// failure returns the empty value AND is asked again next time.

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/services/api-base', () => ({ apiFetch }));

import { mbAlbums, mbArtist, mbTracks } from './musicbrainz';
import { __clearSearchCache } from './ttl-cache';

const NONE = { mbid: null, name: null, country: null, names: {} };
const jay = { mbid: 'm1', name: '周杰倫', country: 'TW', names: { en: 'Jay Chou' } };
const album = { id: 'r1', title: '范特西', releaseDate: null, type: 'Album', cover: null };
const row = { artist: '周杰倫', title: '雙截棍', position: 1 };

const calls = [
	{ name: 'mbArtist', run: (s?: AbortSignal) => mbArtist(' 周杰倫 ', s), body: jay, value: jay, empty: NONE, query: { name: '周杰倫' } },
	{ name: 'mbAlbums', run: (s?: AbortSignal) => mbAlbums('m1', s), body: { albums: [album] }, value: [album], empty: [], query: { mbid: 'm1' } },
	{ name: 'mbTracks', run: (s?: AbortSignal) => mbTracks('r1', '周杰倫', s), body: { tracks: [row] }, value: [row], empty: [], query: { rgid: 'r1', artist: '周杰倫' } }
];

beforeEach(() => {
	apiFetch.mockReset();
	__clearSearchCache();
});

describe.each(calls)('$name', ({ run, body, value, empty, query }) => {
	it('asks once, then answers from cache', async () => {
		apiFetch.mockImplementation(async () => new Response(JSON.stringify(body)));
		expect(await run()).toEqual(value);
		expect(await run()).toEqual(value);
		expect(apiFetch).toHaveBeenCalledTimes(1);
		const url = new URL(apiFetch.mock.calls[0][0], 'https://x');
		expect(Object.fromEntries(url.searchParams)).toEqual(query);
	});

	it.each([
		['a 503', async () => new Response('', { status: 503 })],
		['a network error', async () => Promise.reject(new TypeError('offline'))],
		['a body that is not JSON', async () => new Response('<html>')]
	])('%s gives the empty value and is retried', async (_name, bad) => {
		apiFetch.mockImplementationOnce(bad);
		expect(await run()).toEqual(empty);
		apiFetch.mockImplementation(async () => new Response(JSON.stringify(body)));
		expect(await run()).toEqual(value);
	});

	it('a cancelled caller sends nothing', async () => {
		expect(await run(AbortSignal.abort())).toEqual(empty);
		expect(apiFetch).not.toHaveBeenCalled();
	});
});

it('a blank name or id sends nothing', async () => {
	expect(await mbArtist('  ')).toEqual(NONE);
	expect(await mbAlbums('')).toEqual([]);
	expect(await mbTracks('')).toEqual([]);
	expect(apiFetch).not.toHaveBeenCalled();
});
