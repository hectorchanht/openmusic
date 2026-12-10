// quick-261130-modes: Song Beat GAME MODES — ONE ENGINE, MANY MODES (Hector 2026-11-23
// 17:37, todo openmusic-songbeat-game-modes-osu-cytus-2026-11-23).
//
// The chart core (services/songbeat.ts → generateChart / Chart) is the ONE neutral
// chart: timed notes with tap/hold actions. A game mode is ONLY a mapping layer over
// that chart (a layout: where each note sits on screen, and how a press finds it) plus
// a renderer component. A mode never re-analyses the song, never generates its own
// chart, and never changes judgment / score / combo / HP — it plays through the core's
// public run API (createRun / tapDown / tapUp / advanceRun / seekRun / runStats), so
// combo, miss, fail and score mean the same thing in every mode.
//
// ENGINE-UNCHANGED GATE (todo §驗收): adding a mode = one entry in GAME_MODES + one
// pure layout fn here + one renderer component. This file imports the core read-only;
// songbeat-modes.test.ts pins that every mode's hit times ARE the core chart's times.
// If a future mode needs a core change, stop and raise it with Hector — don't patch
// the core for a mode.
//
// First batch (the two Hector named; the UI names are generic, not the original
// games' names):
//   · 'circle' — osu!-family: tap circles placed on a 2-D field, sliders (holds you
//     drag along a path, the drag-trace root), spinners (long holds you rotate).
//   · 'scan'   — Cytus-family: a scan line sweeps up and down the page; each note sits
//     where the line will BE at its hit moment, and a tap counts only while the line
//     is on the note (judged by the line, not the touch point — scanAccepts).
// Later batches (Taiko / lanes / arrows / moving judge lines / rings) slot in the same
// way. 'classic' = the existing 2×2 pads + skins family, and stays the default.
//
// Judgment windows: every mode uses the core's windows (±70/130/200ms), which sit
// between osu! OD4 and OD5 and match Cytus's ±70ms perfect band, so the shared score
// language holds without per-mode windows (a per-mode window would be a core change).

import type { TranslationKey } from '$lib/i18n';
import {
	chartSeed,
	mulberry32,
	growOut,
	MISS_AFTER,
	WINDOW_GOOD,
	type Chart,
	type Difficulty,
	type GrowOutState,
	type Run
} from '$lib/services/songbeat';

// ---- registry ----

export type GameModeId = 'classic' | 'circle' | 'scan';

export interface GameModeDef {
	id: GameModeId;
	labelKey: TranslationKey;
}

/** Shipped modes in picker order. 'classic' is first and the default forever — a user
 *  who never opens the picker keeps the pads exactly (simple default, opt-in detail). */
export const GAME_MODES: readonly GameModeDef[] = [
	{ id: 'classic', labelKey: 'songbeat.mode.classic' },
	{ id: 'circle', labelKey: 'songbeat.mode.circle' },
	{ id: 'scan', labelKey: 'songbeat.mode.scan' }
];

export const DEFAULT_GAME_MODE: GameModeId = 'classic';

/** Own key — the core's settings record is not touched by the mode layer. */
export const GAME_MODE_KEY = 'openmusic:songbeat:mode:v1';

export function isGameModeId(v: unknown): v is GameModeId {
	return typeof v === 'string' && GAME_MODES.some((m) => m.id === v);
}

export function parseGameMode(raw: string | null): GameModeId {
	return isGameModeId(raw) ? raw : DEFAULT_GAME_MODE;
}

/** Bests stay per mode (a Circle-mode score never overwrites a pads score). Classic
 *  keeps the bare song hash so every existing best survives unchanged. */
export function modeBestHash(songHash: string, mode: GameModeId): string {
	return mode === 'classic' ? songHash : `${songHash}:${mode}`;
}

// ---- the judge chart: the core chart with one target per note ----

/**
 * Positional modes press a NOTE, not a lane. The core's tapDown judges the nearest
 * pending note in a lane, so the run is built over a copy of the core chart where each
 * note's lane is its own index: tapDown(run, i, …) then judges exactly note i, through
 * every core rule. Times, types, durations and anchors are the core chart's, untouched
 * (pinned by the consistency test). The instrument sound still comes from the ORIGINAL
 * note's lane (soundLane).
 */
