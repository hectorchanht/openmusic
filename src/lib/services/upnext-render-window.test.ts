import { describe, it, expect } from 'vitest';
import {
	firstPaintWindow,
	growWindow,
	effectiveWindow,
	UPNEXT_FIRST_PAINT_ROWS as F,
	UPNEXT_BATCH_ROWS as B
} from './upnext-render-window';

// openmusic-upnext-open-lag-2026-11-23 — the Up Next progressive render window (pure math).
describe('upnext-render-window', () => {
	it('first paint = the playing row + the rows after it, bounded', () => {
		expect(firstPaintWindow(200, 100)).toEqual({ lo: 100, hi: 100 + F });
		expect(firstPaintWindow(200, 190)).toEqual({ lo: 190, hi: 200 });
		expect(firstPaintWindow(10, 3)).toEqual({ lo: 3, hi: 10 });
	});

	it('no playing row in the list starts from the top', () => {
		expect(firstPaintWindow(200, -1)).toEqual({ lo: 0, hi: F });
		expect(firstPaintWindow(0, -1)).toEqual({ lo: 0, hi: 0 });
	});

	it('grows downward to the end first, then upward to the top, then completes', () => {
		let w = firstPaintWindow(200, 100);
		const seen = [w];
		for (let n; (n = growWindow(w, 200)); w = n) seen.push(n);
		expect(w).toEqual({ lo: 0, hi: 200 });
		// downward phase never moves lo; upward phase never moves hi off the end
		const firstUp = seen.findIndex((s) => s.lo < 100);
		expect(seen.slice(0, firstUp).every((s) => s.lo === 100)).toBe(true);
		expect(seen.slice(firstUp).every((s) => s.hi === 200)).toBe(true);
		// every step adds at most one batch
		for (let i = 1; i < seen.length; i++) {
			const added = seen[i].hi - seen[i].lo - (seen[i - 1].hi - seen[i - 1].lo);
			expect(added).toBeGreaterThan(0);
			expect(added).toBeLessThanOrEqual(B);
		}
		expect(growWindow({ lo: 0, hi: 200 }, 200)).toBeNull();
	});

	it('effective window clamps to the list and falls back to the whole list when the playing row escapes', () => {
		expect(effectiveWindow({ lo: 100, hi: 124 }, 200, 100, false)).toEqual({ lo: 100, hi: 124 });
		expect(effectiveWindow({ lo: 100, hi: 124 }, 110, 100, false)).toEqual({ lo: 100, hi: 110 });
		expect(effectiveWindow({ lo: 100, hi: 124 }, 200, 130, false)).toEqual({ lo: 0, hi: 200 });
		expect(effectiveWindow({ lo: 100, hi: 124 }, 200, 99, false)).toEqual({ lo: 0, hi: 200 });
		expect(effectiveWindow({ lo: 100, hi: 124 }, 200, 100, true)).toEqual({ lo: 0, hi: 200 });
		// playing row absent (fresh play before the weave) keeps the window
		expect(effectiveWindow({ lo: 0, hi: 24 }, 200, -1, false)).toEqual({ lo: 0, hi: 24 });
	});
});
