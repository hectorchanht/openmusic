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
	SPINNER_MIN_DUR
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
	it('classic is the first and default mode; unknown values fall back to it', () => {
		expect(GAME_MODES[0].id).toBe('classic');
		expect(DEFAULT_GAME_MODE).toBe('classic');
		expect(parseGameMode(null)).toBe('classic');
		expect(parseGameMode('nonsense')).toBe('classic');
		expect(parseGameMode('scan')).toBe('scan');
		expect(GAME_MODES.map((m) => m.id)).toEqual(['classic', 'circle', 'scan']);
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
