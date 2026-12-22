// nav-signals — characterisation pins (Coverage Inventory gap G6, 2026-11-30).
//
// VERIFY result: no test imported this store. Its one consumer (routes/(app)/library/+page.svelte)
// seeds a seen-value from libraryCycleSeq at init and advances a tab on every change, so the
// contract worth pinning is: a counter that starts at 0 and moves by exactly one per re-tap —
// never a boolean (rapid re-taps must each register) and never reset by a read.
import { describe, expect, it } from 'vitest';
import { navSignals } from './nav-signals.svelte';

describe('navSignals.libraryCycleSeq', () => {
	it('starts at 0 (in-memory only — nothing survives a reload)', () => {
		expect(navSignals.libraryCycleSeq).toBe(0);
	});

	it('cycleLibraryTab bumps by exactly one per call, so rapid re-taps each register', () => {
		const before = navSignals.libraryCycleSeq;
		navSignals.cycleLibraryTab();
		expect(navSignals.libraryCycleSeq).toBe(before + 1);
		navSignals.cycleLibraryTab();
		navSignals.cycleLibraryTab();
		expect(navSignals.libraryCycleSeq).toBe(before + 3);
	});

	it('reading the counter does not consume or reset it (a later mount seeds, never replays)', () => {
		const seen = navSignals.libraryCycleSeq;
		expect(navSignals.libraryCycleSeq).toBe(seen);
		expect(navSignals.libraryCycleSeq).toBe(seen);
	});
});
