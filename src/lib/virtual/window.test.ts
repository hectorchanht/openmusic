import { describe, expect, it } from 'vitest';
import { virtualWindow, maxMountedRows } from './window';
// quick-261214-virt: DOM row count stays bounded no matter how long the list is.
describe('VIRTUAL-GATE window maths', () => {
	it('1000-item list mounts only viewport+overscan rows', () => {
		for (const scrollTop of [0, 5000, 48000, 95904]) {
			const w = virtualWindow({ count: 1000, rowHeight: 96, scrollTop, viewportHeight: 800, listOffset: 0 });
			expect(w.end - w.start).toBeLessThanOrEqual(maxMountedRows(800, 96));
			expect(w.topPad + (w.end - w.start) * 96 + w.bottomPad).toBe(96000);
		}
	});
	it('list below a header offsets correctly', () => {
		const w = virtualWindow({ count: 100, rowHeight: 96, scrollTop: 960, viewportHeight: 800, listOffset: 960 });
		expect(w.start).toBe(0);
	});
	it('empty / degenerate lists are safe', () => {
		expect(virtualWindow({ count: 0, rowHeight: 96, scrollTop: 0, viewportHeight: 800, listOffset: 0 }).end).toBe(0);
	});
});
