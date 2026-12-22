// quick-261214-fans: Fans chart ranking invariants.
import { describe, expect, it } from 'vitest';
import { rankByFans, formatFans } from './fans-chart';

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
