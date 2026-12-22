// virtual/window — pure windowing maths for VirtualList (quick-261214-virt, Hector
// 2026-12-14: S23 page-switch lag, "virtual rendering everywhere").
// Fixed-height rows only: SongRow is a hard 96px (D-8, NO STRETCH), CompactRow 48px,
// queue rows fixed — the app's row geometry is already pinned by design, so windowing
// needs no measurement cache and scroll geometry is exact before first paint.
export interface VirtualWindow { start: number; end: number; topPad: number; bottomPad: number; total: number }
export function virtualWindow(opts: {
	count: number; rowHeight: number; scrollTop: number; viewportHeight: number;
	/** px from scroller top to list top */ listOffset: number; overscan?: number;
}): VirtualWindow {
	const { count, rowHeight } = opts;
	const overscan = opts.overscan ?? 8;
	const total = count * rowHeight;
	if (count === 0 || rowHeight <= 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, total: 0 };
	const rel = opts.scrollTop - opts.listOffset;
	const first = Math.floor(rel / rowHeight);
	const visible = Math.ceil(Math.max(opts.viewportHeight, rowHeight) / rowHeight) + 1;
	const start = Math.max(0, Math.min(count, first - overscan));
	const end = Math.max(start, Math.min(count, first + visible + overscan));
	return { start, end, topPad: start * rowHeight, bottomPad: (count - end) * rowHeight, total };
}
/** Hard cap on mounted rows for a phone viewport — the invariant the tests pin. */
export function maxMountedRows(viewportHeight: number, rowHeight: number, overscan = 8): number {
	return Math.ceil(viewportHeight / rowHeight) + 1 + overscan * 2;
}
