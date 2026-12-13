// quick-261130-modes: Song Beat game-mode pins (todo §驗收). Each pin FAILS if the seam
// breaks: (1) every mode's hit timing equals the ONE core chart (consistency),
// (2) the same fixture song plays head-to-tail in Circle and Scan modes through the
// shared run API, (3) Scan's soul — a tap counts only while the scan line is on the
// note, (4) the engine-unchanged gate: modes never mutate or fork the core chart.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { LyricLine } from '$lib/services/lrc';
import {
	generateChart,
	createRun,
	tapDown,
	tapUp,
	advanceRun,
	runStats,
	DIFFICULTIES,
	WINDOW_PERFECT,
	type Chart
} from './songbeat';
import {
	GAME_MODES,
	DEFAULT_GAME_MODE,
	parseGameMode,
	modeBestHash,
	judgeChart,
	circleLayout,
	circleVisible,
	sliderPoint,
	insideFollow,
	angleDelta,
	spinnerStalled,
	scanLayout,
	scanLineY,
	scanAccepts,
	scanVisible,
	scanPage,
	FIELD_MIN,
	FIELD_MAX,
	SPINNER_MIN_DUR,
	LANE_MODE_IDS,
	isLaneMode,
	laneModeLayout,
	laneTarget,
	laneVisible,
	laneCount,
	laneLayout,
	barStateAt,
	taikoColor,
	taikoWindow,
	taikoNorma,
	soulGauge,
	modeRunStats,
	keyLane,
	padButtonLane,
	laneKeyLabels,
	LANE_RELEASE_GAP,
	type LaneLayout
} from './songbeat-modes';
import { analyzeSamples, ANALYSIS_RATE } from './songbeat-audio';

const HASH = 'abcdef0123456789abcdef0123456789';

/** Fixture song: fast sung lines (fills → taps), sustained lines (holds, incl. one long
 *  enough to be a spinner), and a repeated chorus line (chorus doubles on fever/hell). */
function fixtureLines(): LyricLine[] {
	const fast = ['明月幾時有把酒問青天呀', '不知天上宮闕今夕何年呀', '我欲乘風歸去又恐瓊樓呀', '玉宇高處不勝寒起舞弄呀'];
	const lines: LyricLine[] = [];
	let t = 1;
	for (let round = 0; round < 2; round++) {
		for (const text of fast) {
			lines.push({ time: t, text });
			t += 4;
		}
		lines.push({ time: t, text: '啊啊' }); // sustained → hold (slider)
		t += 2.5;
		lines.push({ time: t, text: '長長長' }); // sustained, long → spinner-length hold
		t += 6;
		lines.push({ time: t, text: '但願人長久千里共嬋娟呀' }); // chorus (repeats)
		t += 4;
	}
	return lines;
}
const DURATION = 120;

function fixtureChart(d: (typeof DIFFICULTIES)[number] = 'standard'): Chart {
	return generateChart(fixtureLines(), DURATION, d, HASH);
}

describe('mode registry (simple default, opt-in detail)', () => {
	it('lane is the first and default mode (quick-261213-industry); saved choices still win', () => {
		expect(GAME_MODES[0].id).toBe('lane');
		expect(DEFAULT_GAME_MODE).toBe('lane');
		expect(parseGameMode(null)).toBe('lane');
		expect(parseGameMode('nonsense')).toBe('lane');
		expect(parseGameMode('classic')).toBe('classic');
		expect(parseGameMode('scan')).toBe('scan');
		expect(GAME_MODES.map((m) => m.id)).toEqual(['lane', 'classic', 'circle', 'scan', 'taiko', 'arrow']);
		expect(parseGameMode('taiko')).toBe('taiko');
		expect(LANE_MODE_IDS.every((m) => isLaneMode(m))).toBe(true);
		expect(isLaneMode('scan') || isLaneMode('classic') || isLaneMode('circle')).toBe(false);
	});
	it('bests stay per mode; classic keeps the bare hash (existing bests survive)', () => {
		expect(modeBestHash(HASH, 'classic')).toBe(HASH);
		expect(modeBestHash(HASH, 'circle')).not.toBe(modeBestHash(HASH, 'scan'));
		expect(modeBestHash(HASH, 'circle')).not.toBe(HASH);
	});
});

describe('fixture sanity', () => {
	it('has taps, slider holds and spinner holds', () => {
		const c = fixtureChart();
		expect(c.notes.some((n) => n.type === 'tap')).toBe(true);
		expect(c.notes.some((n) => n.type === 'hold' && n.dur < SPINNER_MIN_DUR)).toBe(true);
		expect(c.notes.some((n) => n.type === 'hold' && n.dur >= SPINNER_MIN_DUR)).toBe(true);
	});
});

