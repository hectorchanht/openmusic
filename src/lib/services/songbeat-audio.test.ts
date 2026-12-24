// quick-261130-audiogen: the seams of the audio-generated game. Every fixture is SYNTHESISED
// PCM (deterministic, no binary assets): if analysis or the chart mapping breaks, these fail.
//  - loud chorus vs quiet verse → density + strength follow the loudness curve (auto-checked)
//  - rising melody               → note heights climb (monotonicity check)
//  - instrumental, no lyrics     → music-only mode charts the whole song and plays to the end
//  - lyrics + audio              → the same engine, lyric line starts become snapped anchors
import { describe, it, expect } from 'vitest';
import { analyzeSamples, loudnessAt, parseFeatures, ANALYSIS_RATE, type AudioFeatures } from './songbeat-audio';
import { generateChart, createRun, tapDown, tapUp, advanceRun, runStats, parseChart, serializeChart, CHART_VERSION, estimateBeatGrid, snapToBeatGrid, spliceRunChart, audioMinInterval, type Chart } from './songbeat';

const SR = ANALYSIS_RATE;

function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
	};
}
const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);
/** 30 ms release so a synthesised note never ends in a click (a click IS an onset). */
const release = (i: number, n: number) => Math.min(1, (n - i) / (0.03 * SR));

class Mix {
	x: Float32Array;
	constructor(sec: number) {
		this.x = new Float32Array(Math.round(sec * SR));
	}
	/** Plucked harmonic tone (fundamental + 2 harmonics), exponential decay. */
	tone(t: number, midi: number, amp: number, len = 0.35) {
		const f = midiHz(midi);
		const s0 = Math.round(t * SR);
		const n = Math.round(len * SR);
		for (let i = 0; i < n && s0 + i < this.x.length; i++) {
			const tt = i / SR;
			const env = Math.min(1, i / 40) * Math.exp(-tt * 6) * release(i, n);
			this.x[s0 + i] += amp * env * (Math.sin(2 * Math.PI * f * tt) + 0.5 * Math.sin(4 * Math.PI * f * tt) + 0.25 * Math.sin(6 * Math.PI * f * tt));
		}
	}
	/** Kick: 120→45 Hz sweep, fast decay. */
	kick(t: number, amp: number) {
		const s0 = Math.round(t * SR);
		const n = Math.round(0.25 * SR);
		let ph = 0;
		for (let i = 0; i < n && s0 + i < this.x.length; i++) {
			const tt = i / SR;
			ph += (2 * Math.PI * (45 + 75 * Math.exp(-tt * 30))) / SR;
			this.x[s0 + i] += amp * Math.exp(-tt * 14) * release(i, n) * Math.sin(ph);
		}
	}
	/** Snare-ish noise burst. */
	snare(t: number, amp: number, seed: number) {
		const r = rng(seed);
		const s0 = Math.round(t * SR);
		const n = Math.round(0.15 * SR);
		for (let i = 0; i < n && s0 + i < this.x.length; i++) this.x[s0 + i] += amp * Math.exp((-i / SR) * 25) * release(i, n) * r() * 2;
	}
}

// Fixture A: 0–20 s quiet verse (soft tones every 0.5 s), 20–40 s loud chorus
// (kick+snare every 0.25 s, tones every 0.5 s at 12× the level).
function verseChorus(): AudioFeatures {
	const m = new Mix(40);
	const melody = [60, 62, 64, 65, 67, 65, 64, 62];
	for (let k = 0; k < 40; k++) m.tone(0.5 + k * 0.5, melody[k % 8], 0.05);
	for (let k = 0; k < 80; k++) {
		const t = 20 + k * 0.25;
		if (k % 2 === 0) m.kick(t, 0.7);
		else m.snare(t, 0.35, k);
	}
	for (let k = 0; k < 39; k++) m.tone(20.125 + k * 0.5, melody[k % 8] + 7, 0.3);
	return analyzeSamples(m.x, SR);
}

