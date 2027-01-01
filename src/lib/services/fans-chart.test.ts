// quick-261214-fans: Fans chart ranking invariants.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

const dz = vi.hoisted(() => ({ deezerChart: vi.fn(), deezerArtist: vi.fn() }));
vi.mock('$lib/services/deezer', async (original) => ({ ...(await original<object>()), ...dz }));
import { rankByFans, formatFans, fetchFansChart, readCachedFansChart } from './fans-chart';

describe('rankByFans', () => {
	it('sorts by fan count desc, unknown counts last in chart order', () => {
		const out = rankByFans([
			{ name: 'B', image: null, mbid: null, fans: 100 },
			{ name: 'A', image: null, mbid: null, fans: 24_068_325 },
			{ name: 'C', image: null, mbid: null, fans: null },
			{ name: 'D', image: null, mbid: null, fans: 18_367_520 }
		]);
		expect(out.map((a) => a.name)).toEqual(['A', 'D', 'B', 'C']);
	});
	it('dedupes by name keeping the highest fan count', () => {
		const out = rankByFans([
			{ name: 'Drake', image: null, mbid: null, fans: 111 },
			{ name: 'drake', image: 'https://x/y.jpg', mbid: null, fans: 24_068_325 }
		]);
		expect(out).toHaveLength(1);
		expect(out[0].fans).toBe(24_068_325);
	});
	it('formatFans compacts counts', () => {
		expect(formatFans(24_068_325)).toBe('24.1M');
		expect(formatFans(128_000)).toBe('128K');
		expect(formatFans(913)).toBe('913');
		expect(formatFans(null)).toBe('');
	});
});

// (coverage-270101)
describe('fetchFansChart', () => {
	const artist = (name: string) => ({ name, image: null, mbid: null, fans: null });
	beforeEach(() => {
		vi.stubGlobal('localStorage', memStorage().storage);
		dz.deezerChart.mockReset().mockResolvedValue({ tracks: [], artists: [artist('Small'), artist('Big'), artist('Lost')] });
		dz.deezerArtist.mockReset().mockImplementation(async (name: string) =>
			name === 'Lost' ? null : { fans: name === 'Big' ? 900 : 5, picture: `https://x/${name}.jpg` }
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	it('ranks by the count each artist page gives, with its picture', async () => {
		expect(await fetchFansChart()).toEqual([
			{ name: 'Big', image: 'https://x/Big.jpg', fans: 900 },
			{ name: 'Small', image: 'https://x/Small.jpg', fans: 5 },
			{ name: 'Lost', image: null, fans: null }
		]);
	});

	it('with no network shows the last ranking', async () => {
		const good = await fetchFansChart();
		dz.deezerChart.mockResolvedValue({ tracks: [], artists: [] });
		expect(await fetchFansChart()).toEqual(good);
	});

	it.each(['{broken', '{"a":1}', '[null,{"fans":1}]'])('a damaged copy (%s) reads as empty', (raw) => {
		localStorage.setItem('openmusic:fans-chart:v1', raw);
		expect(readCachedFansChart()).toEqual([]);
	});
});
