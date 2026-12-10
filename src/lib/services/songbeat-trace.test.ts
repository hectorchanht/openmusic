// quick-261130-drag: Drag/Trace seam pins (NO SILENT BREAKAGE). Each block maps to an
// acceptance gate of the board item openmusic-songbeat-drag-trace-mechanic-2026-11-23:
// pitch→path, corridor judgment (inside / grace / break / re-entry), border definition,
// viewport containment, lyric independence, and tap-only non-regression.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { detectPitch, extractPitchContour, hzToMidi, packContour, unpackContour, PITCH_HOP_SEC, PITCH_SAMPLE_RATE } from './songbeat-pitch';
import { analyzeSamples, contourOf as featureContour, ANALYSIS_RATE } from './songbeat-audio';
import { borderSide } from './songbeat';
import {
	traceSegments,
	buildTraceChart,
	advanceTrace,
	traceDown,
	traceUp,
	seekTrace,
	insideBorder,
	borderOffset,
	pathYAt,
	pitchToY,
	contourRange,
	estimatedContour,
	visibleTrace,
	TRACE_HALF_WIDTH,
	TRACE_Y_MARGIN,
	TRACE_GRACE_SEC,
	type PitchPoint
} from './songbeat-trace';
import { createRun, runStats, generateChart, advanceRun, tapDown, seekRun, DIFFICULTIES, type Chart, type ChartNote } from './songbeat';

const SR = PITCH_SAMPLE_RATE;

/** Sine glide: f(t) linear in semitones from m0 to m1 over `sec`. */
function glide(m0: number, m1: number, sec: number): Float32Array {
	const n = Math.floor(sec * SR);
	const out = new Float32Array(n);
	let phase = 0;
	for (let i = 0; i < n; i++) {
		const m = m0 + ((m1 - m0) * i) / n;
		const hz = 440 * Math.pow(2, (m - 69) / 12);
		phase += (2 * Math.PI * hz) / SR;
		out[i] = 0.5 * Math.sin(phase);
	}
	return out;
}

/** A synthetic contour: voiced from t0 for `sec`, pitch fn(t). */
function contourOf(total: number, voiced: [number, number, (t: number) => number][]): PitchPoint[] {
	const out: PitchPoint[] = [];
	for (let k = 0; k * PITCH_HOP_SEC < total; k++) {
		const t = k * PITCH_HOP_SEC + PITCH_HOP_SEC / 2;
		const v = voiced.find(([a, b]) => t >= a && t <= b);
		out.push({ t, midi: v ? v[2](t) : null });
	}
	return out;
}

const rise = (t: number) => 60 + (t - 1) * 3; // 1s..3s : 60 → 66
const riseFall = (t: number) => (t < 3 ? 60 + (t - 1) * 3 : 66 - (t - 3) * 3); // turn at t=3

function dragChart(path: { t: number; y: number }[]): Chart {
	const t0 = path[0].t;
	const t1 = path[path.length - 1].t;
	const n: ChartNote = { t: t0, lane: 2, type: 'drag', dur: t1 - t0, anchor: false, path };
	return { notes: [n], source: 'grid', version: 1 };
}
const flatPath = (t0: number, t1: number, y = 0.5) => {
	const pts = [];
	for (let t = t0; t <= t1 + 1e-9; t += 0.05) pts.push({ t, y });
	return pts;
};
/** Play a run frame-by-frame at 60fps with finger(t). */
function play(chart: Chart, finger: (t: number) => { down: boolean; y: number }, from: number, to: number) {
	const run = createRun(chart, 'standard', false);
	for (let t = from; t <= to; t += 1 / 60) advanceTrace(run, t, finger(t));
	return run;
}