describe('audio analysis + loudness-driven chart (verse vs chorus fixture)', { timeout: 30_000 }, () => {
	const f = verseChorus();
	const chart = generateChart([], 40, 'standard', 'ab12cd34', CHART_VERSION, f);
	const inRange = (a: number, b: number) => chart.notes.filter((n) => n.t >= a && n.t < b);

	it('measures the chorus louder than the verse', () => {
		expect(loudnessAt(f, 30)).toBeGreaterThan(loudnessAt(f, 10) + 0.3);
	});

	it('is music-only (no lyrics) and labelled honestly', () => {
		expect(chart.source).toBe('audio');
		expect(chart.notes.length).toBeGreaterThan(20);
	});

	it('density follows the loudness curve: chorus far denser than verse', () => {
		const verse = inRange(1, 19).length / 18;
		const chorus = inRange(21, 39).length / 18;
		expect(verse).toBeGreaterThan(0.3); // the quiet verse is sparse, not empty
		expect(chorus).toBeGreaterThan(verse * 1.8);
	});

	it('strength follows loudness: chorus hits are stronger', () => {
		const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
		const vs = mean(inRange(1, 19).map((n) => n.strength ?? 0));
		const cs = mean(inRange(21, 39).map((n) => n.strength ?? 0));
		expect(cs).toBeGreaterThan(vs + 0.15);
	});

	it('per-window note count correlates with per-window loudness (auto-check, not eyeballed)', () => {
		const counts: number[] = [];
		const louds: number[] = [];
		for (let w = 0; w + 4 <= 40; w += 4) {
			counts.push(inRange(w, w + 4).length);
			let s = 0;
			for (let t = w; t < w + 4; t += 0.1) s += loudnessAt(f, t);
			louds.push(s / 40);
		}
		const mc = counts.reduce((a, b) => a + b) / counts.length;
		const ml = louds.reduce((a, b) => a + b) / louds.length;
		let num = 0;
		let dc = 0;
		let dl = 0;
		for (let i = 0; i < counts.length; i++) {
			num += (counts[i] - mc) * (louds[i] - ml);
			dc += (counts[i] - mc) ** 2;
			dl += (louds[i] - ml) ** 2;
		}
		expect(num / Math.sqrt(dc * dl)).toBeGreaterThan(0.7);
	});

	it('timbre → lane: chorus kicks land on the kick lane, tones on melody lanes', () => {
		const chorus = inRange(21, 39);
		expect(chorus.filter((n) => n.voice === 'low' && n.lane === 0).length).toBeGreaterThan(5);
		const verse = inRange(1, 19);
		expect(verse.filter((n) => n.lane === 2 || n.lane === 3).length).toBeGreaterThan(verse.length * 0.8);
	});

	it('detects the verse→chorus section change and marks the phase on notes', () => {
		expect(f.sections.some((s) => s >= 17 && s <= 23)).toBe(true);
		const before = inRange(1, 15).map((n) => n.section);
		const after = inRange(25, 39).map((n) => n.section);
		expect(Math.max(...(before as number[]))).toBeLessThan(Math.min(...(after as number[])));
	});

	it('is deterministic and survives the chart cache round-trip', () => {
		const again = generateChart([], 40, 'standard', 'ab12cd34', CHART_VERSION, verseChorus());
		expect(serializeChart(again)).toBe(serializeChart(chart));
		expect(parseChart(serializeChart(chart))?.source).toBe('audio');
		expect(parseFeatures(JSON.parse(JSON.stringify(f)))).not.toBeNull();
		expect(parseFeatures({ ...f, version: 999 })).toBeNull();
	});

	it('harder difficulty → denser chart from the same music', () => {
		const relaxed = generateChart([], 40, 'relaxed', 'ab12cd34', CHART_VERSION, f).notes.length;
		const hell = generateChart([], 40, 'hell', 'ab12cd34', CHART_VERSION, f).notes.length;
		expect(hell).toBeGreaterThan(relaxed);
	});
});

describe('pitch mapping: a rising melody climbs', { timeout: 30_000 }, () => {
	// 24 semitones up over ~10 s, one note every 0.4 s, then back down for contrast.
	const m = new Mix(22);
	for (let k = 0; k <= 24; k++) m.tone(0.5 + k * 0.4, 55 + k, 0.4);
	for (let k = 0; k <= 24; k++) m.tone(11 + k * 0.4, 79 - k, 0.4);
	const f = analyzeSamples(m.x, SR);
	const chart = generateChart([], 22, 'fever', 'feedbeef', CHART_VERSION, f);

	it('reads the right pitch at each onset (±0.5 semitone)', () => {
		const pitched = f.onsets.filter((o) => o.t < 10.4 && o.pitch !== null);
		expect(pitched.length).toBeGreaterThan(20);
		for (const o of pitched) {
			const k = Math.round((o.t - 0.5) / 0.4);
			expect(Math.abs((o.pitch as number) - (55 + k))).toBeLessThan(0.5);
		}
	});

	it('target height sequence rises monotonically over the rising phrase', () => {
		const ys = chart.notes.filter((n) => n.t < 10.4).map((n) => n.y as number);
		expect(ys.length).toBeGreaterThan(10);
		let ups = 0;
		for (let i = 1; i < ys.length; i++) if (ys[i] >= ys[i - 1]) ups++;
		expect(ups / (ys.length - 1)).toBeGreaterThanOrEqual(0.9);
		expect(ys.at(-1)! - ys[0]).toBeGreaterThan(0.6);
	});

	it('and falls over the falling phrase; lanes move from upper to lower melody', () => {
		const down = chart.notes.filter((n) => n.t > 11 && n.t < 21);
		const ys = down.map((n) => n.y as number);
		let downs = 0;
		for (let i = 1; i < ys.length; i++) if (ys[i] <= ys[i - 1]) downs++;
		expect(downs / (ys.length - 1)).toBeGreaterThanOrEqual(0.9);
		const melody = down.filter((n) => n.voice === 'high');
		expect(melody[0].lane).toBe(3);
		expect(melody.at(-1)!.lane).toBe(2);
	});
});

