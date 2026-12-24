import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { generateChart, DIFFICULTIES, type Difficulty } from './songbeat';
import type { AudioFeatures, Onset } from './songbeat-audio';
import type { LyricLine } from './lrc';
import { feelWeight, isPerfectNow, comboScale } from './songbeat-feel';

// quick-261223-feel + quick-261223-density2 + quick-261223-selectors
// (Hector 2026-12-23): same 打擊感 every skin/mode; hell ≥5 hits/sec in active
// passages, every note ear-predictable; selectors on top behind a toggle, lock
// mode hides diagnostics; no-lyrics/no-analysis fallback is never an empty chart.

function pop(bpm: number, secs: number, per: number, loud = 0.9): AudioFeatures {
	const beat = 60 / bpm;
	const onsets: Onset[] = [];
	for (let t = 1; t < secs; t += beat / per) {
		const k = Math.round((t - 1) / (beat / 4));
		onsets.push({
			t,
			strength: k % 4 === 0 ? 0.95 : k % 2 === 0 ? 0.8 : 0.55,
			voice: k % 4 === 0 ? 'low' : 'high',
			pitch: k % 4 === 0 ? null : 62 + (k % 5)
		});
	}
	return { version: 1, duration: secs, frameSec: 0.1, loudness: new Array(secs * 10).fill(loud), onsets, sections: [0] };
}
const rate = (d: Difficulty, f: AudioFeatures | null, lines: LyricLine[] = [], dur = 32) => {
	const c = generateChart(lines, dur, d, 'abcdef0123456789', undefined, f);
	const span = c.notes.length > 1 ? c.notes[c.notes.length - 1].t - c.notes[0].t : 0;
	return { n: c.notes.length, perSec: span ? c.notes.length / span : 0, chart: c };
};

describe('SONGBEAT-FEEL-DENSITY-GATE density (quick-261223-density2)', () => {
	it('hell ≥5 hits/sec in active passages even when onsets are only 8ths / ballad-sparse', () => {
		expect(rate('hell', pop(120, 32, 2)).perSec).toBeGreaterThanOrEqual(5);
		expect(rate('hell', pop(90, 32, 1, 0.55)).perSec).toBeLessThan(3); // ballad-sparse: not padded up
	});
	it('density contract: relaxed ~0.5, standard ~1/sec anchor, fever 2.5-3, hell >=5', () => {
		const f = pop(120, 32, 2);
		const rs = DIFFICULTIES.map((d) => rate(d, f).perSec);
		console.log('pop120 densities', rs.map((r) => r.toFixed(2)).join(' '));
		for (let i = 1; i < rs.length; i++) expect(rs[i]).toBeGreaterThan(rs[i - 1]);
		expect(rs[0]).toBeGreaterThan(0.3);
		expect(rs[0]).toBeLessThan(0.9);
		expect(rs[1]).toBeGreaterThanOrEqual(0.8);
		expect(rs[1]).toBeLessThanOrEqual(1.4);
		expect(rs[2]).toBeGreaterThanOrEqual(2.2);
		expect(rs[2]).toBeLessThanOrEqual(3.6);
		expect(rs[3]).toBeGreaterThanOrEqual(5);
	});
	it('intensity-real: rap stream runs hotter than pop, ballad stays sparse', () => {
		// Rap: dense strong vocal/hat onsets (16ths @140, strength .97 stream).
		const rapOnsets: Onset[] = [];
		for (let t = 1; t < 32; t += 60 / 140 / 4)
			rapOnsets.push({ t, strength: 0.97, voice: 'high', pitch: 64 });
		const rap: AudioFeatures = { version: 1, duration: 32, frameSec: 0.1, loudness: new Array(320).fill(0.95), onsets: rapOnsets, sections: [0] };
		const popF = pop(120, 32, 2);
		const ballad = pop(75, 32, 1, 0.5);
		const rapStd = rate('standard', rap).perSec;
		const popStd = rate('standard', popF).perSec;
		const rapHell = rate('hell', rap).perSec;
		const balladHell = rate('hell', ballad).perSec;
		console.log('rap std/hell', rapStd.toFixed(2), rapHell.toFixed(2), 'ballad hell', balladHell.toFixed(2));
		expect(rapStd).toBeGreaterThan(popStd);
		expect(rapHell).toBeGreaterThan(rate('hell', popF).perSec);
		expect(balladHell).toBeLessThan(rapHell);
	});
	it('quiet passages breathe: no subdivision fill under the loudness gate', () => {
		const quiet = rate('hell', pop(90, 32, 1, 0.12));
		expect(quiet.perSec).toBeLessThan(2.5);
	});
	it('every note sits on an audible event or an equal subdivision of a heard gap', () => {
		const f = pop(120, 32, 2);
		const { chart } = rate('hell', f);
		const onsetTs = f.onsets.map((o) => o.t);
		for (const n of chart.notes) {
			// on an onset, or between two onsets at an equal-division point of their gap
			const near = onsetTs.some((t) => Math.abs(t - n.t) <= 0.045);
			let subdiv = false;
			for (let i = 0; i + 1 < onsetTs.length && !subdiv; i++) {
				const a = onsetTs[i];
				const b = onsetTs[i + 1];
				if (n.t <= a || n.t >= b) continue;
				const parts = Math.round((b - a) / (n.t - a));
				subdiv = parts >= 2 && Math.abs(a + (b - a) / parts - n.t) <= 0.045;
			}
			expect(near || subdiv, `note at ${n.t}`).toBe(true);
		}
	});
	it('lyric-only hell uses unit onsets+ends and subdivisions (≥4.5/sec sung)', () => {
		const lines: LyricLine[] = Array.from({ length: 20 }, (_, i) => ({
			time: 2 + i * 3,
			text: '月亮代表我的心輕輕的一個吻'
		}));
		expect(rate('hell', null, lines, 62).perSec).toBeGreaterThanOrEqual(4.5);
	});
	it('no-lyrics/no-analysis fallback: non-empty, difficulty-scaled, ear-predictable grid', () => {
		const hell = rate('hell', null, [], 180);
		const relaxed = rate('relaxed', null, [], 180);
		expect(hell.n).toBeGreaterThan(600);
		expect(hell.perSec).toBeGreaterThanOrEqual(4.8);
		expect(relaxed.perSec).toBeLessThan(0.9);
		expect(rate('standard', null, [], 180).perSec).toBeGreaterThanOrEqual(0.8);
		expect(rate('standard', null, [], 180).perSec).toBeLessThanOrEqual(1.3);
		expect(hell.chart.source).toBe('grid');
	});
});

