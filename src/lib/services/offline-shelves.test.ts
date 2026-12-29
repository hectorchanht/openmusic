// The Books and Fans shelves keep the last good list, so the home page is not blank offline. Also
// the two Deezer calls behind Fans and the album page: a failure is empty and is never remembered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

const h = vi.hoisted(() => ({ searchAll: vi.fn(), apiFetch: vi.fn() }));
vi.mock('$lib/services/catalog', () => ({ searchAll: h.searchAll }));
vi.mock('$lib/services/api-base', async (orig) => ({
	...(await orig<typeof import('$lib/services/api-base')>()),
	apiFetch: h.apiFetch
}));
vi.mock('$lib/services/book-chapters', () => ({ groupSeries: (list: unknown[]) => list }));

import { BOOK_GENRES, fetchBookShelf, readCachedBookShelf } from './books-shelf';
import { fetchFansChart, readCachedFansChart } from './fans-chart';
import { deezerAlbumTracks, deezerChart } from './deezer';
import { __clearSearchCache } from './ttl-cache';

const [audiobooks, drama] = BOOK_GENRES;
const series = (name: string, ...covers: (string | null)[]) => ({
	key: name,
	name,
	narrator: 'N',
	chapters: covers.map((cover) => ({ cover }))
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let mem: Map<string, string>;

beforeEach(() => {
	const s = memStorage();
	mem = s.mem;
	vi.stubGlobal('localStorage', s.storage);
	h.searchAll.mockReset();
	h.apiFetch.mockReset();
	__clearSearchCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('Books shelf', () => {
	const tile = { key: 'A', name: 'A', narrator: 'N', cover: 'c2' };

	it('searches the genre and shows each series with its first cover', async () => {
		h.searchAll.mockResolvedValue({ interleaved: [series('A', null, 'c2'), series('B')] });
		expect(await fetchBookShelf(audiobooks)).toEqual([tile, { ...tile, key: 'B', name: 'B', cover: null }]);
		expect(h.searchAll).toHaveBeenCalledWith(audiobooks.q);
	});

	it.each([
		['the search fails', () => h.searchAll.mockRejectedValue(new Error('offline'))],
		['the search finds nothing', () => h.searchAll.mockResolvedValue({ interleaved: [] })]
	])('keeps the last good shelf of that genre when %s', async (_n, breakIt) => {
		h.searchAll.mockResolvedValue({ interleaved: [series('A', 'c2')] });
		await fetchBookShelf(audiobooks);
		breakIt();
		expect(await fetchBookShelf(audiobooks)).toEqual([tile]);
		expect(await fetchBookShelf(drama)).toEqual([]);
	});

	it('ignores a damaged saved shelf, and shows a new one when storage is full', async () => {
		h.searchAll.mockResolvedValue({ interleaved: [series('A', 'c2')] });
		await fetchBookShelf(audiobooks);
		const [slot] = mem.keys();
		mem.set(slot, '{');
		expect(readCachedBookShelf('audiobooks')).toEqual([]);
		mem.set(slot, '[null,{"x":1},{"name":"ok"}]');
		expect(readCachedBookShelf('audiobooks')).toEqual([{ name: 'ok' }]);
		vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
			throw new Error('quota');
		});
		expect(await fetchBookShelf(audiobooks)).toEqual([tile]);
	});
});

describe('Fans chart', () => {
	const fans: Record<string, number | null> = { Low: 5, High: 90 };
	const online = () =>
		h.apiFetch.mockImplementation(async (path: string) => {
			if (path.includes('/chart')) return json({ tracks: [], artists: [{ name: 'Low' }, { name: 'High' }, { name: 'Known', fans: 50 }] });
			const name = decodeURIComponent(path).split('=')[1];
			return json({ id: 1, name, picture: `${name}.jpg`, fans: fans[name] });
		});

	it('asks for the counts the chart lacks, and ranks by them', async () => {
		online();
		const out = await fetchFansChart();
		expect(out.map((a) => [a.name, a.fans])).toEqual([['High', 90], ['Known', 50], ['Low', 5]]);
		expect(out[0].image).toBe('High.jpg');
		expect(h.apiFetch).toHaveBeenCalledTimes(3);
	});

	it('offline, shows the last good ranking', async () => {
		online();
		const good = await fetchFansChart();
		__clearSearchCache();
		h.apiFetch.mockRejectedValue(new TypeError('offline'));
		expect(await fetchFansChart()).toEqual(good);
	});

	it('nothing saved, or damaged, is an empty shelf', () => {
		expect(readCachedFansChart()).toEqual([]);
		mem.set('openmusic:fans-chart:v1', 'nope');
		expect(readCachedFansChart()).toEqual([]);
	});
});

describe.each([
	['deezerChart', () => deezerChart(10), { tracks: [{ title: 'T' }], artists: [] }, { tracks: [], artists: [] }, 'limit=10'],
	['deezerAlbumTracks', () => deezerAlbumTracks(7), { tracks: [{ title: 'T' }] }, [], 'id=7']
] as const)('%s', (_name, call, body, empty, query) => {
	it('a failure is empty and is asked again; an answer is kept', async () => {
		h.apiFetch.mockResolvedValueOnce(json({}, 502)).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(json(body));
		expect(await call()).toEqual(empty);
		expect(await call()).toEqual(empty);
		expect(JSON.stringify(await call())).toContain('"title":"T"');
		await call();
		expect(h.apiFetch).toHaveBeenCalledTimes(3);
		expect(h.apiFetch.mock.calls[0][0]).toContain(query);
	});
});

it('deezerAlbumTracks asks nothing for an id that is not one', async () => {
	for (const id of [0, -1, NaN]) expect(await deezerAlbumTracks(id)).toEqual([]);
	expect(h.apiFetch).not.toHaveBeenCalled();
});
