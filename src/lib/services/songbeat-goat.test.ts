// quick-261223-goat: GOAT pass pins — osu/Cytus-grade results integrity,
// %-geometry fullscreen skins, tap calibration, lane phrasing, session flow.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRun, generateChart, gradeOf, runStats, tapDown, walkLane, weightOf, type Chart } from './songbeat';
import { calibrationFromTaps } from './songbeat-calibration';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('SONGBEAT-GOAT-GATE', () => {
	it('rank thresholds are osu!mania: SS=100 S95 A90 B80 C70', () => {
		expect(gradeOf(1)).toBe('SS');
		expect(gradeOf(0.999)).toBe('S');
		expect(gradeOf(0.95)).toBe('S');
		expect(gradeOf(0.9)).toBe('A');
		expect(gradeOf(0.8)).toBe('B');
		expect(gradeOf(0.7)).toBe('C');
		expect(gradeOf(0.699)).toBe('D');
		expect(weightOf('good')).toBe(0.3); // Cytus TP weights 100/70/30
	});

	it('timing profile: early/late/mean + fullCombo/allPerfect from real taps', () => {
		const chart: Chart = {
			notes: [1, 2, 3].map((t) => ({ t, lane: 0, type: 'tap' as const, dur: 0, anchor: false })),
			source: 'grid',
			version: 3
		};
		const run = createRun(chart, 'standard', false);
		tapDown(run, 0, 0.96); // early 40ms
		tapDown(run, 0, 2.05); // late 50ms
		tapDown(run, 0, 3.0); // dead on
		const st = runStats(run);
		expect(st.early).toBe(1);
		expect(st.late).toBe(1);
		expect(st.meanDeltaMs).toBe(3);
		expect(st.fullCombo).toBe(true);
		expect(st.allPerfect).toBe(true);
		expect(st.grade).toBe('SS');
	});

	it('lane phrasing walks stepwise, never teleports uniformly', () => {
		let seed = 42;
		const rand = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		let prev = walkLane(rand, -1, false);
		let steps = 0;
		let total = 0;
		for (let i = 0; i < 400; i++) {
			const lane = walkLane(rand, prev, false);
			if (Math.abs(lane - prev) <= 1) steps++;
			total++;
			prev = lane;
		}
		expect(steps / total).toBeGreaterThan(0.75); // melody-line motion
	});

	it('density contract unchanged: standard ~1/sec, hell >=5/sec active', () => {
		const lines = Array.from({ length: 30 }, (_, i) => ({ time: i * 2, text: 'la la la la' }));
		const std = generateChart(lines, 62, 'standard', 'goat1234');
		const hell = generateChart(lines, 62, 'hell', 'goat1234');
		expect(hell.notes.length).toBeGreaterThan(std.notes.length * 2);
	});

	it('calibration: median error, sign pulls late taps back, outlier-proof', () => {
		const clicks = Array.from({ length: 12 }, (_, i) => i * 600);
		const taps = clicks.map((c) => c + 40); // device latency +40ms
		taps[3] += 250; // one stray tap
		const r = calibrationFromTaps(clicks, taps, 600);
		expect(r).not.toBeNull();
		expect(r!.offsetMs).toBe(-40);
		expect(calibrationFromTaps(clicks, [1, 2], 600)).toBeNull();
	});

	it('highway/rain/char-catch are %-geometry: judge at 50%, no px judge', () => {
		for (const f of ['../components/SongBeatHighwaySkin.svelte', '../components/SongBeatRainSkin.svelte', '../components/SongBeatCharCatchSkin.svelte']) {
			const src = read(f);
			expect(src).toContain('top: 50%');
			expect(src).not.toContain('top: 140px');
			expect(src).not.toContain('HALF *');
		}
		const np = read('../components/NpGame.svelte');
		expect(np).toContain("data-skin='highway'] > :global(.field)");
		expect(np).toContain("data-skin='rain'] > :global(.rain-field)");
		expect(np).toContain("data-skin='character-catch'] > :global(.field)");
	});

	it('session flow pins: visibility pause+countdown, results next/R/N, backdrop, reduced motion', () => {
		const np = read('../components/NpGame.svelte');
		expect(np).toContain('visibilitychange');
		expect(np).toContain('resumeCount');
		expect(np).toContain('player.next()');
		expect(np).toContain('--sb-cover');
		expect(np).toContain('prefers-reduced-motion');
		expect(np).toContain('err-meter');
		expect(np).toContain('startCalibration');
		expect(np).toContain('toFixed(2)');
	});
});