describe('TRACE-GATE pitch detection (the song’s own audio → contour)', () => {
	it('detects a steady 220Hz / 440Hz tone within 0.3 semitone', () => {
		for (const m of [57, 69]) {
			const buf = glide(m, m, 0.2);
			const p = detectPitch(buf, 0, 512, SR);
			expect(p).not.toBeNull();
			expect(Math.abs(hzToMidi(p!.hz) - m)).toBeLessThan(0.3);
			expect(p!.clarity).toBeGreaterThan(0.9);
		}
	});
	it('silence and white noise are unvoiced', () => {
		expect(detectPitch(new Float32Array(1024), 0, 512, SR)).toBeNull();
		let s = 1;
		const noise = new Float32Array(2048).map(() => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5));
		const c = extractPitchContour(noise, SR);
		expect(c.filter((p) => p.midi !== null).length / c.length).toBeLessThan(0.2);
	});
	it('a rising glide yields a rising contour that tracks the truth', () => {
		const c = extractPitchContour(glide(60, 67, 2), SR).filter((p) => p.midi !== null);
		expect(c.length).toBeGreaterThan(30);
		for (const p of c) expect(Math.abs((p.midi as number) - (60 + (7 * p.t) / 2))).toBeLessThan(0.6);
		expect(c.at(-1)!.midi! - c[0].midi!).toBeGreaterThan(5);
	});
	it('packed contour roundtrips (0.1 semitone precision, nulls kept)', () => {
		const c = contourOf(4, [[1, 3, rise]]);
		const back = unpackContour(JSON.parse(JSON.stringify(packContour(c))))!;
		expect(back.length).toBe(c.length);
		back.forEach((p, k) => {
			if (c[k].midi === null) expect(p.midi).toBeNull();
			else expect(Math.abs(p.midi! - c[k].midi!)).toBeLessThanOrEqual(0.05 + 1e-9);
		});
		expect(unpackContour('garbage')).toBeNull();
		expect(unpackContour({ t0: 0, hop: 0, m: [] })).toBeNull();
	});
	it('ONE ENGINE: the shared music analysis carries the contour (22.05 kHz in, decimated), a glide → a climbing drag', () => {
		// The same AudioFeatures the audio-generated chart reads — no second decoder.
		const n = Math.floor(5 * ANALYSIS_RATE);
		const x = new Float32Array(n);
		let ph = 0;
		for (let i = 0; i < n; i++) {
			const t = i / ANALYSIS_RATE;
			const m = t < 1 || t > 4 ? null : 60 + (t - 1) * 3; // 1s..4s : 60 → 69
			if (m === null) continue;
			ph += (2 * Math.PI * 440 * Math.pow(2, (m - 69) / 12)) / ANALYSIS_RATE;
			x[i] = 0.5 * Math.sin(ph);
		}
		const f = analyzeSamples(x, ANALYSIS_RATE);
		const c = featureContour(f)!;
		expect(c).not.toBeNull();
		const voiced = c.filter((p) => p.midi !== null);
		for (const p of voiced.filter((p) => p.t > 1.2 && p.t < 3.8)) expect(Math.abs(p.midi! - (60 + (p.t - 1) * 3))).toBeLessThan(0.7);
		const segs = traceSegments(c, 'standard');
		expect(segs.length).toBeGreaterThanOrEqual(1);
		const ys = segs[0].points.map((p) => p.y);
		expect(ys.at(-1)!).toBeLessThan(ys[0]); // melody rises → the path climbs (screen y falls)
		// a features object from before dimension 7 has no contour — never a crash
		expect(featureContour({ ...f, contour: undefined })).toBeNull();
		expect(featureContour(null)).toBeNull();
	});
});

