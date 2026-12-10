// openmusic-upnext-open-lag-2026-11-23 — the Up Next pane's progressive render window.
//
// WHY: the pane used to mount EVERY queue row in the tap's task. Each row carries three lucide
// icons, a swipe + long-press action, RowBadges and a CoverArt, and the sheet's measureOffsets()
// then forces a synchronous layout of the whole list. Measured on a headless-Chromium Android
// profile (412x915, 4x CPU throttle, network held): tap → first paint 445 ms at 200 rows and
// 3374 ms at 500 rows — Hector's "2 seconds" on a real phone. The queue is already in memory, so
// the cost was pure render work done before the first paint.
//
// THE RULE: the first paint renders a bounded slice — the playing row and the rows after it, the
// part the pane scrolls to — and every other row arrives in after-paint batches (rows below
// first, then the played history above). The window is [lo, hi) over the pane's `rows`.

/** Rows rendered from the playing row downward in the tap's own frame — a phone viewport
 *  (~915 px / ~52 px rows ≈ 18) plus headroom, so the first paint fills the pane. */
export const UPNEXT_FIRST_PAINT_ROWS = 24;
/** Rows added per after-paint batch. */
export const UPNEXT_BATCH_ROWS = 40;

export interface RenderWindow {
	lo: number;
	hi: number;
}

/** The first-paint window for a list of `total` rows whose playing row is `currentIdx`
 *  (-1 = not in the list → start from the top). */
export function firstPaintWindow(total: number, currentIdx: number): RenderWindow {
	const lo = currentIdx >= 0 && currentIdx < total ? currentIdx : 0;
	return { lo, hi: Math.min(total, lo + UPNEXT_FIRST_PAINT_ROWS) };
}

/** The next batch: grow downward until the end, then upward to the top. null = complete. */
export function growWindow(w: RenderWindow, total: number): RenderWindow | null {
	if (w.hi < total) return { lo: w.lo, hi: Math.min(total, w.hi + UPNEXT_BATCH_ROWS) };
	if (w.lo > 0) return { lo: Math.max(0, w.lo - UPNEXT_BATCH_ROWS), hi: total };
	return null;
}

/** The window actually rendered for the current `rows`: the stored window clamped to `total`.
 *  A playing row that fell outside it (a skip during the batches, a queue rebuild) renders the
 *  whole list — correctness over speed for a transient case. */
export function effectiveWindow(w: RenderWindow, total: number, currentIdx: number, full: boolean): RenderWindow {
	if (full) return { lo: 0, hi: total };
	const lo = Math.min(w.lo, total);
	const hi = Math.min(Math.max(w.hi, lo), total);
	if (currentIdx >= 0 && (currentIdx < lo || currentIdx >= hi)) return { lo: 0, hi: total };
	return { lo, hi };
}
