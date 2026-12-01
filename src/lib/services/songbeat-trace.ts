// quick-261130-drag: Song Beat — the DRAG / TRACE action (Hector 2026-11-23 17:21:
// 「隨住音樂高低變…拖動…限制喺一個形狀或者地圖裏面要拖動…出界失敗」). PURE + DOM-free,
// node-testable like songbeat.ts. Four parts:
//
//   1. PITCH  — detectPitch / extractPitchContour: a normalised-autocorrelation (McLeod
//      NSDF) pitch tracker over mono PCM → a time-ordered contour of MIDI pitches (null =
//      unvoiced). The browser loader (songbeat-pitch-source.ts) feeds it the song's own
//      decoded audio; nothing here reads lyrics — a pure-music track traces the same way.
//   2. PATH   — traceSegments: continuous pitch movement (melody runs, glides) becomes a
//      drag whose PATH IS THE CONTOUR — melody rises, the path climbs; a phrase turn is a
//      bend. Sustained flat pitch is NOT a drag (that is the Hold action's feature).
//   3. CHART  — buildTraceChart: drags + the existing tap/hold chart outside the drag
//      windows (the action family: taps on onsets, holds on sustains, drags on moving
//      pitch — never one action for a whole song). Every note gets a field height `y`.
//   4. CORRIDOR — advanceTrace / traceDown: osu!-slider-proven judging. The path has a
//      width (the corridor = the shape the finger must stay in). Ticks every
//      TRACE_TICK_SEC along the drag are scored while the finger is down and inside.
//
// BORDER DEFINITION (the interlude item's rule, shared with growOut in songbeat.ts):
// distances are measured in BORDER UNITS — the box half-size is 1 and the border sits at
// |offset| = 1. INSIDE is |offset| ≤ 1: the border itself counts as inside (the same
// inclusive-boundary convention as judgeDelta's windows). Every corridor test in this file
// goes through insideBorder() — no other place decides in/out.
//
// FAIL SEMANTICS (the game's existing ones, not a new language): leaving the corridor for
// longer than TRACE_GRACE_SEC breaks THAT drag — combo resets, challenge HP takes a miss,
// and the drag's judgment is capped at GOOD (exactly the hold-break rule, NoteRun.broke).
// The song never ends on it (challenge HP is the only round-ending path). Re-entering the
// corridor resumes tick scoring, so a broken drag that is caught again still scores GOOD;
// a drag with zero ticks caught is a MISS.

import {
	judgeDelta,
	judgeNoteAt,
	tapUp,
	weightOf,
	mulberry32,
	chartSeed,
	WINDOW_GOOD,
	type Chart,
	type ChartNote,
	type Difficulty,
	type Judgment,
	type Run,
	type TapOutcome
} from '$lib/services/songbeat';

// ---- 1. pitch -------------------------------------------------------------

/** A contour sample: MIDI pitch (fractional semitones), or null when unvoiced. */
export interface PitchPoint {
	t: number;
	midi: number | null;
}

/** Analysis rate: decoded audio is resampled to this (cheap, covers the melody band). */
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

/** The whole analysis in one call (tests + small inputs). */
export function extractPitchContour(samples: Float32Array, sampleRate: number): PitchPoint[] {
	return cleanContour(rawContourFrames(samples, sampleRate, 0, contourFrameCount(samples.length, sampleRate)));
}

// ---- contour cache (an optimisation, never a source of truth) ----

export const CONTOUR_VERSION = 1;

export function contourCacheKey(songHash: string): string {
	return `openmusic:songbeat:pitch:v${CONTOUR_VERSION}:${songHash}`;
}

/** Compact form: hop + one int per frame (MIDI × 10, −1 = unvoiced). */
export function serializeContour(c: readonly PitchPoint[]): string {
	return JSON.stringify({ v: CONTOUR_VERSION, t0: c[0]?.t ?? 0, hop: PITCH_HOP_SEC, m: c.map((p) => (p.midi === null ? -1 : Math.round(p.midi * 10))) });
}