describe('TRACE-GATE pitch → path (gate: path shape matches a known contour)', () => {
	it('a rising contour becomes one drag whose path CLIMBS (y falls) monotonically', () => {
		const segs = traceSegments(contourOf(5, [[1, 3, rise]]), 'standard', { lo: 54, hi: 72 });
		expect(segs.length).toBe(1);
		const ys = segs[0].points.map((p) => p.y);
		for (let k = 1; k < ys.length; k++) expect(ys[k]).toBeLessThanOrEqual(ys[k - 1] + 1e-9);
		expect(ys[0] - ys.at(-1)!).toBeGreaterThan(0.15);
		expect(segs[0].t0).toBeCloseTo(1, 1);
	});
	it('rise-then-fall: path direction flips at the phrase turn (±0.15s)', () => {
		const segs = traceSegments(contourOf(6, [[1, 5, riseFall]]), 'standard', { lo: 54, hi: 72 });
		const pts = segs.flatMap((s) => s.points);
		const top = pts.reduce((a, b) => (b.y < a.y ? b : a));
		expect(Math.abs(top.t - 3)).toBeLessThanOrEqual(0.15);
		expect(pathYAt(pts, 2)).toBeGreaterThan(top.y);
		expect(pathYAt(pts, 4)).toBeGreaterThan(top.y);
	});
	it('a FLAT sustained note is not a drag (that is the hold action)', () => {
		expect(traceSegments(contourOf(5, [[1, 4, () => 62]]), 'standard')).toEqual([]);
	});
	it('short runs are not drags; easier difficulties need longer runs', () => {
		const c = contourOf(4, [[1, 1.9, (t) => 60 + (t - 1) * 4]]);
		expect(traceSegments(c, 'hell').length).toBe(1);
		expect(traceSegments(c, 'relaxed').length).toBe(0);
	});
	it('deterministic: same contour → identical segments', () => {
		const c = contourOf(6, [[1, 5, riseFall]]);
		expect(JSON.stringify(traceSegments(c, 'fever'))).toBe(JSON.stringify(traceSegments(c, 'fever')));
	});
});

describe('TRACE-GATE border definition (interlude rule: inside/outside by the border, border inclusive)', () => {
	it('|offset| ≤ 1 is inside; the border itself is inside; past it is outside', () => {
		const hw = 0.1;
		expect(borderOffset(0.6, 0.5, hw)).toBeCloseTo(1);
		expect(insideBorder(0.5, 0.5, hw)).toBe(true);
		expect(insideBorder(0.5 + hw, 0.5, hw)).toBe(true);
		expect(insideBorder(0.5 - hw, 0.5, hw)).toBe(true);
		expect(insideBorder(0.5 + hw + 1e-6, 0.5, hw)).toBe(false);
	});
	it('the corridor reads the interlude\'s ONE border rule (borderSide), never its own', () => {
		const hw = 0.1;
		for (const y of [0.3, 0.399, 0.45, 0.5, 0.55, 0.601, 0.75]) {
			const side = borderSide(Math.abs(borderOffset(y, 0.5, hw)) - 1);
			expect(insideBorder(y, 0.5, hw)).toBe(side !== 'outside');
		}
		const src = readFileSync(new URL('./songbeat-trace.ts', import.meta.url), 'utf8');
		const fn = src.slice(src.indexOf('export function insideBorder'), src.indexOf('export interface TraceProgress'));
		expect(fn).toContain('borderSide(');
	});
});

