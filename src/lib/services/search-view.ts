// openmusic-pilot-fixes-2026-11-30 #4 — which state the /search result area shows.
//
// Pilot run 4 (malik, Pixel 7): a nonsense query sat on the skeleton for ~10s and never said
// "no results". Two causes, both fixed here as one pure decision:
//  1. the first-load skeleton held until EVERY source settled (the slowest proxy, up to the 25s
//     request cap), hiding results that had already streamed in from faster sources;
//  2. with zero results so far, nothing was said until that same slowest source gave up.
// Now results show the moment any source returns one, and a zero-result search lands on the
// empty state at EMPTY_DEADLINE_MS even while slow sources are still out ("empty-pending": the
// empty message plus a "still checking" line with a spinner). A late hit still replaces it.

import { foldScript } from '$lib/services/zh-convert';

/** How long a zero-result search may show the skeleton before it says "no results (yet)". */
export const EMPTY_DEADLINE_MS = 5000;

export type SearchView = 'idle' | 'skeleton' | 'results' | 'empty' | 'empty-pending';

export interface SearchViewInput {
	/** a query has been committed on this screen */
	searched: boolean;
	/** sources are still out for the committed query */
	loading: boolean;
	/** the dwell-floored first-load skeleton flag */
	showSkeleton: boolean;
	/** results on screen so far (streamed partials included) */
	count: number;
	/** EMPTY_DEADLINE_MS has passed since the query started */
	pastDeadline: boolean;
}

export function searchView(s: SearchViewInput): SearchView {
	if (s.count > 0) return 'results';
	if (!s.searched && !s.showSkeleton) return 'idle';
	if (s.showSkeleton && !s.pastDeadline) return 'skeleton';
	return s.loading ? 'empty-pending' : 'empty';
}

// conv-668: script-folded, so the note never appears just because the rows are in the other script.
const norm = (v: string) => foldScript(v).toLowerCase().normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');

/**
 * Did any result actually contain the query? A nonsense query ("xqzzv") comes back as fuzzy
 * near-misses (XQZT, Hxzz); the page then says so instead of passing them off as matches.
 * Space/punctuation/case-insensitive substring test on title and artist.
 */
export function hasExactMatch(results: readonly { title?: string; artist?: string }[], query: string): boolean {
	const q = norm(query);
	if (!q) return true;
	return results.some((r) => norm(r.title ?? '').includes(q) || norm(r.artist ?? '').includes(q));
}