export function parseContour(raw: string | null): PitchPoint[] | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as { v?: number; t0?: number; hop?: number; m?: unknown };
		if (v.v !== CONTOUR_VERSION || typeof v.t0 !== 'number' || typeof v.hop !== 'number' || !Array.isArray(v.m)) return null;
		const t0 = v.t0;
		const hop = v.hop;
		return (v.m as unknown[]).map((x, k) => ({ t: t0 + k * hop, midi: typeof x === 'number' && x >= 0 ? x / 10 : null }));
	} catch {
		return null;
	}
}

/**
 * Honest stand-in when the song's audio cannot be decoded (HLS stream, CORS, decode
 * error): a seeded melodic walk — phrases with rests — deterministic per song. The
 * caller labels the chart as estimated (HUD), exactly as the grid chart is labelled.
 */
export function estimatedContour(duration: number, songHash: string): PitchPoint[] {
	const rand = mulberry32(chartSeed(songHash, 'standard') ^ 0x7e1ace);
	const out: PitchPoint[] = [];
	const n = Math.max(0, Math.floor(duration / PITCH_HOP_SEC));
	let m = 62;
	let vel = 0;
	let phraseLeft = 0;
	let restLeft = 2 / PITCH_HOP_SEC; // the intro breathes
	for (let k = 0; k < n; k++) {
		const t = k * PITCH_HOP_SEC + PITCH_HOP_SEC / 2;
		if (restLeft > 0) {
			restLeft--;
			out.push({ t, midi: null });
			if (restLeft <= 0) phraseLeft = Math.round((1.6 + rand() * 2.2) / PITCH_HOP_SEC);
			continue;
		}
		vel = Math.max(-0.35, Math.min(0.35, vel * 0.9 + (rand() - 0.5) * 0.12));
		m = Math.max(52, Math.min(76, m + vel));
		out.push({ t, midi: m });
		if (--phraseLeft <= 0) restLeft = Math.round((0.6 + rand() * 1.4) / PITCH_HOP_SEC);
	}
	return out;
}

// ---- 2. path ----------------------------------------------------------------

/** Field-height margin (normalised): every y lies in [margin, 1 − margin], and every
 *  corridor half-width is ≤ margin — so the corridor can NEVER leave the field, at any
 *  field width (NO STRETCH / viewport law). */
export const TRACE_Y_MARGIN = 0.16;

export interface PitchRange {
	lo: number;
	hi: number;
}

/** Robust song range: 10th–90th percentile of voiced pitch, at least an octave wide. */
export function contourRange(contour: readonly PitchPoint[]): PitchRange {
	const v = contour.flatMap((p) => (p.midi === null ? [] : [p.midi])).toSorted((a, b) => a - b);
	if (!v.length) return { lo: 54, hi: 72 };
	let lo = v[Math.floor(v.length * 0.1)];
	let hi = v[Math.min(v.length - 1, Math.floor(v.length * 0.9))];
	if (hi - lo < 12) {
		const mid = (hi + lo) / 2;
		lo = mid - 6;
		hi = mid + 6;
	}
	return { lo, hi };
}

/** Pitch → field height: higher pitch is HIGHER on screen (smaller y), clamped inside the margins. */
export function pitchToY(midi: number, range: PitchRange): number {
	const f = Math.max(0, Math.min(1, (midi - range.lo) / Math.max(1e-6, range.hi - range.lo)));
	return TRACE_Y_MARGIN + (1 - 2 * TRACE_Y_MARGIN) * (1 - f);
}

export interface TracePoint {
	t: number;
	y: number;
}

export interface TraceSegment {
	t0: number;
	t1: number;
	points: TracePoint[];
}

/** Shortest drag per difficulty (a longer floor = fewer, gentler drags). */
export const TRACE_MIN_SEC: Record<Difficulty, number> = { relaxed: 1.2, standard: 1.0, fever: 0.8, hell: 0.6 };
export const TRACE_MAX_SEC = 3.2;
/** A run must MOVE at least this far (semitones) to be a drag — flat = a hold's job. */
export const TRACE_MIN_MOVE = 1.5;
/** Rest between consecutive drags. */
export const TRACE_GAP_SEC = 0.6;
/** Unvoiced gaps up to this long are bridged inside a run (consonants, breaths). */
const BRIDGE_SEC = 0.16;