describe('TRACE-GATE corridor judgment (gate: inside = pass, brief exit = grace, long exit = segment fail)', () => {
	const chart = () => dragChart(flatPath(1, 3));
	const ON = (y = 0.5) => ({ down: true, y });
	const OFF = { down: true, y: 0.95 };

	it('finger on the path the whole way → every tick, unbroken, judged', () => {
		const run = play(chart(), () => ON(), 0, 4);
		const nr = run.notes[0];
		expect(nr.state).toBe('hit');
		expect(nr.broke).toBe(false);
		expect(run.trace![0].ticksHit).toBe(run.trace![0].ticksTotal);
		expect(nr.judgment).toBe('great'); // caught without a head press
	});
	it('head pressed on time + traced → PERFECT', () => {
		const run = createRun(chart(), 'standard', false);
		advanceTrace(run, 0.98, { down: false, y: 0.5 });
		expect(traceDown(run, 1.0, 0.5).judgment).toBe('perfect');
		for (let t = 1; t <= 4; t += 1 / 60) advanceTrace(run, t, ON());
		expect(run.notes[0].judgment).toBe('perfect');
		expect(runStats(run).combo).toBe(1);
	});
	it('a brief exit shorter than the grace costs nothing', () => {
		const ex = TRACE_GRACE_SEC * 0.6;
		const run = play(chart(), (t) => (t > 2.0 && t < 2.0 + ex ? OFF : ON()), 0, 4);
		expect(run.notes[0].broke).toBe(false);
		expect(run.trace![0].ticksHit).toBe(run.trace![0].ticksTotal);
	});
	it('out longer than the grace → THAT drag breaks: combo reset, GOOD cap — the song goes on', () => {
		const tap: ChartNote = { t: 3.6, lane: 0, type: 'tap', dur: 0, anchor: false, fy: 0.5 };
		const c = chart();
		c.notes.push(tap);
		const run = createRun(c, 'standard', false);
		for (let t = 0; t <= 4.2; t += 1 / 60) {
			advanceTrace(run, t, t > 1.8 && t < 2.3 ? OFF : ON());
			if (Math.abs(t - 3.6) < 1 / 120) traceDown(run, t, 0.5);
			advanceRun(run, t);
		}
		expect(run.notes[0].broke).toBe(true);
		expect(run.notes[0].judgment).toBe('good');
		const st = runStats(run);
		expect(st.failed).toBe(false);
		expect(st.counts.good).toBe(1);
		expect(run.notes[1].state).toBe('hit'); // next note still playable
		expect(st.combo).toBe(1); // the break reset combo; the tap after it rebuilt it
	});
	it('re-entering after a break keeps scoring ticks (接返)', () => {
		const broken = play(chart(), (t) => (t > 1.2 && t < 1.8 ? OFF : ON()), 0, 4);
		const abandoned = play(chart(), (t) => (t > 1.2 ? OFF : ON()), 0, 4);
		expect(broken.notes[0].broke).toBe(true);
		expect(broken.trace![0].ticksHit).toBeGreaterThan(abandoned.trace![0].ticksHit);
		expect(broken.notes[0].state).toBe('hit');
	});
	it('never touched → MISS; finger lifted counts as outside', () => {
		const never = play(chart(), () => ({ down: false, y: 0.5 }), 0, 4);
		expect(never.notes[0].state).toBe('missed');
		const lifted = play(chart(), (t) => ({ down: t < 1.5, y: 0.5 }), 0, 4);
		expect(lifted.notes[0].broke).toBe(true);
	});
	it('challenge mode: a broken drag drains HP like a miss (existing hold-break semantics)', () => {
		const run = createRun(chart(), 'standard', true);
		for (let t = 0; t <= 4; t += 1 / 60) advanceTrace(run, t, t > 1.5 && t < 2.2 ? OFF : ON());
		expect(runStats(run).hp).toBe(92);
	});
	it('the corridor follows a MOVING path (a static finger falls out of a climb)', () => {
		const climb = flatPath(1, 3).map((p) => ({ t: p.t, y: 0.8 - (p.t - 1) * 0.25 }));
		const follow = play(dragChart(climb), (t) => ON(pathYAt(climb, Math.max(1, Math.min(3, t)))), 0, 4);
		const stay = play(dragChart(climb), () => ON(0.8), 0, 4);
		expect(follow.notes[0].broke).toBe(false);
		expect(stay.notes[0].broke).toBe(true);
	});
	it('pause is idempotent: re-advancing at a frozen time changes nothing', () => {
		const run = createRun(chart(), 'standard', false);
		for (let t = 0; t <= 2; t += 1 / 60) advanceTrace(run, t, ON());
		const snap = JSON.stringify(run);
		for (let k = 0; k < 30; k++) advanceTrace(run, 2, OFF);
		expect(JSON.stringify(run)).toBe(snap);
	});
	it('seek re-derives: a live drag seeked past is skipped, seeking back reopens it clean', () => {
		const run = createRun(chart(), 'standard', false);
		for (let t = 0; t <= 1.6; t += 1 / 60) advanceTrace(run, t, ON());
		seekRun(run, 2.5);
		seekTrace(run);
		expect(run.notes[0].state).toBe('skipped');
		seekRun(run, 0.5);
		seekTrace(run);
		expect(run.notes[0].state).toBe('pending');
		expect(run.trace?.[0]).toBeUndefined();
	});
});