export function judgeChart(chart: Chart): Chart {
	return { ...chart, notes: chart.notes.map((n, i) => ({ ...n, lane: i })) };
}

// ---- Circle mode (osu!-family) ----

export type CircleKind = 'circle' | 'slider' | 'spinner';

export interface CirclePath {
	/** Quadratic bezier: start (x,y) → control (cx,cy) → end (ex,ey), field units. */
	cx: number;
	cy: number;
	ex: number;
	ey: number;
}

export interface CircleObject {
	index: number;
	t: number;
	dur: number;
	kind: CircleKind;
	/** Normalised field position, 0..1 on both axes (inside the safe margins). */
	x: number;
	y: number;
	path: CirclePath | null;
	/** osu!-style combo numbering: restarts at every line anchor. */
	comboNumber: number;
}

export interface CircleLayout {
	objects: CircleObject[];
}

/** Holds at least this long become spinners; shorter holds become sliders. */
export const SPINNER_MIN_DUR = 3;
/** Field safe box — a circle centre never leaves it, so circles never clip the field. */
export const FIELD_MIN = 0.14;
export const FIELD_MAX = 0.86;

const clampField = (v: number) => Math.min(FIELD_MAX, Math.max(FIELD_MIN, v));
const reflect = (v: number) => (v < FIELD_MIN ? 2 * FIELD_MIN - v : v > FIELD_MAX ? 2 * FIELD_MAX - v : v);

/**
 * Circle layout: a seeded flow walk over the field. Jump distance follows the time
 * gap (close notes sit close, a long gap travels further — osu!'s distance-spacing
 * feel), the heading drifts smoothly and reflects off the field edges, simultaneous
 * notes mirror across the centre line, holds ≥ SPINNER_MIN_DUR become spinners and
 * other holds become sliders whose path length follows their duration. Pure: same
 * (chart, difficulty, songHash) → same layout, so it is cheap to (re)derive.
 */
export function circleLayout(chart: Chart, difficulty: Difficulty, songHash: string): CircleLayout {
	const rand = mulberry32(chartSeed(songHash, difficulty) ^ 0x0c1c1e);
	const objects: CircleObject[] = [];
	let x = 0.5;
	let y = 0.5;
	let heading = rand() * Math.PI * 2;
	let prevT = -Infinity;
	let combo = 0;
	let last: CircleObject | null = null;

	for (let i = 0; i < chart.notes.length; i++) {
		const n = chart.notes[i];
		if (n.anchor || combo === 0) combo = 0;
		combo++;

		if (n.type === 'hold' && n.dur >= SPINNER_MIN_DUR) {
			const o: CircleObject = { index: i, t: n.t, dur: n.dur, kind: 'spinner', x: 0.5, y: 0.5, path: null, comboNumber: combo };
			objects.push(o);
			last = o;
			x = 0.5;
			y = 0.5;
			prevT = n.t + n.dur;
			continue;
		}

		if (last && n.t === last.t && last.kind !== 'spinner') {
			// Simultaneous note (a core chorus double): mirror across the centre line.
			x = clampField(1 - last.x);
			y = last.y;
			if (Math.abs(x - last.x) < 0.2) x = clampField(last.x + (last.x < 0.5 ? 0.3 : -0.3));
		} else {
			const gap = Number.isFinite(prevT) ? Math.max(0, n.t - prevT) : 1;
			const dist = 0.1 + Math.min(1, gap) * 0.26;
			heading += (rand() - 0.5) * 1.6;
			x = reflect(x + Math.cos(heading) * dist);
			y = reflect(y + Math.sin(heading) * dist);
			if (x !== clampField(x) || y !== clampField(y)) heading += Math.PI;
			x = clampField(x);
			y = clampField(y);
		}

		let path: CirclePath | null = null;
		if (n.type === 'hold') {
			const len = Math.min(0.42, Math.max(0.16, n.dur * 0.16));
			const ex = clampField(x + Math.cos(heading) * len);
			const ey = clampField(y + Math.sin(heading) * len);
			const bend = (rand() - 0.5) * len;
			path = {
				cx: clampField((x + ex) / 2 - Math.sin(heading) * bend),
				cy: clampField((y + ey) / 2 + Math.cos(heading) * bend),
				ex,
				ey
			};
		}
		const o: CircleObject = { index: i, t: n.t, dur: n.dur, kind: path ? 'slider' : 'circle', x, y, path, comboNumber: combo };
		objects.push(o);
		last = o;
		if (path) {
			x = path.ex;
			y = path.ey;
		}
		prevT = n.t + (n.type === 'hold' ? n.dur : 0);
	}
	return { objects };
}