/**
 * Pitch contour → drag segments whose paths ARE the contour. Pure + deterministic.
 * Voiced runs (bridging short gaps) at least TRACE_MIN_SEC long that move at least
 * TRACE_MIN_MOVE semitones become drags (long runs split at TRACE_MAX_SEC); each point's
 * y is pitchToY of the (gap-interpolated, 3-tap-smoothed) pitch.
 */
export function traceSegments(contour: readonly PitchPoint[], difficulty: Difficulty, range = contourRange(contour)): TraceSegment[] {
	const minSec = TRACE_MIN_SEC[difficulty];
	const bridge = Math.round(BRIDGE_SEC / PITCH_HOP_SEC);
	const runs: { i: number; j: number }[] = [];
	let i = 0;
	while (i < contour.length) {
		if (contour[i].midi === null) {
			i++;
			continue;
		}
		let j = i;
		let lastVoiced = i;
		while (j < contour.length) {
			if (contour[j].midi !== null) lastVoiced = j;
			else if (j - lastVoiced > bridge) break;
			j++;
		}
		runs.push({ i, j: lastVoiced + 1 });
		i = lastVoiced + 1;
	}

	const segs: TraceSegment[] = [];
	let lastEnd = -Infinity;
	for (const r of runs) {
		// interpolate bridged gaps
		const mids: number[] = [];
		for (let k = r.i; k < r.j; k++) {
			const m = contour[k].midi;
			if (m !== null) {
				mids.push(m);
				continue;
			}
			let a = k - 1;
			while (a >= r.i && contour[a].midi === null) a--;
			let b = k + 1;
			while (b < r.j && contour[b].midi === null) b++;
			const ma = contour[a].midi as number;
			const mb = contour[b].midi as number;
			mids.push(ma + ((mb - ma) * (k - a)) / (b - a));
		}
		const smooth = mids.map((_, q) => {
			const lo = Math.max(0, q - 1);
			const hi = Math.min(mids.length - 1, q + 1);
			let s = 0;
			for (let z = lo; z <= hi; z++) s += mids[z];
			return s / (hi - lo + 1);
		});
		// split long runs
		const perPiece = Math.round(TRACE_MAX_SEC / PITCH_HOP_SEC);
		for (let p = 0; p < smooth.length; p += perPiece) {
			const piece = smooth.slice(p, p + perPiece);
			const t0 = contour[r.i + p].t;
			const t1 = contour[r.i + p + piece.length - 1].t;
			if (t1 - t0 < minSec) continue;
			if (Math.max(...piece) - Math.min(...piece) < TRACE_MIN_MOVE) continue;
			if (t0 - lastEnd < TRACE_GAP_SEC) continue;
			segs.push({ t0, t1, points: piece.map((m, q) => ({ t: contour[r.i + p + q].t, y: pitchToY(m, range) })) });
			lastEnd = t1;
		}
	}
	return segs;
}

/** Path height at song time `t` — linear between points, clamped to the ends. */
export function pathYAt(path: readonly TracePoint[], t: number): number {
	if (!path.length) return 0.5;
	if (t <= path[0].t) return path[0].y;
	const last = path[path.length - 1];
	if (t >= last.t) return last.y;
	let lo = 0;
	let hi = path.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (path[mid].t <= t) lo = mid;
		else hi = mid;
	}
	const a = path[lo];
	const b = path[hi];
	return a.y + ((b.y - a.y) * (t - a.t)) / Math.max(1e-9, b.t - a.t);
}

// ---- 3. chart ---------------------------------------------------------------

/** Fallback heights for taps/holds where no pitch is voiced — one band per lane. */
const LANE_Y = [0.3, 0.43, 0.57, 0.7];
/** Lane (instrument identity) a drag sounds as: 2 = pluck — the melody voice. */
export const DRAG_LANE = 2;
/** Clearance kept free of taps/holds around a drag (enter + exit). */
const DRAG_CLEAR = 0.35;