describe('SONGBEAT-MODES consistency: every mode maps the ONE core chart 1:1', () => {
	for (const d of DIFFICULTIES) {
		it(`circle + scan hit times equal the core chart (${d})`, () => {
			const chart = fixtureChart(d);
			const circ = circleLayout(chart, d, HASH);
			const scan = scanLayout(chart, d, HASH);
			const jc = judgeChart(chart);
			expect(circ.objects.length).toBe(chart.notes.length);
			expect(scan.objects.length).toBe(chart.notes.length);
			chart.notes.forEach((n, i) => {
				expect(circ.objects[i].index).toBe(i);
				expect(circ.objects[i].t).toBe(n.t);
				expect(circ.objects[i].dur).toBe(n.dur);
				expect(circ.objects[i].kind === 'circle').toBe(n.type === 'tap');
				expect(scan.objects[i].index).toBe(i);
				expect(scan.objects[i].t).toBe(n.t);
				expect(scan.objects[i].kind).toBe(n.type);
				expect(jc.notes[i]).toEqual({ ...n, lane: i });
			});
			// Circle hit times and Scan hit times are the same instants.
			expect(circ.objects.map((o) => o.t)).toEqual(scan.objects.map((o) => o.t));
		});
	}

	it('a scan note sits exactly where the line is at its hit moment', () => {
		const chart = fixtureChart('fever');
		const scan = scanLayout(chart, 'fever', HASH);
		for (const o of scan.objects) expect(scanLineY(o.t, scan.period)).toBeCloseTo(o.y, 9);
	});

	it('layouts are deterministic and stay inside the field', () => {
		const chart = fixtureChart('hell');
		expect(circleLayout(chart, 'hell', HASH)).toEqual(circleLayout(chart, 'hell', HASH));
		expect(scanLayout(chart, 'hell', HASH)).toEqual(scanLayout(chart, 'hell', HASH));
		for (const o of circleLayout(chart, 'hell', HASH).objects) {
			for (const v of [o.x, o.y, o.path?.cx ?? 0.5, o.path?.cy ?? 0.5, o.path?.ex ?? 0.5, o.path?.ey ?? 0.5]) {
				expect(v).toBeGreaterThanOrEqual(FIELD_MIN);
				expect(v).toBeLessThanOrEqual(FIELD_MAX);
			}
		}
		for (const o of scanLayout(chart, 'hell', HASH).objects) {
			expect(o.x).toBeGreaterThanOrEqual(FIELD_MIN);
			expect(o.x).toBeLessThanOrEqual(FIELD_MAX);
			expect(o.y).toBeGreaterThanOrEqual(0);
			expect(o.y).toBeLessThanOrEqual(1);
		}
	});
});

/** Play a run head-to-tail with perfect input through the shared core API. `accept`
 *  is the mode's gate for a press (Scan: the line rule). */
function playThrough(chart: Chart, accept: (i: number, t: number) => boolean) {
	const run = createRun(judgeChart(chart), 'standard', true);
	const order = chart.notes.map((n, i) => ({ i, t: n.t })).toSorted((a, b) => a.t - b.t || a.i - b.i);
	for (const { i, t } of order) {
		advanceRun(run, t - 0.001);
		expect(accept(i, t)).toBe(true);
		const out = tapDown(run, i, t);
		expect(out.kind).toBe('hit');
		expect(out.index).toBe(i);
	}
	for (const [i, n] of chart.notes.entries()) if (n.type === 'hold') tapUp(run, i, n.t + n.dur);
	advanceRun(run, DURATION);
	return runStats(run);
}

describe('SONGBEAT-MODES head-to-tail play on the same fixture song', () => {
	it('Circle mode: every object judged, complete, all perfect, full combo', () => {
		const chart = fixtureChart();
		const st = playThrough(chart, () => true);
		expect(st.complete).toBe(true);
		expect(st.counts.perfect).toBe(chart.notes.length);
		expect(st.maxCombo).toBe(chart.notes.length);
		expect(st.failed).toBe(false);
	});
	it('Scan mode: every tap passes the line gate, complete, all perfect', () => {
		const chart = fixtureChart();
		const scan = scanLayout(chart, 'standard', HASH);
		const st = playThrough(chart, (i, t) => scanAccepts(scan, scan.objects[i], t));
		expect(st.complete).toBe(true);
		expect(st.counts.perfect).toBe(chart.notes.length);
	});
	it('both modes score the same song identically (one score language)', () => {
		const chart = fixtureChart();
		const scan = scanLayout(chart, 'standard', HASH);
		expect(playThrough(chart, () => true).score).toBe(playThrough(chart, (i, t) => scanAccepts(scan, scan.objects[i], t)).score);
	});
	it('missing everything ends a challenge run as failed — same fail semantics as pads', () => {
		const run = createRun(judgeChart(fixtureChart()), 'standard', true);
		advanceRun(run, DURATION);
		const st = runStats(run);
		expect(st.failed).toBe(true);
		expect(st.combo).toBe(0);
	});
});

