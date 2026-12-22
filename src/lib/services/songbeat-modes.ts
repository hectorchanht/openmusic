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
// Second batch (todo openmusic-songbeat-game-modes-batch2-2026-12-10) — the LANE family,
// one shared lane layout + laneTarget seam:
//   · 'taiko' — one track, red (inner, don) / blue (outer, ka) drum hits from the note's
//     instrument lane; holds are drumrolls. The entry mode (fewest decisions).
//   · 'lane'  — DJMax/Beatmania-family: 4–6 falling lanes (by difficulty) + holds.
//   · 'arrow' — DDR-family: four direction arrows rising to the receptors + freezes.
// quick-261213-industry (Hector 2026-12-13: "like industry music games — single press, hold,
// drag, move around the bar as the track changes; playable and enjoyable, beat accurate,
// perfect detection good, UIUX great"): the LANE mode is the flagship default — falling
// notes with tap + hold + DRAG (slide) notes in one chart, and the judge BAR moves/tilts
// as the track's sections change (Phigros-family). 'classic' pads stay one tap away.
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
	runStats,
	type Chart,
	type Difficulty,
	type GrowOutState,
	type Run,
	type RunStats
} from '$lib/services/songbeat';

// ---- registry ----

export type GameModeId = 'classic' | 'circle' | 'scan' | 'taiko' | 'lane' | 'arrow';

export interface GameModeDef {
	id: GameModeId;
	labelKey: TranslationKey;
}

/** Shipped modes in picker order. 'lane' is first and the default (quick-261213-industry):
 *  the industry falling-notes game is what a first-time player meets. A saved mode choice
 *  always wins over the default. */
export const GAME_MODES: readonly GameModeDef[] = [
	{ id: 'lane', labelKey: 'songbeat.mode.lane' },
	{ id: 'classic', labelKey: 'songbeat.mode.classic' },
	{ id: 'circle', labelKey: 'songbeat.mode.circle' },
	{ id: 'scan', labelKey: 'songbeat.mode.scan' },
	{ id: 'taiko', labelKey: 'songbeat.mode.taiko' },
	{ id: 'arrow', labelKey: 'songbeat.mode.arrow' }
];

export const DEFAULT_GAME_MODE: GameModeId = 'lane';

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

// ---- Lane family (batch 2): Taiko, Lane (DJMax/Beatmania), Arrow (DDR) ----
//
// A lane mode presses a LANE (a drum side, a column, an arrow), not a note — but the run
// still plays judgeChart(chart) (one target per note), so the core judges exactly the
// note the mode picked. laneTarget is the seam: the nearest pending note in the pressed
// mode lane, inside the mode's accept window; the caller then calls the core tapDown on
// that index. A press with no target is a ghost and the note stays pending (it misses
// through the core). Hold release goes through the core tapUp on the held index.

export type LaneModeId = 'taiko' | 'lane' | 'arrow';

export const LANE_MODE_IDS: readonly LaneModeId[] = ['taiko', 'lane', 'arrow'];

export function isLaneMode(m: GameModeId): m is LaneModeId {
	return (LANE_MODE_IDS as readonly string[]).includes(m);
}

export interface LaneObject {
	index: number;
	t: number;
	dur: number;
	kind: 'tap' | 'hold' | 'drag';
	/** Drag (slide) notes: the column the note slides FROM as it falls; `lane` is where it
	 *  lands and is judged. The player drags across columns (or presses the landing column). */
	fromLane?: number;
	/** Mode lane: Taiko 0 = don (red, inner) / 1 = ka (blue, outer); Lane 0..n−1 left→right;
	 *  Arrow 0 ← · 1 ↓ · 2 ↑ · 3 → (the DDR order). */
	lane: number;
}

export interface LaneLayout {
	mode: LaneModeId;
	lanes: number;
	/** quick-261213-industry: judge-bar keyframes (lane mode) — the bar moves/tilts as the
	 *  track's sections change. y = share of field height, tilt = degrees. */
	bar?: { t: number; y: number; tilt: number }[];
	/** Seconds either side of the note time inside which a press can take it. Never wider
	 *  than the core GOOD window, so a press laneTarget accepts is always a core hit. */
	acceptWindow: number;
	objects: LaneObject[];
}

/** Taiko colour from the note's instrument lane: kick / snare (the drum skins) → don
 *  (red, the drum face); pluck / shaker (the bright sounds) → ka (blue, the rim). */
export function taikoColor(instrumentLane: number): 0 | 1 {
	return instrumentLane % 4 < 2 ? 0 : 1;
}

