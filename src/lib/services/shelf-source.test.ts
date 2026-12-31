import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countrySongs, tagSongs } from './shelf-source';
import { COUNTRY_REGION, DISCOVERY_COUNTRIES, DISCOVERY_TAGS, TAG_CHART } from './home-layout';
import { __clearSearchCache } from './ttl-cache';
import { __resetGovernor } from './api-base';

// 2026-12-31: Last.fm refuses every read (error 33, Pro required), so its lists are always empty.
const rows = (n: number, tag = 's') =>
	Array.from({ length: n }, (_, i) => ({ artist: `${tag} artist ${i}`, title: `${tag} song ${i}`, image: null, mbid: null }));
let calls: string[] = [];
function stub(reply: (url: string) => unknown) {
	calls = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string) => {
		calls.push(String(url));
		return Response.json(reply(String(url)));
	}));
}
const reset = () => {
	vi.unstubAllGlobals();
	__clearSearchCache();
	__resetGovernor();
};
beforeEach(reset);
afterEach(reset);

describe('tag and country shelves do not depend on Last.fm', () => {
	it('a country shelf fills from the Apple chart, with no Last.fm call', async () => {
		stub((u) => (u.includes('/api/charts?src=apple') ? { items: rows(50) } : { items: [] }));
		expect(await countrySongs('Hong Kong', 24)).toHaveLength(24);
		expect(calls).toEqual(['/api/charts?src=apple&kind=songs&cc=hk']);
	});

	it('a tag shelf fills from its genre chart, with no Last.fm call', async () => {
		stub((u) => (u.includes('/api/deezer/chart') ? { tracks: rows(50) } : { items: [] }));
		expect(await tagSongs('jazz', 24)).toHaveLength(24);
		expect(calls).toEqual(['/api/deezer/chart?genre=129&limit=50']);
	});

	it('YouTube covers a country whose Apple chart is empty', async () => {
		stub((u) => ({ items: u.includes('src=yt') ? rows(30, 'yt') : [] }));
		expect((await countrySongs('Japan', 5))[0].artist).toBe('yt artist 0');
	});

	it('Last.fm is still asked when no chart covers the tag, the country, or the chart is down', async () => {
		stub((u) => (u.includes('/api/lastfm/') ? { items: rows(3, 'lf') } : { items: [], tracks: [] }));
		for (const got of [await tagSongs('lo-fi'), await tagSongs('constructor'), await countrySongs('China'), await tagSongs('rock')])
			expect(got[0].artist).toBe('lf artist 0');
	});

	it('Randomize pages move through the chart and wrap past its end', async () => {
		stub(() => ({ items: rows(50) }));
		const first = (p: number) => countrySongs('Taiwan', 24, p).then((r) => r[0].title);
		expect([await first(1), await first(2), await first(3), await first(4)]).toEqual(['s song 0', 's song 24', 's song 48', 's song 0']);
	});

	it('a song listed twice shows once (rows are keyed by artist + title)', async () => {
		stub(() => ({ items: [...rows(2), ...rows(2)] }));
		expect(await countrySongs('Taiwan')).toHaveLength(2);
	});

	it('every pool entry has a chart except the ones known to have none', () => {
		expect(DISCOVERY_TAGS.filter((t) => !TAG_CHART[t])).toEqual(['lo-fi', 'workout']);
		expect(DISCOVERY_COUNTRIES.filter((c) => !COUNTRY_REGION[c])).toEqual(['China']);
	});
});
