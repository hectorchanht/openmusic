// quick-261130-drag: Song Beat pitch CONTOUR — the dense melody line the Drag/Trace action
// draws its tracks from. PURE leaf (no imports): it runs inside the shared music analysis
// (songbeat-audio.ts analyzeSamples → AudioFeatures.contour), so the song is fetched and
// decoded ONCE for every Song Beat dimension — never a second private decoder (Dawn Platform
// Sync: one owner per fact). A McLeod NSDF tracker: normalised autocorrelation → MIDI pitch
// per PITCH_HOP_SEC frame, null = unvoiced (silence / drums / noise is never invented into
// pitch). Nothing here reads lyrics: a pure-music track traces the same way.

/** A contour sample: MIDI pitch (fractional semitones), or null when unvoiced. */
export interface PitchPoint {
	t: number;
	midi: number | null;
}

/** Tracker rate: input above it is decimated to it (cheap, still covers the melody band). */
export const PITCH_SAMPLE_RATE = 11025;
/** Contour step — also the drag path's point spacing. */
export const PITCH_HOP_SEC = 0.05;
/** Analysis frame (≈46ms @ 11025Hz — ≥5 periods of the lowest tracked pitch). */
export const PITCH_FRAME = 512;
export const PITCH_MIN_HZ = 110;
export const PITCH_MAX_HZ = 1000;
/** NSDF peak clarity below which a frame is unvoiced (noise / drums / chords). */
export const PITCH_CLARITY_MIN = 0.6;

export function hzToMidi(hz: number): number {
	return 69 + 12 * Math.log2(hz / 440);
}

/**
 * McLeod NSDF pitch for one frame `buf[start, start+size)`. Returns null on silence or
 * when no periodic peak exists in the tracked band. Picks the FIRST key maximum within
 * 0.9× of the highest (the octave-error guard), refined by parabolic interpolation.
 */
export function detectPitch(
	buf: Float32Array,
	start: number,
	size: number,
	sampleRate: number,
	minHz = PITCH_MIN_HZ,
	maxHz = PITCH_MAX_HZ
): { hz: number; clarity: number } | null {
	if (start < 0 || start + size > buf.length) return null;
	let energy = 0;
	for (let i = 0; i < size; i++) energy += buf[start + i] * buf[start + i];
	if (energy / size < 1e-6) return null;
	const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
	const maxLag = Math.min(size - 2, Math.ceil(sampleRate / minHz));
	if (maxLag <= minLag + 1) return null;
	const nsdf = new Float32Array(maxLag + 2);
	for (let tau = minLag - 1; tau <= maxLag + 1; tau++) {
		let acf = 0;
		let m = 0;
		const n = size - tau;
		for (let i = 0; i < n; i++) {
			const a = buf[start + i];
			const b = buf[start + i + tau];
			acf += a * b;
			m += a * a + b * b;
		}
		nsdf[tau] = m > 0 ? (2 * acf) / m : 0;
	}
	const peaks: number[] = [];
	let max = 0;
	for (let tau = minLag; tau <= maxLag; tau++) {
		if (nsdf[tau] > 0 && nsdf[tau] >= nsdf[tau - 1] && nsdf[tau] > nsdf[tau + 1]) {
			peaks.push(tau);
			if (nsdf[tau] > max) max = nsdf[tau];
		}
	}
	if (!peaks.length || max <= 0) return null;
	const tau = peaks.find((p) => nsdf[p] >= 0.9 * max) ?? peaks[0];
	const a = nsdf[tau - 1];
	const b = nsdf[tau];
	const c = nsdf[tau + 1];
	const denom = a - 2 * b + c;
	const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
	const lag = tau + Math.max(-0.5, Math.min(0.5, shift));
	return { hz: sampleRate / lag, clarity: b };
}

/** Number of contour frames for `sampleCount` samples. */
export function contourFrameCount(sampleCount: number, sampleRate: number): number {
	const hop = Math.max(1, Math.round(PITCH_HOP_SEC * sampleRate));
	return sampleCount < PITCH_FRAME ? 0 : Math.floor((sampleCount - PITCH_FRAME) / hop) + 1;
}

/**
 * Raw (unsmoothed) contour frames [from, to) — split out so the browser loader can run
 * the analysis in chunks and yield between them (precompute without janking playback).
 * Frame k's time is its CENTRE: (k·hop + frame/2) / sampleRate.
 */