describe('music-only mode: an instrumental with no lyrics plays start to finish', { timeout: 30_000 }, () => {
	// 60 s instrumental: drums + melody, a silent break 28–33 s, then a hot drum-only interlude.
	const m = new Mix(60);
	for (let t = 1; t < 28; t += 0.5) {
		m.kick(t, 0.6);
		m.tone(t + 0.25, 60 + (Math.round(t * 2) % 7), 0.25);
	}
	for (let t = 33.5; t < 58; t += 0.25) {
		if (Math.round(t * 4) % 2 === 0) m.kick(t, 0.7);
		else m.snare(t, 0.4, Math.round(t * 100));
	}
	const f = analyzeSamples(m.x, SR);
	const chart = generateChart([], 60, 'standard', '0badc0de', CHART_VERSION, f);

	it('charts the whole song from audio alone', () => {
		expect(chart.source).toBe('audio');
		expect(chart.notes[0].t).toBeLessThan(3);
		expect(chart.notes.at(-1)!.t).toBeGreaterThan(55);
	});

	it('silence stays a rest; the hot drum interlude still gets hits', () => {
		expect(chart.notes.filter((n) => n.t > 28.6 && n.t < 33.3).length).toBe(0);
		expect(chart.notes.filter((n) => n.t > 34 && n.t < 57).length).toBeGreaterThan(20);
	});

	it('a perfect player completes the run with an SS', () => {
		const run = createRun(chart, 'standard', false);
		for (const n of chart.notes) {
			const out = tapDown(run, n.lane, n.t);
			expect(out.kind).toBe('hit');
			if (n.type === 'hold') tapUp(run, n.lane, n.t + n.dur);
		}
		advanceRun(run, 61);
		const st = runStats(run);
		expect(st.complete).toBe(true);
		expect(st.grade).toBe('SS');
	});
});

describe('ONE ENGINE: lyrics are an input dimension, not a second game', { timeout: 30_000 }, () => {
	const m = new Mix(20);
	for (let k = 0; k < 36; k++) m.tone(1 + k * 0.5, 62 + (k % 5), 0.3);
	const f = analyzeSamples(m.x, SR);
	const lines = [
		{ time: 1.02, text: '一二三四五六七八九十甲乙' },
		{ time: 5.48, text: '丙丁戊己庚辛壬癸子丑寅卯' },
		{ time: 10.03, text: '長音' , end: 13.5 }
	];
	const chart = generateChart(lines, 20, 'standard', 'c0ffee00', CHART_VERSION, f);

	it('uses the audio engine with lyrics and labels it lyric-audio', () => {
		expect(chart.source).toBe('lyric-audio');
	});

	it('snaps each line start to the onset it sits on, as a never-thinned anchor', () => {
		for (const [want, hold] of [[1, false], [5.5, false], [10, true]] as const) {
			const a = chart.notes.find((n) => n.anchor && Math.abs(n.t - want) < 0.06);
			expect(a, `anchor near ${want}`).toBeTruthy();
			expect(a!.type === 'hold').toBe(hold);
		}
	});

	it('without features, the lyric path is byte-identical to before (no regression)', () => {
		expect(serializeChart(generateChart(lines, 20, 'standard', 'c0ffee00', CHART_VERSION, null))).toBe(
			serializeChart(generateChart(lines, 20, 'standard', 'c0ffee00'))
		);
		expect(generateChart(lines, 20, 'standard', 'c0ffee00').source).toBe('lyric-est');
	});
});