function yAtTime(contour: readonly PitchPoint[], range: PitchRange, t: number): number | null {
	if (!contour.length) return null;
	const k = Math.round((t - contour[0].t) / PITCH_HOP_SEC);
	for (const d of [0, -1, 1, -2, 2]) {
		const p = contour[k + d];
		if (p && p.midi !== null) return pitchToY(p.midi, range);
	}
	return null;
}

/**
 * The Trace field's chart: drags from the contour + the base (lyric or grid) chart's
 * taps/holds outside each drag window. Lyrics are OPTIONAL — pass the grid chart for a
 * pure-music song and the drags are unchanged (they come from audio, never from text).
 * Taps sit at the song's pitch height when voiced, else their lane's band.
 */
export function buildTraceChart(base: Chart, contour: readonly PitchPoint[], difficulty: Difficulty): Chart {
	const range = contourRange(contour);
	const segs = traceSegments(contour, difficulty, range);
	const drags: ChartNote[] = segs.map((s) => ({ t: s.t0, lane: DRAG_LANE, type: 'drag', dur: s.t1 - s.t0, anchor: false, path: s.points }));
	const clear = (t: number, dur: number) => segs.every((s) => t + dur < s.t0 - DRAG_CLEAR || t > s.t1 + DRAG_CLEAR);
	const rest: ChartNote[] = base.notes
		.filter((n) => n.type !== 'drag' && clear(n.t, n.dur))
		.map((n) => ({ ...n, y: yAtTime(contour, range, n.t) ?? LANE_Y[Math.max(0, Math.min(3, n.lane))] }));
	// One note per instant on a single field: same-time doubles collapse to the first.
	const merged = [...rest, ...drags].toSorted((a, b) => a.t - b.t || a.lane - b.lane);
	const notes = merged.filter((n, k) => k === 0 || n.t - merged[k - 1].t > 1e-6);
	return { notes, source: base.source, version: base.version };
}

// ---- 4. corridor judgment ---------------------------------------------------

/** Corridor half-width (normalised field height) — the box half-size, border units = 1.
 *  All ≤ TRACE_Y_MARGIN (the viewport law above). ≈ 36/31/27/22px on the 280px field. */
export const TRACE_HALF_WIDTH: Record<Difficulty, number> = { relaxed: 0.13, standard: 0.11, fever: 0.095, hell: 0.08 };
/** Out-of-corridor time forgiven before the drag breaks (≈ the GOOD window). */
export const TRACE_GRACE_SEC = 0.15;
/** Slider tick spacing — the osu! slider-tick model on a fixed time grid. */
export const TRACE_TICK_SEC = 0.25;

/** Signed distance in border units: 0 on the path, ±1 on the corridor border. */
export function borderOffset(y: number, pathY: number, halfWidth: number): number {
	return (y - pathY) / halfWidth;
}

/** THE in/out rule: inside iff |offset| ≤ 1 — the border itself is inside. */
export function insideBorder(y: number, pathY: number, halfWidth: number): boolean {
	return Math.abs(borderOffset(y, pathY, halfWidth)) <= 1;
}

export interface TraceProgress {
	ticksHit: number;
	ticksTotal: number;
	nextTick: number;
	/** Latest song time the finger was seen down + inside the corridor (null = never). */
	lastInsideAt: number | null;
	/** True once the head was pressed (judged) — a late grab may still be judged. */
	headJudged: boolean;
}

export interface Finger {
	down: boolean;
	/** Normalised field height 0 (top) → 1 (bottom). */
	y: number;
}

/** Tick times of a drag: every TRACE_TICK_SEC from the head, plus the tail. */
export function traceTicks(note: ChartNote): number[] {
	const out: number[] = [];
	for (let t = note.t; t <= note.t + note.dur + 1e-9; t += TRACE_TICK_SEC) out.push(t);
	const tail = note.t + note.dur;
	if (tail - out[out.length - 1] > 0.05) out.push(tail);
	return out;
}