describe('SONGBEAT-MODES Scan judgment follows the LINE, not the touch point', () => {
	const chart = fixtureChart();
	const scan = scanLayout(chart, 'standard', HASH);
	const o = scan.objects.find((x) => x.kind === 'tap' && x.t > scan.period * 2)!;

	it('a tap while the line is on the note counts (perfect band)', () => {
		expect(scanAccepts(scan, o, o.t)).toBe(true);
		expect(scanAccepts(scan, o, o.t - WINDOW_PERFECT)).toBe(true);
		expect(scanAccepts(scan, o, o.t + WINDOW_PERFECT)).toBe(true);
	});
	it('a tap while the line is away from the note is refused', () => {
		expect(scanAccepts(scan, o, o.t - 0.5)).toBe(false);
		expect(scanAccepts(scan, o, o.t + 0.5)).toBe(false);
	});
	it('the line crossing the same height on ANOTHER sweep is refused', () => {
		// The mirror pass: the line returns to the same y one reflection later.
		const page = scanPage(o.t, scan.period);
		const pageStart = page * scan.period;
		const mirrorT = 2 * (pageStart + scan.period) - o.t; // same y on the next (reversed) sweep
		expect(scanLineY(mirrorT, scan.period)).toBeCloseTo(o.y, 9);
		expect(Math.abs(mirrorT - o.t)).toBeGreaterThan(0.2);
		expect(scanAccepts(scan, o, mirrorT)).toBe(false);
	});
	it('a refused tap leaves the note pending; it then misses through the core', () => {
		const run = createRun(judgeChart(chart), 'standard', false);
		const early = o.t - 0.5;
		if (!scanAccepts(scan, o, early)) {
			/* caller path: refused → ghost, core never called */
		}
		expect(run.notes[o.index].state).toBe('pending');
		advanceRun(run, o.t + 0.3);
		expect(run.notes[o.index].state).toBe('missed');
	});
	it('scanVisible shows the current page and never a resolved note', () => {
		const run = createRun(judgeChart(chart), 'standard', false);
		const vis = scanVisible(scan, run, o.t - 0.1);
		expect(vis.some((v) => v.obj.index === o.index)).toBe(true);
		tapDown(run, o.index, o.t);
		expect(scanVisible(scan, run, o.t - 0.1).some((v) => v.obj.index === o.index)).toBe(false);
	});
});

describe('Circle mode mechanics', () => {
	const chart = fixtureChart();
	const lay = circleLayout(chart, 'standard', HASH);
	it('holds become sliders (short) or spinners (long)', () => {
		for (const o of lay.objects) {
			const n = chart.notes[o.index];
			if (n.type === 'hold') expect(o.kind).toBe(n.dur >= SPINNER_MIN_DUR ? 'spinner' : 'slider');
		}
	});
	it('the approach ring meets the circle border exactly at the hit moment (grow-out law)', () => {
		const run = createRun(judgeChart(chart), 'standard', false);
		const o = lay.objects.find((x) => x.kind === 'circle')!;
		const v = circleVisible(lay, run, o.t, 1.6).find((x) => x.obj.index === o.index)!;
		expect(v.ring.scale).toBe(1);
		expect(v.ring.atBorder).toBe(true);
	});
	it('slider path runs head → tail; follow circle tracks the ball', () => {
		const s = lay.objects.find((x) => x.kind === 'slider')!;
		expect(sliderPoint(s, 0)).toEqual({ x: s.x, y: s.y });
		const end = sliderPoint(s, 1);
		expect(end.x).toBeCloseTo(s.path!.ex, 9);
		expect(end.y).toBeCloseTo(s.path!.ey, 9);
		const mid = sliderPoint(s, 0.5);
		const W = 300;
		const H = 300;
		expect(insideFollow(s, s.t + s.dur / 2, mid.x * W, mid.y * H, W, H, 28)).toBe(true);
		expect(insideFollow(s, s.t + s.dur / 2, mid.x * W + 200, mid.y * H, W, H, 28)).toBe(false);
	});
	it('spinner helpers: wrapped angle delta + stall rule', () => {
		expect(angleDelta(3, -3)).toBeCloseTo(2 * Math.PI - 6, 9);
		expect(angleDelta(0, 0.5)).toBeCloseTo(0.5, 9);
		expect(spinnerStalled(10, 10.4)).toBe(false);
		expect(spinnerStalled(10, 10.6)).toBe(true);
	});
});