/** Taiko's 不可 (bad) bound, the family's outer window: かんたん/ふつう ≈ ±125ms,
 *  むずかしい/おに ≈ ±108ms. Inside it the core grades 良 = PERFECT (±70) / 可 = GREAT; a
 *  press outside it is refused, like a drum hit between notes. */
export function taikoWindow(difficulty: Difficulty): number {
	return difficulty === 'fever' || difficulty === 'hell' ? 0.108 : 0.125;
}

/** Lane count for the Lane mode: 4 keys on relaxed / standard, 5 on fever, 6 on hell
 *  (the 4K → 5K → 6K ladder of DJMax). */
export function laneCount(difficulty: Difficulty): number {
	return difficulty === 'hell' ? 6 : difficulty === 'fever' ? 5 : 4;
}

/** A hold keeps its lane busy until its tail plus this gap (time to lift the finger). */
export const LANE_RELEASE_GAP = 0.08;

/**
 * Collision-free lane assignment: each note asks for `prefer(i)`; if that lane is busy
 * (a simultaneous note, or a hold still running) it takes the nearest free lane. With
 * one key per lane, a busy lane would be unplayable (the key is already down). Only if
 * every lane is busy does it fall back to the lane that frees first — never drops a note
 * (hit times stay the core chart's, 1:1).
 */
function assignLanes(chart: Chart, lanes: number, prefer: (i: number) => number): number[] {
	const busyUntil = new Array<number>(lanes).fill(-Infinity);
	const out: number[] = [];
	for (let i = 0; i < chart.notes.length; i++) {
		const n = chart.notes[i];
		const want = ((prefer(i) % lanes) + lanes) % lanes;
		let lane = -1;
		for (let d = 0; d < lanes && lane < 0; d++) {
			for (const c of d === 0 ? [want] : [want + d, want - d]) {
				if (c >= 0 && c < lanes && busyUntil[c] < n.t - 1e-6) {
					lane = c;
					break;
				}
			}
		}
		if (lane < 0) lane = busyUntil.indexOf(Math.min(...busyUntil));
		busyUntil[lane] = n.type === 'hold' ? n.t + n.dur + LANE_RELEASE_GAP : n.t;
		out.push(lane);
	}
	return out;
}

function toObjects(chart: Chart, lanes: number[]): LaneObject[] {
	// Trace is a classic-mode skin, so a drag never reaches a lane mode; if one ever did it
	// plays as a hold (same rule as scanLayout).
	return chart.notes.map((n, i) => ({ index: i, t: n.t, dur: n.dur, kind: n.type === 'drag' ? 'hold' : n.type, lane: lanes[i] }));
}

/** Taiko: one track, two colours. No collision avoidance — each colour has two keys
 *  (F/J don, D/K ka) and the drum takes two hands, so a double is a two-hand hit. */
export function taikoLayout(chart: Chart, difficulty: Difficulty): LaneLayout {
	return {
		mode: 'taiko',
		lanes: 2,
		acceptWindow: taikoWindow(difficulty),
		objects: toObjects(chart, chart.notes.map((n) => taikoColor(n.lane)))
	};
}

/** Lane (DJMax/Beatmania): the instrument lane picks a band of columns, a seeded jitter
 *  picks inside it, collisions move to the nearest free column. */
export function laneLayout(chart: Chart, difficulty: Difficulty, songHash: string): LaneLayout {
	const lanes = laneCount(difficulty);
	const rand = mulberry32(chartSeed(songHash, difficulty) ^ 0x1a4e5);
	const prefer = chart.notes.map((n) => Math.floor(((n.lane % 4) + rand()) * (lanes / 4)));
	const assigned = assignLanes(chart, lanes, (i) => prefer[i]);
	const objects = toObjects(chart, assigned);
	// Drag (slide) notes: a melody tap that MOVES to a different column from the previous
	// melody note becomes a slide — the note visibly travels across as it falls and the
	// player drags with it. Density-guarded (one per 2s) and never on a line anchor, so
	// the chart stays readable; judgment is the core's, at the landing column + time.
	let prevMelody = -1;
	let lastDragT = -Infinity;
	for (let i = 0; i < chart.notes.length; i++) {
		const n = chart.notes[i];
		const melody = n.lane % 4 >= 2;
		if (melody && n.type === 'tap' && !n.anchor && prevMelody >= 0) {
			const gap = n.t - chart.notes[prevMelody].t;
			if (gap >= 0.18 && gap <= 1.5 && assigned[i] !== assigned[prevMelody] && n.t - lastDragT >= 2) {
				objects[i] = { ...objects[i], kind: 'drag', fromLane: assigned[prevMelody] };
				lastDragT = n.t;
			}
		}
		if (melody) prevMelody = i;
	}
	// Judge-bar keyframes from section changes: each new section re-seats the bar (height +
	// tilt cycle), so the bar moves around as the track changes. No sections (lyric-est /
	// grid charts) → one resting keyframe, bar still.
	const BAR_Y = [0.86, 0.8, 0.9, 0.83];
	const BAR_TILT = [0, -3, 2.5, -2];
	const bar: { t: number; y: number; tilt: number }[] = [{ t: 0, y: BAR_Y[0], tilt: 0 }];
	let seenSection = chart.notes[0]?.section ?? 0;
	for (const n of chart.notes) {
		const sec = n.section ?? seenSection;
		if (sec !== seenSection) {
			seenSection = sec;
			bar.push({ t: n.t, y: BAR_Y[((sec % 4) + 4) % 4], tilt: BAR_TILT[((sec % 4) + 4) % 4] });
		}
	}
	return { mode: 'lane', lanes, acceptWindow: WINDOW_GOOD, objects, bar };
}