function progressOf(run: Run, i: number): TraceProgress {
	run.trace ??= {};
	let p = run.trace[i];
	if (!p) {
		p = { ticksHit: 0, ticksTotal: traceTicks(run.chart.notes[i]).length, nextTick: 0, lastInsideAt: null, headJudged: false };
		run.trace[i] = p;
	}
	return p;
}

export function halfWidthFor(run: Run): number {
	return TRACE_HALF_WIDTH[run.difficulty];
}

export interface TraceEvent {
	index: number;
	kind: 'tick' | 'break' | 'complete' | 'miss';
	judgment?: Judgment;
}

/**
 * Advance every drag to `songTime` with the finger's current state. Pending drags go
 * live at their head time. GRACE IS SYMMETRIC: tick τ is decided at τ + TRACE_GRACE_SEC
 * and passes iff the finger was seen down + inside the corridor at some moment in
 * [τ − grace, τ + grace] — a brief exit (or a grab a hair late) costs nothing. Out for
 * longer than the grace while the drag runs → `broke` (combo break, once). After the
 * tail tick is decided the drag resolves: unbroken → the head judgment (GREAT when caught
 * without a head press); broken with ticks caught → GOOD; no ticks caught → MISS.
 * Idempotent at a frozen time (pause).
 */
export function advanceTrace(run: Run, songTime: number, finger: Finger): TraceEvent[] {
	const events: TraceEvent[] = [];
	const hw = halfWidthFor(run);
	for (let i = 0; i < run.chart.notes.length; i++) {
		const note = run.chart.notes[i];
		if (note.type !== 'drag') continue;
		const nr = run.notes[i];
		if (nr.state === 'pending' && songTime >= note.t) nr.state = 'holding';
		if (nr.state !== 'holding') continue;
		const p = progressOf(run, i);
		const tail = note.t + note.dur;
		const path = note.path ?? [];
		if (finger.down && songTime <= tail + TRACE_GRACE_SEC && insideBorder(finger.y, pathYAt(path, Math.min(songTime, tail)), hw)) {
			p.lastInsideAt = songTime;
		}
		const ticks = traceTicks(note);
		while (p.nextTick < ticks.length && ticks[p.nextTick] + TRACE_GRACE_SEC <= songTime) {
			const tau = ticks[p.nextTick];
			if (p.lastInsideAt !== null && p.lastInsideAt >= tau - TRACE_GRACE_SEC) {
				p.ticksHit++;
				events.push({ index: i, kind: 'tick' });
			}
			p.nextTick++;
		}
		const outFrom = Math.max(note.t, p.lastInsideAt ?? note.t);
		if (!nr.broke && songTime <= tail && songTime - outFrom > TRACE_GRACE_SEC) {
			nr.broke = true;
			events.push({ index: i, kind: 'break' });
		}
		if (p.nextTick >= ticks.length) {
			if (p.ticksHit === 0) {
				nr.state = 'missed';
				nr.judgment = 'miss';
				nr.weight = 0;
				events.push({ index: i, kind: 'miss', judgment: 'miss' });
			} else {
				nr.state = 'hit';
				const j: Judgment = nr.broke ? 'good' : (nr.judgment ?? 'great');
				nr.judgment = j;
				nr.weight = weightOf(j);
				events.push({ index: i, kind: 'complete', judgment: j });
			}
			nr.holdStart = null;
		}
	}
	return events;
}

/**
 * A press on the Trace field at height `y`. Judges the time-nearest unresolved note
 * inside the GOOD window whose box contains the finger (insideBorder against the note's
 * height) — osu!'s "click ON the circle" rule. Taps/holds run the core judgment
 * (judgeNoteAt); a drag head records its judgment and goes live. Else a ghost.
 */
