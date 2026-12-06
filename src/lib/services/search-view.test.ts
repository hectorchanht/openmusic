import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { searchView, hasExactMatch, EMPTY_DEADLINE_MS } from './search-view';

// openmusic-pilot-fixes-2026-11-30 #4 (pilot run 4, malik): ~10s skeleton, no no-results state.
const base = { searched: true, loading: true, showSkeleton: true, count: 0, pastDeadline: false };

describe('searchView', () => {
	it('streams: a partial result replaces the skeleton while slow sources are still out', () => {
		expect(searchView({ ...base, count: 3 })).toBe('results');
	});
	it('zero results so far: skeleton until the deadline, then empty-pending (not a 25s skeleton)', () => {
		expect(searchView(base)).toBe('skeleton');
		expect(searchView({ ...base, pastDeadline: true })).toBe('empty-pending');
	});
	it('all sources settled with nothing → empty', () => {
		expect(searchView({ ...base, loading: false, showSkeleton: false })).toBe('empty');
		expect(searchView({ ...base, loading: false, showSkeleton: false, pastDeadline: true })).toBe('empty');
	});
	it('dwell floor still holds the skeleton briefly after a fast empty settle', () => {
		expect(searchView({ ...base, loading: false })).toBe('skeleton');
	});
	it('nothing committed → idle', () => {
		expect(searchView({ searched: false, loading: false, showSkeleton: false, count: 0, pastDeadline: false })).toBe('idle');
	});
	it('the deadline is well under the old wait (25s request cap / ~10s observed)', () => {
		expect(EMPTY_DEADLINE_MS).toBeLessThanOrEqual(6000);
	});
});

describe('hasExactMatch', () => {
	it('fuzzy near-misses for a nonsense query are not exact', () => {
		expect(hasExactMatch([{ title: 'XQZT', artist: 'a' }, { title: 'Hxzz', artist: 'b' }], 'xqzzv')).toBe(false);
	});
	it('case / space / punctuation-insensitive substring on title or artist', () => {
		expect(hasExactMatch([{ title: "Don't Stop Me Now", artist: 'Queen' }], 'dont stop')).toBe(true);
		expect(hasExactMatch([{ title: '夢遊記', artist: '林家謙' }], '林家謙')).toBe(true);
	});
});

describe('the search page is wired to searchView', () => {
	const page = readFileSync('src/routes/(app)/search/+page.svelte', 'utf-8');
	it('derives the view from searchView and renders empty-pending with the still-checking line', () => {
		expect(page).toMatch(/searchView\(\{/);
		expect(page).toMatch(/view === 'skeleton'/);
		expect(page).toMatch(/view === 'empty-pending'/);
		expect(page).toMatch(/t\('search\.stillChecking'\)/);
		expect(page).toMatch(/t\('search\.noExact'/);
		expect(page).toMatch(/let exactMissQ = \$derived\(activeQ && results\.length > 0 && !hasExactMatch\(results, activeQ\)/);
		expect(page).toMatch(/EMPTY_DEADLINE_MS/);
	});
	it('the old gate that hid streamed results behind the skeleton is gone', () => {
		expect(page).not.toMatch(/\{#if showFirstSkeleton\}/);
	});
});