/** Point along a slider's path at progress p (0 head → 1 tail). */
export function sliderPoint(o: CircleObject, p: number): { x: number; y: number } {
	if (!o.path) return { x: o.x, y: o.y };
	const q = Math.min(1, Math.max(0, p));
	const a = (1 - q) * (1 - q);
	const b = 2 * (1 - q) * q;
	const c = q * q;
	return { x: a * o.x + b * o.path.cx + c * o.path.ex, y: a * o.y + b * o.path.cy + c * o.path.ey };
}

/** Slider follow radius, in multiples of the circle radius (osu!'s follow circle is
 *  ~2.4× the hit circle). Leaving it while holding releases the hold. */
export const FOLLOW_RADIUS_MULT = 2.4;

/** Is the pointer (field px) inside the slider's follow circle at time `now`? */
export function insideFollow(o: CircleObject, now: number, px: number, py: number, fieldW: number, fieldH: number, circleR: number): boolean {
	const ball = sliderPoint(o, o.dur > 0 ? (now - o.t) / o.dur : 1);
	return Math.hypot(px - ball.x * fieldW, py - ball.y * fieldH) <= circleR * FOLLOW_RADIUS_MULT;
}

/** A spinner releases once rotation stalls this long (you must keep spinning). */
export const SPIN_STALL_SEC = 0.5;

export function spinnerStalled(lastSpinAt: number, now: number): boolean {
	return now - lastSpinAt > SPIN_STALL_SEC;
}

/** Signed smallest angle between two pointer angles (radians), in (−π, π]. */
export function angleDelta(prev: number, next: number): number {
	let d = next - prev;
	while (d > Math.PI) d -= 2 * Math.PI;
	while (d <= -Math.PI) d += 2 * Math.PI;
	return d;
}

export interface VisibleCircle {
	obj: CircleObject;
	/** now − t: the GROW-OUT input — the approach ring reaches the circle's border
	 *  (scale 1) exactly at the hit moment, the Song Beat geometry law. */
	signedDt: number;
	ring: GrowOutState;
	holding: boolean;
	/** 0→1 along a slider/spinner while it is held. */
	holdProgress: number;
}

/** Objects to draw at `now`: pending inside [t − approach, t + MISS_AFTER] plus held
 *  ones. Earliest first — the renderer stacks the earliest on top (note lock). */
export function circleVisible(layout: CircleLayout, run: Run, now: number, approachSec: number): VisibleCircle[] {
	const out: VisibleCircle[] = [];
	const window = approachSec > 0 ? approachSec : 1.6;
	for (const o of layout.objects) {
		const st = run.notes[o.index]?.state;
		const sd = now - o.t;
		if (st === 'holding') {
			out.push({ obj: o, signedDt: sd, ring: growOut(0, window), holding: true, holdProgress: o.dur > 0 ? Math.min(1, Math.max(0, sd / o.dur)) : 1 });
		} else if (st === 'pending' && sd >= -window && sd <= MISS_AFTER) {
			out.push({ obj: o, signedDt: sd, ring: growOut(sd, window), holding: false, holdProgress: 0 });
		}
	}
	return out;
}

// ---- Scan mode (Cytus-family) ----

export interface ScanObject {
	index: number;
	t: number;
	dur: number;
	kind: 'tap' | 'hold';
	x: number;
	/** Field y (0 top → 1 bottom) — by construction the scan line's y at time t. */
	y: number;
	/** The page (one sweep) the note lives on. */
	page: number;
	/** Hold bar end y (where the line is at t + dur, clamped to the page). */
	endY: number;
}

export interface ScanLayout {
	/** Seconds per sweep (one page). */
	period: number;
	objects: ScanObject[];
}

export const SCAN_MIN_PERIOD = 1.5;
export const SCAN_MAX_PERIOD = 3.2;

