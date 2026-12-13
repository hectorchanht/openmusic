import { afterEach, beforeEach, vi } from 'vitest';

/**
 * openmusic-vitest-load-flaky-timing-2026-12-13: fake timers that jump straight to the next
 * pending timer whenever the event loop goes idle (`setTimerTickMode('nextTimerAsync')`).
 *
 * Production retry/backoff code sleeps on real `setTimeout` (1 s, 2 s, …). A test that walks
 * those paths on the real clock spends most of Vitest's 5 s per-test budget asleep, and a full
 * run at default parallelism on a loaded host pushes it over the edge. With this, a backoff
 * costs ~0 ms of wall clock while every timer still fires in the same order, so the test keeps
 * asserting the real control flow (attempt counts, cancellation, deadlines) — it is not skipped.
 *
 * Call once at the top level of a test file (or inside a describe) whose code under test
 * awaits real timers. `Date` is faked too and moves with the virtual clock.
 */
export function useAutoAdvancingTimers(): void {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setTimerTickMode('nextTimerAsync');
	});
	afterEach(() => {
		vi.useRealTimers();
	});
}