describe('beat grid (quick-261213-beatgrid)', () => {
	it('recovers tempo+phase from jittered onsets and snaps jitter onto the 16th grid', () => {
		// 120 BPM (0.5s beat), phase 0.25, hits on beats + offbeat 8ths, ±25ms detector jitter.
		const onsets = [];
		let seed = 7;
		const jit = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 0.05; };
		for (let i = 0; i < 160; i++) onsets.push({ t: 0.25 + i * 0.25 + jit(), strength: i % 2 === 0 ? 1 : 0.6 });
		const grid = estimateBeatGrid(onsets);
		expect(grid).not.toBeNull();
		expect(Math.abs((grid?.period ?? 0) - 0.5)).toBeLessThan(0.01);
		expect(grid?.confidence ?? 0).toBeGreaterThan(0.8);
		// A jittered beat hit snaps back to (near) the true beat; a genuinely off-grid
		// syncopation at the 32nd midpoint is left raw.
		const snapped = snapToBeatGrid(0.25 + 20 * 0.5 + 0.03, grid as never);
		expect(Math.abs(snapped - (0.25 + 20 * 0.5))).toBeLessThan(0.01);
		expect(snapToBeatGrid(0.25 + 20 * 0.5 + 0.0625, grid as never)).toBeCloseTo(0.25 + 20 * 0.5 + 0.0625, 6);
	});
	it('refuses a grid for free-time onsets (no confident fit → raw onsets stay)', () => {
		const onsets = [];
		let t = 0.3;
		let seed = 3;
		for (let i = 0; i < 60; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; t += 0.2 + (seed / 2147483648) * 0.9; onsets.push({ t, strength: 0.8 }); }
		expect(estimateBeatGrid(onsets)).toBeNull();
	});
	it('too few onsets → null', () => {
		expect(estimateBeatGrid([{ t: 1, strength: 1 }])).toBeNull();
	});
});

describe('dynamic loading splice (quick-261213-dynamic)', () => {
	it('played head notes keep judgments; the full chart appends after the splice', () => {
		const mk = (ts: number[]): Chart => ({ source: 'lyric-audio', version: 1, notes: ts.map((t) => ({ t, lane: 0, type: 'tap' as const, dur: 0, anchor: false })) });
		const run = createRun(mk([1, 2, 3, 50]), 'standard', false);
		run.notes[0] = { state: 'hit', judgment: 'perfect', weight: 1, broke: false, holdStart: null, hitDelta: null };
		run.notes[1] = { state: 'missed', judgment: 'miss', weight: 0, broke: false, holdStart: null, hitDelta: null };
		const next = spliceRunChart(run, mk([1, 2, 3, 41, 42, 43]), 40);
		expect(next.chart.notes.map((n) => n.t)).toEqual([1, 2, 3, 41, 42, 43]);
		expect(next.notes[0].judgment).toBe('perfect');
		expect(next.notes[1].judgment).toBe('miss');
		expect(next.notes[3].state).toBe('pending');
	});
});

describe('difficulty density (quick-261213-density)', () => {
	it('hell is expert-dense: 16th streams survive, quiet passages stay dense', () => {
		expect(audioMinInterval('hell', 1)).toBeLessThanOrEqual(0.125); // 16ths @120bpm
		expect(audioMinInterval('hell', 0.3)).toBeLessThan(0.17);
		expect(audioMinInterval('relaxed', 0.3)).toBeGreaterThan(0.8);
		const onsets = Array.from({ length: 240 }, (_, i) => ({
			t: 1 + i * 0.125, strength: 0.95, voice: (i % 4 === 0 ? 'low' : 'high') as 'low' | 'high',
			pitch: i % 4 === 0 ? null : 60 + (i % 8)
		}));
		const feats: AudioFeatures = { version: 1, duration: 32, frameSec: 0.1, loudness: new Array(320).fill(0.9), onsets, sections: [0] };
		const hell = generateChart([], 32, 'hell', 'abcdef0123456789', undefined, feats);
		const standard = generateChart([], 32, 'standard', 'abcdef0123456789', undefined, feats);
		const relaxed = generateChart([], 32, 'relaxed', 'abcdef0123456789', undefined, feats);
		// 30s of 16ths: hell keeps most of the stream (plus chords), relaxed a sparse line.
		expect(hell.notes.length).toBeGreaterThan(200);
		expect(hell.notes.length).toBeGreaterThan(standard.notes.length * 1.8);
		expect(standard.notes.length).toBeGreaterThan(relaxed.notes.length);
	});
});