export function rawContourFrames(samples: Float32Array, sampleRate: number, from: number, to: number): PitchPoint[] {
	const hop = Math.max(1, Math.round(PITCH_HOP_SEC * sampleRate));
	const out: PitchPoint[] = [];
	for (let k = from; k < to; k++) {
		const start = k * hop;
		const t = (start + PITCH_FRAME / 2) / sampleRate;
		const p = detectPitch(samples, start, PITCH_FRAME, sampleRate);
		out.push({ t, midi: p && p.clarity >= PITCH_CLARITY_MIN ? hzToMidi(p.hz) : null });
	}
	return out;
}

/**
 * Clean a raw contour: drop voiced islands shorter than 3 frames (clicks, drum tails),
 * fold octave jumps back toward the local median, and median-smooth (width 5) the voiced
 * values. Unvoiced frames stay null — silence is never invented into pitch.
 */
export function cleanContour(raw: readonly PitchPoint[]): PitchPoint[] {
	const out = raw.map((p) => ({ t: p.t, midi: p.midi }));
	// islands
	let i = 0;
	while (i < out.length) {
		if (out[i].midi === null) {
			i++;
			continue;
		}
		let j = i;
		while (j < out.length && out[j].midi !== null) j++;
		if (j - i < 3) for (let k = i; k < j; k++) out[k].midi = null;
		i = j;
	}
	const med = (vals: number[]) => vals.toSorted((a, b) => a - b)[Math.floor(vals.length / 2)];
	const neighbourhood = (arr: PitchPoint[], k: number, r: number): number[] => {
		const v: number[] = [];
		for (let q = Math.max(0, k - r); q <= Math.min(arr.length - 1, k + r); q++) {
			const m = arr[q].midi;
			if (m !== null) v.push(m);
		}
		return v;
	};
	// octave folding
	const folded = out.map((p, k) => {
		if (p.midi === null) return p;
		const local = med(neighbourhood(out, k, 4));
		let m = p.midi;
		while (m - local > 7) m -= 12;
		while (local - m > 7) m += 12;
		return { t: p.t, midi: m };
	});
	// median smooth
	return folded.map((p, k) => (p.midi === null ? p : { t: p.t, midi: med(neighbourhood(folded, k, 2)) }));
}

/**
 * Input conditioning: integer decimation (pair-averaging = a crude low-pass) down to at most
 * PITCH_SAMPLE_RATE, then a light pre-emphasis (first difference) that tilts away from
 * bass/kick energy so the melody dominates the autocorrelation. Returns a NEW buffer.
 */
export function conditionForPitch(samples: Float32Array, sampleRate: number): { x: Float32Array; rate: number } {
	const f = Math.max(1, Math.floor(sampleRate / PITCH_SAMPLE_RATE));
	const n = Math.floor(samples.length / f);
	const x = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		let s = 0;
		for (let k = 0; k < f; k++) s += samples[i * f + k];
		x[i] = s / f;
	}
	for (let i = n - 1; i > 0; i--) x[i] = x[i] - 0.9 * x[i - 1];
	return { x, rate: sampleRate / f };
}

/** The whole analysis in one call: condition → frames → clean. */
export function extractPitchContour(samples: Float32Array, sampleRate: number): PitchPoint[] {
	const { x, rate } = conditionForPitch(samples, sampleRate);
	return cleanContour(rawContourFrames(x, rate, 0, contourFrameCount(x.length, rate)));
}

// ---- compact form (rides inside AudioFeatures: cheap to postMessage / cache) ----

/** hop + one int per frame (MIDI × 10, −1 = unvoiced). */
export interface PackedContour {
	t0: number;
	hop: number;
	m: number[];
}

export function packContour(c: readonly PitchPoint[]): PackedContour {
	return { t0: c[0]?.t ?? 0, hop: PITCH_HOP_SEC, m: c.map((p) => (p.midi === null ? -1 : Math.round(p.midi * 10))) };
}

/** Never-throw: null on any shape mismatch. */
export function unpackContour(v: unknown): PitchPoint[] | null {
	const p = v as PackedContour | null;
	if (!p || typeof p !== 'object' || typeof p.t0 !== 'number' || typeof p.hop !== 'number' || p.hop <= 0 || !Array.isArray(p.m)) return null;
	return p.m.map((x, k) => ({ t: p.t0 + k * p.hop, midi: typeof x === 'number' && x >= 0 ? x / 10 : null }));
}
