import { describe, it, expect } from 'vitest';
import { isAudiblyPlaying, PLAY_TRUTH_STALL_MS } from './play-truth';

// PLAYSTATE-ICON PLAY-TRUTH (Hector 2026-11-30 20:51): the pure derivation behind the ⏸/▶ glyph and
// the Media Session state. Every row is a state from the todo's definition.
const live = { hasElement: true, paused: false, ended: false, audibleSinceSrc: true, msSinceProgress: 0 };

describe('PLAYSTATE-ICON PLAY-TRUTH: isAudiblyPlaying', () => {
	it('really sounding → true', () => expect(isAudiblyPlaying(live)).toBe(true));
	it('no element → false', () => expect(isAudiblyPlaying({ ...live, hasElement: false })).toBe(false));
	it('paused → false', () => expect(isAudiblyPlaying({ ...live, paused: true })).toBe(false));
	it('ended → false', () => expect(isAudiblyPlaying({ ...live, ended: true })).toBe(false));
	it('unpaused but no `playing` for this src (loading / failed load) → false', () =>
		expect(isAudiblyPlaying({ ...live, audibleSinceSrc: false })).toBe(false));
	it('playhead frozen for the whole window (stall / dead src) → false', () =>
		expect(isAudiblyPlaying({ ...live, msSinceProgress: PLAY_TRUTH_STALL_MS })).toBe(false));
	it('a short buffer dip inside the window keeps ⏸ (no flicker)', () =>
		expect(isAudiblyPlaying({ ...live, msSinceProgress: PLAY_TRUTH_STALL_MS - 1 })).toBe(true));
	it('unknown progress (NaN) → false', () =>
		expect(isAudiblyPlaying({ ...live, msSinceProgress: NaN })).toBe(false));
});