describe('TRACE-GATE trace field taps/holds (osu! click-on-the-circle)', () => {
	const c: Chart = {
		notes: [
			{ t: 1, lane: 0, type: 'tap', dur: 0, anchor: true, fy: 0.3 },
			{ t: 2, lane: 1, type: 'hold', dur: 1, anchor: true, fy: 0.6 }
		],
		source: 'lyric-est',
		version: 1
	};
	it('a press inside the note box at the right time hits; outside the box is a ghost', () => {
		const run = createRun(c, 'standard', false);
		expect(traceDown(run, 1.0, 0.7).kind).toBe('ghost');
		expect(traceDown(run, 1.02, 0.3 + TRACE_HALF_WIDTH.standard).judgment).toBe('perfect');
	});
	it('holds press + release through the core path', () => {
		const run = createRun(c, 'standard', false);
		traceDown(run, 2.0, 0.6);
		expect(run.notes[1].state).toBe('holding');
		traceUp(run, 3.0);
		expect(run.notes[1].state).toBe('hit');
		expect(run.notes[1].broke).toBe(false);
	});
});

describe('TRACE-GATE viewport containment (gate: NO STRETCH — the track never leaves the field)', () => {
	it('every half-width fits inside the margin', () => {
		for (const d of DIFFICULTIES) expect(TRACE_HALF_WIDTH[d]).toBeLessThanOrEqual(TRACE_Y_MARGIN);
	});
	it('any pitch, however extreme, maps inside [margin, 1 − margin]', () => {
		const r = contourRange(contourOf(4, [[0, 4, (t) => 40 + t * 20]]));
		for (const m of [-50, 0, 30, 60, 90, 200]) {
			const y = pitchToY(m, r);
			expect(y).toBeGreaterThanOrEqual(TRACE_Y_MARGIN);
			expect(y).toBeLessThanOrEqual(1 - TRACE_Y_MARGIN);
		}
	});
	it('the skin uses fixed field height and scales x to the measured width only', () => {
		const skin = readFileSync('src/lib/components/SongBeatTraceSkin.svelte', 'utf-8');
		expect(skin).toMatch(/const FIELD_H = 280;/);
		expect(skin).toContain('bind:clientWidth');
		expect(skin).toContain('overflow: hidden');
	});
});