describe('SONGBEAT-MODES engine-unchanged gate', () => {
	it('modes never mutate the core chart', () => {
		const chart = fixtureChart('fever');
		const before = JSON.stringify(chart);
		judgeChart(chart);
		circleLayout(chart, 'fever', HASH);
		scanLayout(chart, 'fever', HASH);
		expect(JSON.stringify(chart)).toBe(before);
	});
	it('the core does not depend on the mode layer (modes are a layer above it)', () => {
		const core = readFileSync(new URL('./songbeat.ts', import.meta.url), 'utf8');
		expect(core).not.toMatch(/songbeat-modes/);
	});
});

// Any song × any mode: an instrumental (no lyrics at all) charted by the audio engine
// plays head-to-tail in Circle and Scan through the same run API — modes read the ONE
// chart whatever produced it (lyrics, audio, or both).
function instrumentalChart(): Chart {
	const SR = ANALYSIS_RATE;
	const x = new Float32Array(Math.round(16 * SR));
	const melody = [60, 64, 67, 72, 67, 64];
	for (let k = 0; k < 30; k++) {
		const f = 440 * 2 ** ((melody[k % 6] - 69) / 12);
		const s0 = Math.round((0.5 + k * 0.5) * SR);
		const n = Math.round(0.3 * SR);
		for (let i = 0; i < n && s0 + i < x.length; i++) {
			const tt = i / SR;
			const env = Math.min(1, i / 40) * Math.exp(-tt * 6) * Math.min(1, (n - i) / (0.03 * SR));
			x[s0 + i] += 0.3 * env * (Math.sin(2 * Math.PI * f * tt) + 0.5 * Math.sin(4 * Math.PI * f * tt));
		}
	}
	return generateChart([], 16, 'standard', HASH, undefined, analyzeSamples(x, SR));
}

describe('SONGBEAT-MODES any song × any mode (music-only chart)', { timeout: 30_000 }, () => {
	it('an instrumental with no lyrics charts and plays head-to-tail in Circle and Scan', () => {
		const chart = instrumentalChart();
		expect(chart.notes.length).toBeGreaterThan(10);
		const circle = circleLayout(chart, 'standard', HASH);
		const scan = scanLayout(chart, 'standard', HASH);
		expect(circle.objects.map((o) => o.t)).toEqual(chart.notes.map((n) => n.t));
		expect(scan.objects.map((o) => o.t)).toEqual(chart.notes.map((n) => n.t));
		const c = playThrough(chart, () => true);
		const s = playThrough(chart, (i, t) => scanAccepts(scan, scan.objects[i], t));
		expect(c.complete && s.complete).toBe(true);
		expect(c.counts.perfect).toBe(chart.notes.length);
		expect(s.counts.perfect).toBe(chart.notes.length);
		expect(s.score).toBe(c.score);
	});
});