describe('SONGBEAT-FEEL-DENSITY-GATE shared feel kit (quick-261223-feel)', () => {
	const skins = readdirSync('src/lib/components').filter(
		(f) => f.startsWith('SongBeat') && f.endsWith('.svelte') && f !== 'SongBeatPadIcon.svelte' && f !== 'SongBeatFeel.svelte'
	);
	it('every skin/mode renders SongBeatFeel + perfect-now, none keeps a private pop', () => {
		expect(skins.length).toBe(12);
		for (const f of skins) {
			const src = readFileSync(`src/lib/components/${f}`, 'utf-8');
			expect(src, f).toContain('SongBeatFeel');
			expect(src, f).toContain('perfect-now');
			expect(src, f).not.toContain('class="pop');
			expect(src, f).not.toContain('@keyframes popfade');
		}
	});
	it('Feel kit: echo + 1.4s fade label; miss fires no hit stack', () => {
		const src = readFileSync('src/lib/components/SongBeatFeel.svelte', 'utf-8');
		expect(src).toContain('animation: popfade 1.4s');
		expect(src).toContain('sb-echo');
		expect(src).toContain("flash.j !== 'miss'");
		expect(feelWeight('perfect')).toBe(1);
		expect(feelWeight('miss')).toBe(0);
		expect(feelWeight('ghost')).toBe(0);
		expect(isPerfectNow(0.05)).toBe(true);
		expect(isPerfectNow(0.2)).toBe(false);
		expect(comboScale(50)).toBeGreaterThan(comboScale(0));
	});
	it('NpGame: combo + per-grade weight wired to every renderer', () => {
		const src = readFileSync('src/lib/components/NpGame.svelte', 'utf-8');
		expect(src.match(/combo=\{stats\?\.combo/g)?.length).toBe(12);
		expect(src).toContain('feelWeight(out.judgment)');
	});
});

describe('SONGBEAT-FEEL-DENSITY-GATE selectors on top (quick-261223-selectors)', () => {
	const src = readFileSync('src/lib/components/NpGame.svelte', 'utf-8');
	it('toggle reveals selectors above the playfield; collapsed by default', () => {
		expect(src).toContain('let selectorsOpen = $state(false)');
		expect(src).toContain('aria-expanded={selectorsOpen}');
		expect(src.indexOf('data-selectors')).toBeLessThan(src.indexOf('class="skin-wrap"'));
		expect(src.indexOf('data-selectors')).toBeGreaterThan(-1);
	});
	it('lock mode hides the diagnostic label; diagnostics live in the panel', () => {
		expect(src).toContain('{#if !scrollLocked}<span class="hud-left">');
		expect(src).toContain('class="diag"');
	});
});