/** Judge-bar position at song time t: smoothstep between keyframes over the 1.5s before
 *  each section change, so the bar glides to its new seat and is settled when notes land. */
export function barStateAt(layout: LaneLayout, t: number): { y: number; tilt: number } {
	const bar = layout.bar;
	if (!bar || bar.length === 0) return { y: 0.86, tilt: 0 };
	let cur = bar[0];
	for (let i = 1; i < bar.length; i++) {
		const next = bar[i];
		if (t < next.t - 1.5) break;
		if (t >= next.t) {
			cur = next;
			continue;
		}
		const u = (t - (next.t - 1.5)) / 1.5;
		const e = u * u * (3 - 2 * u);
		return { y: cur.y + (next.y - cur.y) * e, tilt: cur.tilt + (next.tilt - cur.tilt) * e };
	}
	return { y: cur.y, tilt: cur.tilt };
}

/** Arrow (DDR): four arrows. The instrument lane picks the arrow through a rotation that
 *  turns at every line anchor (seeded), so a phrase keeps its own footwork and the next
 *  phrase moves; jumps (doubles) land on two different arrows. */
export function arrowLayout(chart: Chart, difficulty: Difficulty, songHash: string): LaneLayout {
	const rand = mulberry32(chartSeed(songHash, difficulty) ^ 0xa770);
	let rot = Math.floor(rand() * 4);
	const prefer = chart.notes.map((n, i) => {
		if (n.anchor && i > 0) rot = (rot + 1 + Math.floor(rand() * 3)) % 4;
		return (n.lane % 4) + rot;
	});
	return { mode: 'arrow', lanes: 4, acceptWindow: WINDOW_GOOD, objects: toObjects(chart, assignLanes(chart, 4, (i) => prefer[i])) };
}

export function laneModeLayout(mode: LaneModeId, chart: Chart, difficulty: Difficulty, songHash: string): LaneLayout {
	return mode === 'taiko' ? taikoLayout(chart, difficulty) : mode === 'lane' ? laneLayout(chart, difficulty, songHash) : arrowLayout(chart, difficulty, songHash);
}

/**
 * THE lane seam: the note a press in `lane` at `tapT` (song time incl. calibration)
 * takes — the nearest PENDING note in that mode lane inside the accept window — or −1
 * (a ghost: the note stays pending and later misses through the core). The caller
 * passes the index to the core tapDown, which judges it with the core windows.
 */
export function laneTarget(layout: LaneLayout, run: Run, lane: number, tapT: number): number {
	let best = -1;
	let bestAbs = Infinity;
	for (const o of layout.objects) {
		if (o.lane !== lane || run.notes[o.index]?.state !== 'pending') continue;
		const a = Math.abs(tapT - o.t);
		if (a <= layout.acceptWindow + 1e-9 && a < bestAbs) {
			best = o.index;
			bestAbs = a;
		}
	}
	return best;
}

export interface VisibleLaneNote {
	obj: LaneObject;
	/** Travel progress of the head: 0 = just entered, 1 = ON the judge line (hit moment),
	 *  >1 = past it (late). */
	head: number;
	/** Hold tail progress (same scale); equals head for taps. */
	tail: number;
	holding: boolean;
}

/** Notes to draw at `now`: pending ones within the approach window (until MISS_AFTER
 *  past the line) and held ones (head pinned to the line, tail still travelling). */
export function laneVisible(layout: LaneLayout, run: Run, now: number, approachSec: number): VisibleLaneNote[] {
	const win = approachSec > 0 ? approachSec : 1.6;
	const prog = (t: number) => 1 - (t - now) / win;
	const out: VisibleLaneNote[] = [];
	for (const o of layout.objects) {
		const st = run.notes[o.index]?.state;
		const tailT = o.t + (o.kind === 'hold' ? o.dur : 0);
		if (st === 'holding') {
			out.push({ obj: o, head: 1, tail: Math.min(1, prog(tailT)), holding: true });
		} else if (st === 'pending' && o.t - now <= win && now - o.t <= MISS_AFTER) {
			out.push({ obj: o, head: prog(o.t), tail: prog(tailT), holding: false });
		}
	}
	return out;
}