/** Sweep period from the chart's own density: ~5 notes per page, clamped. */
export function scanPeriod(chart: Chart): number {
	const ts = [...new Set(chart.notes.map((n) => n.t))].toSorted((a, b) => a - b);
	const gaps: number[] = [];
	for (let i = 1; i < ts.length; i++) gaps.push(ts[i] - ts[i - 1]);
	const g = gaps.toSorted((a, b) => a - b);
	const median = g.length ? g[Math.floor(g.length / 2)] : 0.5;
	return Math.min(SCAN_MAX_PERIOD, Math.max(SCAN_MIN_PERIOD, median * 5));
}

export function scanPage(t: number, period: number): number {
	return Math.floor(Math.max(0, t) / period);
}

/** The scan line's y at time t: even pages sweep down (0→1), odd pages sweep up. */
export function scanLineY(t: number, period: number): number {
	const tt = Math.max(0, t);
	const page = Math.floor(tt / period);
	const frac = (tt - page * period) / period;
	return page % 2 === 0 ? frac : 1 - frac;
}

export function scanLayout(chart: Chart, difficulty: Difficulty, songHash: string): ScanLayout {
	const period = scanPeriod(chart);
	const rand = mulberry32(chartSeed(songHash, difficulty) ^ 0x5ca11e);
	const objects: ScanObject[] = chart.notes.map((n, i) => {
		const page = scanPage(n.t, period);
		const y = scanLineY(n.t, period);
		// x: the note's instrument lane picks a column band; jitter inside it.
		const x = FIELD_MIN + ((n.lane % 4) + 0.2 + rand() * 0.6) * ((FIELD_MAX - FIELD_MIN) / 4);
		const pageEnd = (page + 1) * period - 1e-6;
		const endY = n.type !== 'tap' ? scanLineY(Math.min(n.t + n.dur, pageEnd), period) : y;
		// quick-261130-drag: Trace is a classic-mode skin, so a drag never reaches a positional
		// layout — if one ever did, it plays as the hold it degrades to (never a type hole).
		return { index: i, t: n.t, dur: n.dur, kind: n.type === 'drag' ? 'hold' : n.type, x, y, page, endY };
	});
	return { period, objects };
}

/** Line distance at which a tap still counts — the GOOD window, in field units. */
export function scanTolerance(period: number): number {
	return WINDOW_GOOD / period;
}

/**
 * THE Cytus rule: a tap on a note counts only while the scan line is ON the note.
 * Both must hold — the line is within tolerance of the note's y, AND it is the same
 * pass (inside the core GOOD window of the note's time). A tap while the line is
 * elsewhere — early, late, or the line crossing the same height on another sweep —
 * is refused (the caller then treats it as a ghost and the note stays pending).
 */
export function scanAccepts(layout: ScanLayout, o: ScanObject, tapT: number): boolean {
	const lineDist = Math.abs(scanLineY(tapT, layout.period) - o.y);
	return lineDist <= scanTolerance(layout.period) + 1e-9 && Math.abs(tapT - o.t) <= WINDOW_GOOD + 1e-9;
}

export interface VisibleScan {
	obj: ScanObject;
	signedDt: number;
	/** Grow-in state: the note reaches full size (border) as the line arrives. */
	ring: GrowOutState;
	holding: boolean;
	holdProgress: number;
}

/** Notes to draw at `now`: pending ones on the current page, ones on the next page
 *  within half a sweep (the preview), and held ones. */
export function scanVisible(layout: ScanLayout, run: Run, now: number): VisibleScan[] {
	const out: VisibleScan[] = [];
	const page = scanPage(now, layout.period);
	for (const o of layout.objects) {
		const st = run.notes[o.index]?.state;
		const sd = now - o.t;
		if (st === 'holding') {
			out.push({ obj: o, signedDt: sd, ring: growOut(0, layout.period), holding: true, holdProgress: o.dur > 0 ? Math.min(1, Math.max(0, sd / o.dur)) : 1 });
			continue;
		}
		if (st !== 'pending' || sd > MISS_AFTER) continue;
		const onPage = o.page === page || (o.page === page + 1 && o.t - now <= layout.period / 2);
		if (!onPage && !(sd >= 0)) continue;
		out.push({ obj: o, signedDt: sd, ring: growOut(Math.max(sd, -layout.period), layout.period), holding: false, holdProgress: 0 });
	}
	return out;
}