// The page seam: NpGame must offer the modes, judge positional modes over judgeChart,
// and run THE line gate before the core tapDown in Scan mode. If the wiring is lost the
// modes silently fall back to pads or judge off-line taps — this fails the deploy gate.
describe('SONGBEAT-MODES NpGame wiring', () => {
	const src = readFileSync(new URL('../components/NpGame.svelte', import.meta.url), 'utf8');
	it('the picker lists every registered mode and the mode persists under its own key', () => {
		expect(src).toMatch(/#each GAME_MODES as m/);
		expect(src).toMatch(/lsSet\(GAME_MODE_KEY, gameMode\)/);
		expect(src).toMatch(/SongBeatCircleMode/);
		expect(src).toMatch(/SongBeatScanMode/);
	});
	it('positional modes judge over judgeChart; classic keeps the plain chart', () => {
		expect(src).toMatch(/runChart = mode === 'classic' \? ch : judgeChart\(ch\)/);
		expect(src).toMatch(/createRun\(runChart/);
	});
	it('Scan mode gates a press on scanAccepts BEFORE the core tapDown', () => {
		const body = src.slice(src.indexOf('function objDown'));
		const gate = body.indexOf('scanAccepts(');
		const judge = body.indexOf('tapDown(run, index');
		expect(gate).toBeGreaterThan(-1);
		expect(judge).toBeGreaterThan(gate);
		expect(body.slice(gate, judge)).toMatch(/if \(lineOk\)/);
	});
	it('bests and parked runs are kept per mode', () => {
		expect(src).toMatch(/modeBestHash\(songHash, gameMode\)/);
		expect(src).toMatch(/\|\$\{mode\}`/);
		expect(src).toMatch(/parseGameMode\(parts\[8\]/);
	});
});


// ================= batch 2: the lane family (Taiko / Lane / Arrow) =================
// Same pins as batch 1, per mode: hit times == the core chart; the fixture song and the
// instrumental music-only chart play head-to-tail through laneTarget + the core run API;
// the family's judgment window and fail semantics; NpGame wiring.

/** Play a lane-mode run head-to-tail with perfect input: every press goes through THE seam
 *  (laneTarget) and then the core tapDown on the index it returns. Holds release at the tail. */
function playLanes(chart: Chart, lay: LaneLayout, challenge = true) {
	const run = createRun(judgeChart(chart), 'standard', challenge);
	const order = lay.objects.toSorted((a, b) => a.t - b.t || a.index - b.index);
	for (const o of order) {
		advanceRun(run, o.t - 0.001);
		const idx = laneTarget(lay, run, o.lane, o.t);
		expect(idx).toBeGreaterThan(-1);
		expect(lay.objects[idx].lane).toBe(o.lane);
		expect(lay.objects[idx].t).toBe(o.t);
		const out = tapDown(run, idx, o.t);
		expect(out.kind).toBe('hit');
		expect(out.index).toBe(idx);
	}
	for (const o of lay.objects) if (o.kind === 'hold') tapUp(run, o.index, o.t + o.dur);
	advanceRun(run, DURATION);
	return run;
}

/** One key per lane: no lane may hold two notes at the same instant or a note inside a
 *  running hold (+ release gap) — that note would be unplayable. */
function collisions(lay: LaneLayout): number {
	let bad = 0;
	const by = new Map<number, typeof lay.objects>();
	for (const o of lay.objects) by.set(o.lane, [...(by.get(o.lane) ?? []), o]);
	for (const list of by.values()) {
		const s = list.toSorted((a, b) => a.t - b.t);
		for (let i = 1; i < s.length; i++) {
			const p = s[i - 1];
			const busy = p.kind === 'hold' ? p.t + p.dur + LANE_RELEASE_GAP : p.t;
			if (s[i].t <= busy + 1e-6 && !(p.kind === 'tap' && s[i].t > p.t)) bad++;
		}
	}
	return bad;
}

describe('SONGBEAT-MODES lane family: hit times == the core chart', () => {
	for (const mode of LANE_MODE_IDS) {
		for (const d of DIFFICULTIES) {
			it(`${mode} maps every core note 1:1 (${d})`, () => {
				const chart = fixtureChart(d);
				const lay = laneModeLayout(mode, chart, d, HASH);
				expect(lay.objects.length).toBe(chart.notes.length);
				chart.notes.forEach((n, i) => {
					expect(lay.objects[i].index).toBe(i);
					expect(lay.objects[i].t).toBe(n.t);
					expect(lay.objects[i].dur).toBe(n.dur);
					// quick-261213-industry: lane mode may re-voice a melody tap as a drag
					// (slide) — same time/dur/judgment, different gesture. Nothing else changes kind.
					if (mode === 'lane' && n.type === 'tap') expect(['tap', 'drag']).toContain(lay.objects[i].kind);
					else expect(lay.objects[i].kind).toBe(n.type === 'drag' ? 'hold' : n.type);
					expect(lay.objects[i].lane).toBeGreaterThanOrEqual(0);
					expect(lay.objects[i].lane).toBeLessThan(lay.lanes);
				});
				expect(laneModeLayout(mode, chart, d, HASH)).toEqual(lay); // deterministic
				expect(lay.acceptWindow).toBeLessThanOrEqual(0.2 + 1e-9); // never wider than core GOOD
			});
		}
	}
	it('lane counts follow the 4K → 5K → 6K ladder; arrow is 4, taiko is 2 colours', () => {
		expect(DIFFICULTIES.map(laneCount)).toEqual([4, 4, 5, 6]);
		const c = fixtureChart('hell');
		expect(laneModeLayout('lane', c, 'hell', HASH).lanes).toBe(6);
		expect(new Set(laneModeLayout('lane', c, 'hell', HASH).objects.map((o) => o.lane)).size).toBeGreaterThanOrEqual(5);
		expect(laneModeLayout('arrow', c, 'hell', HASH).lanes).toBe(4);
		expect(laneModeLayout('taiko', c, 'hell', HASH).lanes).toBe(2);
	});
	it('taiko colour comes from the instrument lane (kick/snare = don red, pluck/shaker = ka blue)', () => {
		expect([0, 1, 2, 3].map(taikoColor)).toEqual([0, 0, 1, 1]);
		const chart = fixtureChart('fever');
		const lay = laneModeLayout('taiko', chart, 'fever', HASH);
		chart.notes.forEach((n, i) => expect(lay.objects[i].lane).toBe(taikoColor(n.lane)));
		expect(new Set(lay.objects.map((o) => o.lane)).size).toBe(2);
	});
	it('lane + arrow layouts are collision-free (one key per lane stays playable)', () => {
		for (const d of DIFFICULTIES) {
			const chart = fixtureChart(d);
			expect(collisions(laneModeLayout('lane', chart, d, HASH))).toBe(0);
			expect(collisions(laneModeLayout('arrow', chart, d, HASH))).toBe(0);
		}
	});
});

describe('SONGBEAT-MODES lane family head-to-tail on the same fixture song', () => {
	for (const mode of LANE_MODE_IDS) {
		it(`${mode}: every note judged through laneTarget + core, complete, all perfect, full combo`, () => {
			const chart = fixtureChart();
			const run = playLanes(chart, laneModeLayout(mode, chart, 'standard', HASH));
			const st = modeRunStats(mode, run);
			expect(st.complete).toBe(true);
			expect(st.counts.perfect).toBe(chart.notes.length);
			expect(st.maxCombo).toBe(chart.notes.length);
			expect(st.failed).toBe(false);
		});
	}
	it('every lane mode scores the song exactly like Circle mode (one score language)', () => {
		const chart = fixtureChart();
		const circle = playThrough(chart, () => true).score;
		for (const mode of LANE_MODE_IDS) expect(runStats(playLanes(chart, laneModeLayout(mode, chart, 'standard', HASH))).score).toBe(circle);
	});
	it('an instrumental music-only chart plays head-to-tail in Taiko, Lane and Arrow', { timeout: 30_000 }, () => {
		const chart = instrumentalChart();
		expect(chart.notes.length).toBeGreaterThan(10);
		for (const mode of LANE_MODE_IDS) {
			const lay = laneModeLayout(mode, chart, 'standard', HASH);
			expect(lay.objects.map((o) => o.t)).toEqual(chart.notes.map((n) => n.t));
			const st = modeRunStats(mode, playLanes(chart, lay));
			expect(st.complete).toBe(true);
			expect(st.counts.perfect).toBe(chart.notes.length);
		}
	});
});

describe('SONGBEAT-MODES lane family judgment: the lane, the window, the hold', () => {
	const chart = fixtureChart();
	it('a press in the WRONG lane is a ghost; the note stays pending, then misses through the core', () => {
		for (const mode of LANE_MODE_IDS) {
			const lay = laneModeLayout(mode, chart, 'standard', HASH);
			const run = createRun(judgeChart(chart), 'standard', false);
			const o = lay.objects.find((x) => x.kind === 'tap' && !lay.objects.some((y) => y !== x && Math.abs(y.t - x.t) < 0.25))!;
			const wrong = (o.lane + 1) % lay.lanes;
			expect(laneTarget(lay, run, wrong, o.t)).toBe(-1);
			expect(laneTarget(lay, run, o.lane, o.t)).toBe(o.index);
			advanceRun(run, o.t + 0.3);
			expect(run.notes[o.index].state).toBe('missed');
		}
	});
	it('Taiko refuses a press outside the 不可 window (±125ms easy / ±108ms hard); Lane/Arrow use the core GOOD window', () => {
		expect(taikoWindow('relaxed')).toBe(0.125);
		expect(taikoWindow('hell')).toBe(0.108);
		const tk = laneModeLayout('taiko', chart, 'standard', HASH);
		const ln = laneModeLayout('lane', chart, 'standard', HASH);
		const run = createRun(judgeChart(chart), 'standard', false);
		const o = tk.objects.find((x) => x.kind === 'tap' && !tk.objects.some((y) => y !== x && Math.abs(y.t - x.t) < 0.4))!;
		expect(laneTarget(tk, run, o.lane, o.t + 0.12)).toBe(o.index);
		expect(laneTarget(tk, run, o.lane, o.t + 0.16)).toBe(-1);
		const lo = ln.objects[o.index];
		expect(laneTarget(ln, run, lo.lane, lo.t + 0.16)).toBe(o.index);
		expect(laneTarget(ln, run, lo.lane, lo.t + 0.25)).toBe(-1);
	});
	it('a taken note is never taken twice (resolved notes leave the seam)', () => {
		const lay = laneModeLayout('lane', chart, 'standard', HASH);
		const run = createRun(judgeChart(chart), 'standard', false);
		const o = lay.objects.find((x) => x.kind === 'tap' && !lay.objects.some((y) => y !== x && y.lane === x.lane && Math.abs(y.t - x.t) < 0.4))!;
		tapDown(run, laneTarget(lay, run, o.lane, o.t), o.t);
		expect(laneTarget(lay, run, o.lane, o.t + 0.01)).toBe(-1);
	});
	it('a hold (drumroll / long note / freeze) released early breaks through the core', () => {
		const lay = laneModeLayout('arrow', chart, 'standard', HASH);
		const run = createRun(judgeChart(chart), 'standard', false);
		const h = lay.objects.find((x) => x.kind === 'hold')!;
		advanceRun(run, h.t - 0.001);
		tapDown(run, laneTarget(lay, run, h.lane, h.t), h.t);
		expect(run.notes[h.index].state).toBe('holding');
		expect(laneVisible(lay, run, h.t + 0.1, 1.6).find((v) => v.obj.index === h.index)?.holding).toBe(true);
		tapUp(run, h.index, h.t + h.dur * 0.2);
		expect(run.notes[h.index].broke).toBe(true);
	});
	it('laneVisible: the head reaches the judge line (progress 1) exactly at the hit moment', () => {
		const lay = laneModeLayout('lane', chart, 'standard', HASH);
		const run = createRun(judgeChart(chart), 'standard', false);
		const o = lay.objects.find((x) => x.kind === 'tap')!;
		const v = laneVisible(lay, run, o.t, 1.6).find((x) => x.obj.index === o.index)!;
		expect(v.head).toBe(1);
		expect(laneVisible(lay, run, o.t - 1.6, 1.6).find((x) => x.obj.index === o.index)?.head).toBeCloseTo(0, 9);
		expect(laneVisible(lay, run, o.t - 1.7, 1.6).some((x) => x.obj.index === o.index)).toBe(false);
	});
});

describe('SONGBEAT-MODES lane family fail semantics follow the family', () => {
	it('Lane / Arrow keep the core life bar: a challenge run of misses fails MID-song', () => {
		const chart = fixtureChart();
		const run = createRun(judgeChart(chart), 'standard', true);
		const mid = chart.notes[Math.floor(chart.notes.length * 0.6)].t;
		advanceRun(run, mid);
		expect(modeRunStats('lane', run).failed).toBe(true);
		expect(modeRunStats('arrow', run).failed).toBe(true);
	});
	it('Taiko never stops mid-song: the soul gauge decides at the end against the norma', () => {
		const chart = fixtureChart();
		const run = createRun(judgeChart(chart), 'standard', true);
		const mid = chart.notes[Math.floor(chart.notes.length * 0.6)].t;
		advanceRun(run, mid);
		expect(runStats(run).failed).toBe(true); // the core alone would have failed it
		expect(modeRunStats('taiko', run).failed).toBe(false); // Taiko plays on
		advanceRun(run, DURATION);
		const end = modeRunStats('taiko', run);
		expect(end.complete).toBe(true);
		expect(end.failed).toBe(true); // all misses: below the norma at the end
		expect(end.hp).toBe(0);
	});
	it('Taiko clears a good run; the gauge rides in hp; casual never fails', () => {
		const chart = fixtureChart();
		const lay = laneModeLayout('taiko', chart, 'standard', HASH);
		const st = modeRunStats('taiko', playLanes(chart, lay, true));
		expect(st.failed).toBe(false);
		expect(st.hp).toBe(100);
		const casual = createRun(judgeChart(chart), 'standard', false);
		advanceRun(casual, DURATION);
		expect(modeRunStats('taiko', casual).failed).toBe(false);
		expect(DIFFICULTIES.map(taikoNorma)).toEqual([0.5, 0.6, 0.7, 0.8]);
	});
	it('soul gauge: 良 fills, 可 half, 不可 drains; 80% 良 + 20% 不可 sits below the standard norma', () => {
		const st = (p: number, g: number, m: number) => soulGauge({ total: p + g + m, resolved: p + g + m, settled: p + g + m, counts: { perfect: p, great: g, good: 0, miss: m } } as never);
		expect(st(10, 0, 0)).toBe(1);
		expect(st(8, 0, 2)).toBeCloseTo(0.75, 9);
		expect(st(8, 0, 2)).toBeGreaterThan(taikoNorma('standard'));
		expect(st(6, 0, 4)).toBeLessThan(taikoNorma('standard'));
		expect(st(0, 10, 0)).toBeCloseTo(0.625, 9);
		expect(st(0, 0, 10)).toBe(0);
	});
});

describe('SONGBEAT-MODES lane family input maps (keyboard, touch, pad)', () => {
	const chart = fixtureChart('hell');
	const tk = laneModeLayout('taiko', chart, 'hell', HASH);
	const ar = laneModeLayout('arrow', chart, 'hell', HASH);
	it('Taiko: F/J don, D/K ka; Arrow: arrow keys + WASD in DDR order; Lane: home-row per lane count', () => {
		expect(['KeyF', 'KeyJ', 'KeyD', 'KeyK', 'KeyA'].map((c) => keyLane(tk, c))).toEqual([0, 0, 1, 1, -1]);
		expect(['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'KeyW', 'KeyQ'].map((c) => keyLane(ar, c))).toEqual([0, 1, 2, 3, 2, -1]);
		for (const d of DIFFICULTIES) {
			const ln = laneModeLayout('lane', fixtureChart(d), d, HASH);
			const labels = laneKeyLabels(ln);
			expect(labels.length).toBe(ln.lanes);
			const hits = ['KeyS', 'KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK', 'KeyL'].map((c) => keyLane(ln, c)).filter((x) => x >= 0);
			expect(hits.toSorted()).toEqual([...Array(ln.lanes).keys()]);
		}
	});
	it('gamepad: the d-pad drives Arrow (dance pads), every lane mode reaches every lane', () => {
		expect([14, 13, 12, 15, 0].map((b) => padButtonLane(ar, b))).toEqual([0, 1, 2, 3, -1]);
		for (const lay of [tk, ar, laneModeLayout('lane', chart, 'hell', HASH)]) {
			const reach = new Set([...Array(17).keys()].map((b) => padButtonLane(lay, b)).filter((x) => x >= 0));
			expect(reach.size).toBe(lay.lanes);
		}
	});
});

describe('SONGBEAT-MODES lane family NpGame wiring', () => {
	const src = readFileSync(new URL('../components/NpGame.svelte', import.meta.url), 'utf8');
	it('renders the three lane-family modes from one shared layout', () => {
		expect(src).toMatch(/SongBeatTaikoMode/);
		expect(src).toMatch(/SongBeatLaneMode/);
		expect(src).toMatch(/SongBeatArrowMode/);
		expect(src).toMatch(/laneModeLayout\(gameMode, chart, beat\.difficulty, songHash\)/);
	});
	it('a lane press goes through laneTarget BEFORE the core tapDown; release through tapUp on the held index', () => {
		const body = src.slice(src.indexOf('function laneDown'));
		const seam = body.indexOf('laneTarget(');
		const judge = body.indexOf('tapDown(run, idx');
		expect(seam).toBeGreaterThan(-1);
		expect(judge).toBeGreaterThan(seam);
		const up = src.slice(src.indexOf('function laneUp'));
		expect(up.slice(0, 400)).toMatch(/tapUp\(run, idx/);
	});
	it('keyboard and gamepad feed the same seam', () => {
		expect(src).toMatch(/keyLane\(laneL, e\.code\)/);
		expect(src).toMatch(/padButtonLane\(laneL, b\)/);
	});
	it('the family fail semantics are the stats the page reads (Taiko soul gauge)', () => {
		expect(src).toMatch(/modeRunStats\(gameMode, /);
		expect(src).not.toMatch(/stats = runStats\(/);
	});
});

describe('industry lane chart (quick-261213-industry)', () => {
	const note = (t: number, lane: number, type: 'tap' | 'hold' = 'tap', section = 0, anchor = false) =>
		({ t, lane, type, dur: type === 'hold' ? 1 : 0, anchor, section });
	it('melody column moves become drag (slide) notes; anchors and drums stay taps', () => {
		const chart: Chart = { source: 'lyric-audio', version: 1, notes: [
			note(1, 0), note(1.5, 2), note(2.2, 3), note(2.9, 2), note(4, 2, 'tap', 0, true), note(5, 3), note(5.7, 2)
		] };
		const layout = laneLayout(chart, 'standard', HASH);
		const drags = layout.objects.filter((o) => o.kind === 'drag');
		expect(drags.length).toBeGreaterThan(0);
		for (const d of drags) {
			expect(d.fromLane).toBeDefined();
			expect(d.fromLane).not.toBe(d.lane);
		}
		expect(layout.objects[0].kind).toBe('tap');
		expect(layout.objects[4].kind).toBe('tap'); // anchor never slides
		// hit times are still the core chart's, 1:1
		expect(layout.objects.map((o) => o.t)).toEqual(chart.notes.map((n) => n.t));
	});
	it('the judge bar re-seats at section changes and settles before notes land', () => {
		const chart: Chart = { source: 'lyric-audio', version: 1, notes: [
			note(1, 0, 'tap', 0), note(10, 0, 'tap', 1), note(20, 0, 'tap', 2)
		] };
		const layout = laneLayout(chart, 'standard', HASH);
		expect(layout.bar?.length).toBe(3);
		expect(barStateAt(layout, 5)).toEqual({ y: 0.86, tilt: 0 });
		expect(barStateAt(layout, 10).y).toBeCloseTo(0.8, 6);
		expect(barStateAt(layout, 10).tilt).toBeCloseTo(-3, 6);
		const mid = barStateAt(layout, 9.25); // gliding, between seats
		expect(mid.y).toBeLessThan(0.86);
		expect(mid.y).toBeGreaterThan(0.8);
		expect(barStateAt(layout, 20).y).toBeCloseTo(0.9, 6);
	});
	it('no sections → bar rests still', () => {
		const chart: Chart = { source: 'grid', version: 1, notes: [note(1, 0), note(2, 1)] };
		const layout = laneLayout(chart, 'standard', HASH);
		expect(barStateAt(layout, 100)).toEqual({ y: 0.86, tilt: 0 });
	});
});