// ---- keyboard / pad input maps (pure; NpGame owns the listeners) ----

const LANE_KEYS: Record<number, readonly string[]> = {
	4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
	5: ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK'],
	6: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL']
};

/** The key labels per lane (for the on-screen hints), in lane order. */
export function laneKeyLabels(layout: LaneLayout): string[] {
	if (layout.mode === 'taiko') return ['F J', 'D K'];
	if (layout.mode === 'arrow') return ['A', 'S', 'W', 'D'];
	return (LANE_KEYS[layout.lanes] ?? LANE_KEYS[4]).map((c) => (c === 'Space' ? 'Space' : c.slice(3)));
}

/** KeyboardEvent.code → mode lane, or −1. Taiko: F/J don (inner), D/K ka (outer) — the
 *  standard two-hand drum layout. Lane: the DJMax home-row keys. Arrow: arrow keys + WASD. */
export function keyLane(layout: LaneLayout, code: string): number {
	if (layout.mode === 'taiko') return code === 'KeyF' || code === 'KeyJ' ? 0 : code === 'KeyD' || code === 'KeyK' ? 1 : -1;
	if (layout.mode === 'arrow') {
		const m: Record<string, number> = { ArrowLeft: 0, ArrowDown: 1, ArrowUp: 2, ArrowRight: 3, KeyA: 0, KeyS: 1, KeyW: 2, KeyD: 3 };
		return m[code] ?? -1;
	}
	return (LANE_KEYS[layout.lanes] ?? LANE_KEYS[4]).indexOf(code);
}

/** Gamepad (standard mapping) button → mode lane, or −1. Arrow: the d-pad (12 ↑ 13 ↓
 *  14 ← 15 →) — dance pads present as a d-pad. Taiko: face A/B = don, shoulders LB/RB =
 *  ka. Lane: d-pad ← ↓ ↑ → then face X/A (the first `lanes` of them). */
export function padButtonLane(layout: LaneLayout, button: number): number {
	if (layout.mode === 'arrow') return button === 14 ? 0 : button === 13 ? 1 : button === 12 ? 2 : button === 15 ? 3 : -1;
	if (layout.mode === 'taiko') return button === 0 || button === 1 ? 0 : button === 4 || button === 5 ? 1 : -1;
	const order = [14, 13, 12, 15, 2, 0, 1, 3];
	const k = order.indexOf(button);
	return k >= 0 && k < layout.lanes ? k : -1;
}

// ---- family fail semantics ----
//
// Classic / Circle / Scan / Lane / Arrow keep the core HP: in a challenge run, HP 0 ends
// the round mid-song — DDR's life bar and Beatmania's HARD gauge work the same way.
// Taiko's soul gauge (魂ゲージ) is different: it never stops the song; it fills with good
// hits, drains on misses, and the round CLEARS only if the gauge stands at the norma
// line when the song ends. That is a reading of the core stats, not a core change.

/** Norma line per difficulty (the gauge share needed to clear). */
export function taikoNorma(difficulty: Difficulty): number {
	return difficulty === 'relaxed' ? 0.5 : difficulty === 'standard' ? 0.6 : difficulty === 'fever' ? 0.7 : 0.8;
}

/** Soul gauge 0..1 from the core stats: 良 (perfect) +1, 可 (great/good) +½, 不可 (miss)
 *  −1, over the playable notes (seek-skipped ones excluded), scaled so ~80% 良 fills it. */
export function soulGauge(st: RunStats): number {
	const playable = st.total - (st.settled - st.resolved);
	if (playable <= 0) return 0;
	const raw = (st.counts.perfect + 0.5 * (st.counts.great + st.counts.good) - st.counts.miss) / playable;
	return Math.min(1, Math.max(0, raw * 1.25));
}

/** The run stats a mode reports: the core's, except Taiko's fail = end-of-song norma and
 *  its gauge rides in `hp` (0..100) so the HUD bar shows the soul gauge. */
export function modeRunStats(mode: GameModeId, run: Run): RunStats {
	const st = runStats(run);
	if (mode !== 'taiko') return st;
	const soul = soulGauge(st);
	return {
		...st,
		hp: run.challenge ? Math.round(soul * 100) : 100,
		failed: run.challenge && st.complete && soul < taikoNorma(run.difficulty)
	};
}
