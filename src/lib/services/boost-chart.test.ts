// boost-chart — seed honesty + canonical play fold (openmusic-boost-chart, DECISION 2026-11-21 03:54).
import { describe, expect, it } from 'vitest';
import { composeChart, waveDays, type PlayBucket } from './boost-chart';
import { WAVE_DAYS, boostKey, type LedgerRow } from './boost-ledger';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const days = waveDays(NOW);
const today = days[days.length - 1];

const ledgerRow = (artist: string, title: string, boosts: number): LedgerRow => {
	const wave = new Array(WAVE_DAYS).fill(0);
	wave[WAVE_DAYS - 1] = boosts;
	return { key: boostKey(artist, title), title, artist, boosts, wave };
};

describe('composeChart', () => {
	it('with no boosts at all the chart is still alive — seeded from plays, labelled as play data', () => {
		const plays: PlayBucket[] = [
			{ artist: 'A', title: 'One', day: today, n: 50 },
			{ artist: 'B', title: 'Two', day: today, n: 80 }
		];
		const c = composeChart([], plays, NOW);
		expect(c.rows.map((r) => [r.rank, r.title, r.layer, r.boosts, r.plays])).toEqual([
			[1, 'Two', 'play', 0, 80],
			[2, 'One', 'play', 0, 50]
		]);
	});

	it('every boosted song ranks above every seed row, whatever the play counts', () => {
		const c = composeChart([ledgerRow('A', 'Tiny', 1)], [{ artist: 'B', title: 'Huge', day: today, n: 99999 }], NOW);
		expect(c.rows.map((r) => [r.title, r.layer])).toEqual([
			['Tiny', 'boost'],
			['Huge', 'play']
		]);
	});

	it('boosted rows rank by boosts; a boosted song never ALSO appears as a seed row', () => {
		const plays: PlayBucket[] = [{ artist: 'A', title: 'Hit', day: today, n: 500 }];
		const c = composeChart([ledgerRow('A', 'Hit', 2), ledgerRow('B', 'Rise', 5)], plays, NOW);
		expect(c.rows.map((r) => r.title)).toEqual(['Rise', 'Hit']);
		expect(c.rows.find((r) => r.title === 'Hit')?.plays).toBe(500);
	});

	it('play counters of provider variants fold onto ONE canonical seed row', () => {
		const plays: PlayBucket[] = [
			{ artist: 'Taylor Swift', title: 'Love Story', day: today, n: 3 },
			{ artist: 'taylor swift', title: 'Love Story!', day: today, n: 4 },
			{ artist: 'Taylor Swift', title: 'Love Story', day: days[0], n: 10 }
		];
		const c = composeChart([], plays, NOW);
		expect(c.rows).toHaveLength(1);
		// window plays = last 7 days only; the wave still carries the older day
		expect(c.rows[0].plays).toBe(7);
		expect(c.rows[0].wave[0]).toBe(10);
	});

	it('play buckets outside the wave window and orphan keys are ignored', () => {
		const c = composeChart([], [
			{ artist: 'A', title: 'Old', day: '2020-01-01', n: 9 },
			{ artist: '', title: 'NoArtist', day: today, n: 9 }
		], NOW);
		expect(c.rows).toEqual([]);
	});

	it('the limit caps the list and ranks are 1..n', () => {
		const plays: PlayBucket[] = Array.from({ length: 30 }, (_, i) => ({ artist: 'A', title: 'S' + i, day: today, n: i + 1 }));
		const c = composeChart([], plays, NOW, 10);
		expect(c.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	});
});