describe('TRACE-GATE chart: action family + lyric independence + no regression', () => {
	const contour = contourOf(20, [
		[2, 4.5, (t) => 58 + (t - 2) * 3],
		[8, 10, () => 63],
		[12, 15, (t) => 70 - (t - 12) * 2.5]
	]);
	it('a no-lyrics (grid) song still gets drags from the audio contour', () => {
		const grid = generateChart([], 20, 'standard', 'abcdef01');
		expect(grid.source).toBe('grid');
		const tc = buildTraceChart(grid, contour, 'standard');
		expect(tc.notes.filter((n) => n.type === 'drag').length).toBe(2);
		expect(tc.notes.some((n) => n.type === 'tap')).toBe(true);
	});
	it('mixed actions: no tap/hold lands inside a drag window; every note has a field height', () => {
		const lines = [0, 3, 6, 9, 12, 15].map((time) => ({ time, text: '我哋必須要做到' }));
		const tc = buildTraceChart(generateChart(lines, 20, 'standard', 'abcdef01'), contour, 'standard');
		const drags = tc.notes.filter((n) => n.type === 'drag');
		for (const n of tc.notes) {
			expect(n.type === 'drag' ? n.path!.length > 0 : typeof n.fy === 'number').toBe(true);
			if (n.type !== 'drag') for (const d of drags) expect(n.t + n.dur < d.t || n.t > d.t + d.dur).toBe(true);
		}
		for (let k = 1; k < tc.notes.length; k++) expect(tc.notes[k].t).toBeGreaterThanOrEqual(tc.notes[k - 1].t);
	});
	it('tap-only charts are untouched: lane taps never see drags, core advance ignores them', () => {
		const lines = [{ time: 1, text: '一二三' }, { time: 3, text: '四五六' }];
		const a = generateChart(lines, 10, 'standard', 'abcdef01');
		const b = generateChart(lines, 10, 'standard', 'abcdef01');
		expect(JSON.stringify(a)).toBe(JSON.stringify(b));
		expect(a.notes.every((n) => n.type !== 'drag' && n.path === undefined && n.fy === undefined)).toBe(true);
		const run = createRun(dragChart(flatPath(1, 2)), 'standard', false);
		expect(tapDown(run, 2, 1.0).kind).toBe('ghost');
		expect(advanceRun(run, 5)).toEqual([]);
		expect(run.notes[0].state).toBe('pending');
	});
	it('fallback contour is deterministic and drag-bearing', () => {
		const a = estimatedContour(60, 'abcdef01');
		expect(JSON.stringify(a)).toBe(JSON.stringify(estimatedContour(60, 'abcdef01')));
		expect(traceSegments(a, 'standard').length).toBeGreaterThan(3);
	});
	it('visibleTrace clips drags to the grow-out window and hides resolved notes', () => {
		const run = createRun(dragChart(flatPath(1, 6)), 'standard', false);
		const v = visibleTrace(run, 3, 1.6);
		expect(v.length).toBe(1);
		expect(v[0].path[0].t).toBeGreaterThanOrEqual(3 - 1.6 - 0.06);
		expect(v[0].path.at(-1)!.t).toBeLessThanOrEqual(3 + 1.6 + 0.06);
		run.notes[0].state = 'hit';
		expect(visibleTrace(run, 3, 1.6)).toEqual([]);
	});
});

describe('TRACE-GATE wiring (the seams the game actually runs through)', () => {
	const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
	it('NpGame takes the contour from the shared AudioFeatures — no second decoder anywhere', () => {
		const np = read('../components/NpGame.svelte');
		expect(np).toMatch(/import \{[^}]*\bcontourOf\b[^}]*\} from '\$lib\/services\/songbeat-audio'/);
		expect(np).toContain('contourOf(features)');
		expect(np).not.toContain('songbeat-pitch-source');
		// the pure pitch/trace layers never fetch or decode audio themselves
		for (const f of ['./songbeat-pitch.ts', './songbeat-trace.ts']) {
			const src = read(f);
			expect(src).not.toMatch(/decodeAudioData|fetch\(|OfflineAudioContext/);
		}
		// the analyser (worker + main-thread fallback) emits the contour
		expect(read('./songbeat-audio.ts')).toMatch(/contour: packContour\(extractPitchContour\(/);
	});
	it('the Trace skin is mounted and fed by the corridor engine (input judged on the event, no frame lag)', () => {
		const np = read('../components/NpGame.svelte');
		expect(np).toMatch(/\{:else if traceOn\}\s*<SongBeatTraceSkin/);
		expect(np).toContain('buildTraceChart(nch, contour, beat.difficulty)');
		expect(np).toMatch(/function traceMoveH[\s\S]{0,400}advanceTrace\(run, player\.liveTime\(\), finger\)/);
		const skin = read('../components/SongBeatTraceSkin.svelte');
		expect(skin).toContain('getCoalescedEvents');
		expect(skin).toContain('touch-action: none');
		expect(skin).toContain('setPointerCapture');
	});
});