export function traceDown(run: Run, songTime: number, y: number, calibrationSec = 0): TapOutcome {
	const tapT = songTime + calibrationSec;
	const hw = halfWidthFor(run);
	let best = -1;
	let bestDt = 0;
	let bestAbs = Infinity;
	for (let i = 0; i < run.chart.notes.length; i++) {
		const n = run.chart.notes[i];
		const st = run.notes[i].state;
		const isDrag = n.type === 'drag';
		const open = st === 'pending' || (isDrag && st === 'holding' && !(run.trace?.[i]?.headJudged ?? false));
		if (!open) continue;
		const dt = tapT - n.t;
		const a = Math.abs(dt);
		if (a > WINDOW_GOOD || a >= bestAbs) continue;
		const noteY = isDrag ? (n.path?.[0]?.y ?? 0.5) : (n.y ?? 0.5);
		if (!insideBorder(y, noteY, hw)) continue;
		best = i;
		bestDt = dt;
		bestAbs = a;
	}
	if (best < 0) return { kind: 'ghost', index: -1, judgment: null, dt: 0 };
	const note = run.chart.notes[best];
	if (note.type !== 'drag') return judgeNoteAt(run, best, bestDt);
	const nr = run.notes[best];
	const j = judgeDelta(bestDt);
	nr.state = 'holding';
	nr.judgment = j;
	nr.weight = weightOf(j ?? 'miss');
	nr.holdStart = tapT;
	progressOf(run, best).headJudged = true;
	return { kind: 'hit', index: best, judgment: j, dt: bestDt };
}

/** Finger lifted: releases any held HOLD note (core tapUp). Drags need no call — the
 *  corridor sees `finger.down = false` on the next advanceTrace. */
export function traceUp(run: Run, songTime: number, calibrationSec = 0): void {
	for (let i = 0; i < run.chart.notes.length; i++) {
		const n = run.chart.notes[i];
		if (n.type === 'hold' && run.notes[i].state === 'holding') tapUp(run, n.lane, songTime, calibrationSec);
	}
}

/** After core seekRun: drop corridor progress for every drag that is no longer live, so
 *  a re-entered drag starts clean (§6 derivation — state is re-derived, never replayed). */
export function seekTrace(run: Run): void {
	if (!run.trace) return;
	for (const key of Object.keys(run.trace)) {
		const i = Number(key);
		if (run.notes[i]?.state !== 'holding') delete run.trace[i];
	}
}

// ---- render derivation (the Trace skin is a pure function of this) ----

export interface VisibleTraceNote {
	index: number;
	type: ChartNote['type'];
	t: number;
	dur: number;
	y: number;
	signedDt: number;
	holding: boolean;
	broke: boolean;
	/** Drags: the path points inside the render window (plus one each side). */
	path: TracePoint[];
}

/**
 * Every unresolved note inside the grow-out window [now − approach, now + approach]
 * (approach and overshoot mirror each other around the judge column — the shared
 * skeleton). Drags are clipped to the window. Pure: re-derived every frame.
 */
export function visibleTrace(run: Run, now: number, approachSec: number): VisibleTraceNote[] {
	const w = approachSec > 0 ? approachSec : 1.6;
	const out: VisibleTraceNote[] = [];
	for (let i = 0; i < run.chart.notes.length; i++) {
		const n = run.chart.notes[i];
		const nr = run.notes[i];
		if (nr.state !== 'pending' && nr.state !== 'holding') continue;
		const end = n.t + n.dur;
		if (end < now - w || n.t > now + w) continue;
		let path: TracePoint[] = [];
		if (n.type === 'drag' && n.path) {
			const pts = n.path;
			let a = 0;
			while (a < pts.length - 1 && pts[a + 1].t < now - w) a++;
			let b = pts.length - 1;
			while (b > 0 && pts[b - 1].t > now + w) b--;
			path = pts.slice(a, b + 1);
		}
		out.push({
			index: i,
			type: n.type,
			t: n.t,
			dur: n.dur,
			y: n.type === 'drag' ? pathYAt(n.path ?? [], Math.max(n.t, Math.min(now, end))) : (n.y ?? 0.5),
			signedDt: now - n.t,
			holding: nr.state === 'holding',
			broke: nr.broke,
			path
		});
	}
	return out;
}
