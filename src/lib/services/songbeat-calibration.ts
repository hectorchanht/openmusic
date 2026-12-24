// quick-261223-goat: tap-to-the-beat latency calibration (osu/GH standard —
// rhythm games live or die on device latency). Pure logic: the UI plays a
// metronome, the player taps along, and the median signed error becomes the
// calibration offset. Median, not mean: one stray tap must not poison it.

export interface CalibrationResult {
	/** Suggested calibrationMs to persist (clamped to the slider's range). */
	offsetMs: number;
	/** Taps that counted (within half a beat of a click). */
	used: number;
	/** Spread (IQR-ish, ms) — small = consistent tapping = trustworthy. */
	spreadMs: number;
}

export const CALIBRATION_CLAMP_MS = 150;

/**
 * From click times and tap times (same clock, ms), pair each tap with its
 * nearest click and take the median error. Sign convention matches the
 * existing calibrationMs: judgment uses tapT = songTime + calibration, so a
 * player whose taps consistently LAND LATE (positive error, device latency)
 * needs a NEGATIVE offset to pull judgment back to when they meant to tap.
 * Wait — check: tap recorded at T, note at N, dt = (T + cal) - N. If the
 * device delays the recorded tap by +40ms, T = meant + 40; to judge the
 * meant time, cal must be -40. So offset = -median(tap - click).
 */
export function calibrationFromTaps(clicksMs: number[], tapsMs: number[], beatMs: number): CalibrationResult | null {
	if (clicksMs.length < 4 || tapsMs.length < 4 || beatMs <= 0) return null;
	const errors: number[] = [];
	for (const tap of tapsMs) {
		let best = Infinity;
		for (const click of clicksMs) {
			const e = tap - click;
			if (Math.abs(e) < Math.abs(best)) best = e;
		}
		if (Math.abs(best) <= beatMs / 2) errors.push(best);
	}
	if (errors.length < 4) return null;
	errors.sort((a, b) => a - b);
	const median = errors[Math.floor(errors.length / 2)];
	const q1 = errors[Math.floor(errors.length / 4)];
	const q3 = errors[Math.floor((3 * errors.length) / 4)];
	const offsetMs = Math.max(-CALIBRATION_CLAMP_MS, Math.min(CALIBRATION_CLAMP_MS, Math.round(-median)));
	return { offsetMs, used: errors.length, spreadMs: Math.round(q3 - q1) };
}

/** Countdown steps for resume grace (3-2-1), osu-style. */
export const RESUME_COUNTDOWN = [3, 2, 1] as const;
export const RESUME_STEP_MS = 600;
