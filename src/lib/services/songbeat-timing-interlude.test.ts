// quick-261210-sbtime — Song Beat lyric timing + interlude + hit-box border pins
// (Hector 2026-11-23 02:15 / 02:26 / 17:14 / 17:19). NO SILENT BREAKAGE: each block fails if the
// seam it guards regresses.
//   1. 字級 timing 預載 — onsets are a pre-computed table from the SHARED character layer,
//      language-aware (CJK per char, Latin per word), hits on the ONSET not the slot centre.
//   2. 間奏 — line ends → pure music → next line: the wait is a correct game state (no misses,
//      no false round end, no text in the strip, no syllables smeared over the break), the next
//      line enters on time; interlude hits come from the MUSIC (hot onsets yes, quiet no).
//   3. Border — one inside/border/outside definition, every box skin draws by it.
//   4. One clock — the chart is built on the audio clock (lines shifted by the lyric offset).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { LyricLine } from '$lib/services/lrc';
import { sungEndAt, lineEndAt, lyricSongRate, shiftLyricLines, INTERLUDE_INFER_MIN_SEC } from '$lib/services/lrc';
import { charSpansFor, sungUnitSpans, sungUnitsOf, displayLineEnd } from '$lib/services/lyric-chars';
import { lyricInterludes } from '$lib/services/lyrics-editor';
import type { AudioFeatures } from '$lib/services/songbeat-audio';
import {
	precomputeLineTimings,
	generateChart,
	generateCharChart,
	createRun,
	advanceRun,
	tapDown,
	runStats,
	stripStateAt,
	borderSide,
	growOut,
	HIT_SHAPE_INSET,
	CHART_VERSION,
	chartCacheKey,
	parseChart,
	parseCharChart,
	serializeChart
} from './songbeat';

const HASH = 'abcdef0123456789abcdef0123456789';
const read = (p: string) => readFileSync(p, 'utf-8');

describe('SBTIME-GATE · 1 · sung units are language-aware (ruling 2: no per-letter English timing)', () => {
	it('CJK → one unit per character; punctuation is never a unit', () => {
		expect(sungUnitsOf('我愛你，一生！')).toEqual(['我', '愛', '你', '一', '生']);
		expect(sungUnitsOf('さくら 사랑')).toEqual(['さ', 'く', 'ら', '사', '랑']);
	});
	it('English → one unit per WORD ("liar\'s" is one onset, not six)', () => {
		expect(sungUnitsOf("Like a liar's pants, I'm")).toEqual(['Like', 'a', "liar's", 'pants', "I'm"]);
	});
	it('mixed lines keep each script on its own unit rule', () => {
		expect(sungUnitsOf('我 love 你')).toEqual(['我', 'love', '你']);
	});
	it("a word's onset is its first letter's onset in the shared character layer", () => {
		const spans = charSpansFor({ time: 10, text: 'hey you' }, 17);
		const units = sungUnitSpans(spans);
		expect(units.map((u) => u.text)).toEqual(['hey', 'you']);
		expect(units[0].start).toBe(spans[0].start);
		expect(units[1].start).toBe(spans[3].start); // 'y' of you (the space rides on 'y' of hey)
		expect(units[1].end).toBe(spans[5].end);
	});
});

describe('SBTIME-GATE · 1 · pronunciation timing is PRE-COMPUTED, from the usual character layer, on the onset', () => {
	const lines: LyricLine[] = [
		{ time: 0, text: '你好世界', end: 4 },
		{ time: 4, text: 'hello there', end: 6 }
	];
	it('the timetable is the character layer grouped into units — nothing re-allocated', () => {
		const tt = precomputeLineTimings(lines, 60);
		expect(tt[0].units.map((u) => [u.text, u.t])).toEqual([['你', 0], ['好', 1], ['世', 2], ['界', 3]]);
		const sp = charSpansFor(lines[1], 6);
		expect(tt[1].units.map((u) => u.text)).toEqual(['hello', 'there']);
		expect(tt[1].units[1].t).toBe(sp[5].start);
	});
	it('hand-set enhanced-LRC stamps drive the onsets (the editor timing IS the game timing)', () => {
		const stamped: LyricLine[] = [
			{ time: 0, text: '我愛你', end: 1.2, chars: [{ text: '我', start: 0 }, { text: '愛', start: 0.4 }, { text: '你', start: 0.9 }] }
		];
		expect(precomputeLineTimings(stamped, 60)[0].units.map((u) => u.t)).toEqual([0, 0.4, 0.9]);
		// quick-261223-density2: hell adds unit ends + equal subdivisions of heard gaps;
		// the stamped onsets themselves are all present, unmoved.
		const ts = generateChart(stamped, 60, 'hell', HASH).notes.map((n) => n.t);
		for (const t of [0, 0.4, 0.9]) expect(ts).toContain(t);
	});
	it('every chart note sits on a line start, unit onset/end, or heard-gap subdivision', () => {
		// quick-261223-density2 (Hector: 歌詞開始或者完結 + hell ≥5/sec, ear-predictable):
		// unit ends and equal divisions of the gap between units are audible-event
		// positions; slot centres / random placement remain banned.
		const tt = precomputeLineTimings(lines, 60);
		const bounds = tt.flatMap((lt) => [lt.start, lt.sungEnd, ...lt.units.flatMap((u) => [u.t, u.end])]).sort((a, b) => a - b);
		const chart = generateChart(lines, 60, 'hell', HASH);
		for (const n of chart.notes) {
			const onBound = bounds.some((b) => Math.abs(b - n.t) < 1e-6);
			let subdiv = false;
			for (let i = 0; i + 1 < bounds.length && !subdiv; i++) {
				const a = bounds[i];
				const b = bounds[i + 1];
				if (n.t <= a || n.t >= b) continue;
				const parts = Math.round((b - a) / (n.t - a));
				subdiv = parts >= 2 && Math.abs(a + (b - a) / parts - n.t) < 1e-6;
			}
			const stepGrid = tt.some((lt) => n.t > lt.start && n.t < lt.sungEnd && Math.abs((n.t - lt.start) / 0.19 - Math.round((n.t - lt.start) / 0.19)) < 1e-6);
			expect(onBound || subdiv || stepGrid, `note ${n.t}`).toBe(true);
		}
		// v1 put 你 at 0.5 / 好 at 1.5 (centre): the onsets are 0 / 1.
		expect(chart.notes.some((n) => n.t === 0.5 || n.t === 1.5)).toBe(false);
	});
	it('char-catch glyphs are the same units at the same onsets', () => {
		const cc = generateCharChart(lines, 60, 'hell', HASH);
		expect(cc.chars.map((c) => c.ch)).toEqual(['你', '好', '世', '界', 'hello', 'there']);
		expect(cc.chars[1].t).toBe(1);
	});
	it('a cached chart from an older version is rejected (regenerates) and keys carry the version', () => {
		expect(CHART_VERSION).toBeGreaterThanOrEqual(2);
		expect(chartCacheKey(HASH, 'standard')).toContain(`:v${CHART_VERSION}:`);
		const chart = generateChart(lines, 60, 'standard', HASH);
		expect(parseChart(serializeChart(chart))).not.toBeNull();
		expect(parseChart(JSON.stringify({ ...chart, version: 1 }))).toBeNull();
		expect(parseCharChart(JSON.stringify({ chars: [], source: 'char-est', version: 1 }))).toBeNull();
	});
});

// A song with a long instrumental break: line A sings a few seconds, then ~25s of pure music, then B.
const A = '我愛你一生一世';
const breakSong: LyricLine[] = [
	{ time: 10, text: A },
	{ time: 40, text: '明月幾時有把酒' },
	{ time: 44, text: '問青天不知天上' }
];
const DUR = 60;
const rate = lyricSongRate(breakSong, DUR);
const aSungEnd = displayLineEnd(breakSong[0], 40, rate); // the ONE sung-end estimator

describe('SBTIME-GATE · 2 · interlude: "this line is done" ≠ "the next line is now"', () => {
	it('legacy LRC: a long gap after a line is inferred as pure music; ordinary spacing is not', () => {
		expect(aSungEnd).toBeLessThan(40 - INTERLUDE_INFER_MIN_SEC);
		expect(sungEndAt(breakSong, 0, DUR)).toBe(aSungEnd);
		expect(sungEndAt(breakSong, 1, DUR)).toBe(44); // 4s spacing → still singing
		const segs = lyricInterludes(breakSong, DUR);
		const brk = segs.find((s) => s.end === 40);
		expect(brk).toBeTruthy();
		expect(brk!.start).toBeCloseTo(aSungEnd, 1);
		// A line that merely breathes (gap − estimate < threshold) keeps its full window.
		const ballad: LyricLine[] = [{ time: 0, text: '你' }, { time: 8, text: '我' }];
		const est = displayLineEnd(ballad[0], 8, lyricSongRate(ballad, DUR));
		expect(est).toBeLessThan(8); // the sweep compresses it…
		expect(8 - est).toBeLessThan(INTERLUDE_INFER_MIN_SEC); // …but the rest is too short to be a break
		expect(sungEndAt(ballad, 0, DUR)).toBe(lineEndAt(ballad, 0, DUR));
		expect(lyricInterludes(ballad, DUR).some((s) => s.start > 0 && s.end <= 8)).toBe(false);
	});
	it('an explicit [end] tag always wins over inference', () => {
		const tagged: LyricLine[] = [{ time: 0, text: A, end: 20 }, { time: 40, text: '好' }];
		expect(sungEndAt(tagged, 0, DUR)).toBe(20);
		expect(lyricInterludes(tagged, DUR)).toContainEqual({ start: 20, end: 40 });
	});
	it('no syllables are smeared across the break — the chart is silent inside it', () => {
		const chart = generateChart(breakSong, DUR, 'hell', HASH);
		expect(chart.notes.filter((n) => n.t > aSungEnd && n.t < 40)).toEqual([]);
		const aNotes = chart.notes.filter((n) => n.t >= 10 && n.t < 40);
		expect(aNotes.length).toBeGreaterThan(1); // syllable taps, not one hold over the estimate
		expect(aNotes.every((n) => n.type === 'tap')).toBe(true);
		expect(Math.max(...aNotes.map((n) => n.t + n.dur))).toBeLessThan(aSungEnd);
	});
	it('the wait is a correct game state: no misses, no false round end, the next line on time', () => {
		const chart = generateChart(breakSong, DUR, 'standard', HASH);
		const run = createRun(chart, 'standard', true);
		for (const n of chart.notes) {
			if (n.t >= 40) break;
			advanceRun(run, n.t);
			tapDown(run, n.lane, n.t);
		}
		const segs = lyricInterludes(breakSong, DUR);
		for (let t = Math.ceil(aSungEnd + 1); t < 40; t += 1 / 30) {
			expect(advanceRun(run, t)).toEqual([]); // nothing becomes a miss
			const st = runStats(run);
			expect(st.complete).toBe(false); // the song is not "over"
			expect(st.hp).toBe(100); // challenge HP untouched by the wait
			expect(stripStateAt(breakSong, segs, t).kind).toBe('interlude'); // no lyric text at all
		}
		// The ring counts down to the next line.
		const mid = stripStateAt(breakSong, segs, 30.5);
		expect(mid.kind === 'interlude' && mid.remaining).toBe(10);
		// The next line enters at exactly its own time — and its anchor is hittable there.
		expect(stripStateAt(breakSong, segs, 39.999).kind).toBe('interlude');
		expect(stripStateAt(breakSong, segs, 40)).toEqual({ kind: 'line', idx: 1, text: '明月幾時有把酒' });
		const anchor = chart.notes.findIndex((n) => n.anchor && n.t === 40);
		expect(anchor).toBeGreaterThanOrEqual(0);
		expect(tapDown(run, chart.notes[anchor].lane, 40).judgment).toBe('perfect');
	});
	it('the intro before the first line is an interlude too (ring, not a blank or a word)', () => {
		expect(stripStateAt(breakSong, lyricInterludes(breakSong, DUR), 3).kind).toBe('interlude');
	});
});

describe('SBTIME-GATE · 2 · interlude hits are judged by the MUSIC, not the label (Hector 17:19)', () => {
	/** Features: a hot drum stretch (strong, dense, loud) or a quiet one across the break. */
	function features(hot: boolean): AudioFeatures {
		const frameSec = 0.05;
		const loudness = Array.from({ length: Math.ceil(DUR / frameSec) }, (_, i) => {
			const t = i * frameSec;
			return t > 16 && t < 39.5 ? (hot ? 0.9 : 0.02) : 0.6;
		});
		const onsets: AudioFeatures['onsets'] = [];
		for (let t = 10; t < 15; t += 0.5) onsets.push({ t, strength: 0.7, voice: 'high', pitch: 64 });
		for (let t = 17; t < 39; t += 0.5) onsets.push({ t, strength: hot ? 0.95 : 0.3, voice: 'low', pitch: null });
		for (let t = 40; t < 48; t += 0.5) onsets.push({ t, strength: 0.7, voice: 'high', pitch: 64 });
		return { version: 1, duration: DUR, frameSec, loudness, onsets, sections: [0] };
	}
	it('music on fire inside the interlude → the game still charts hits there', () => {
		const chart = generateChart(breakSong, DUR, 'standard', HASH, CHART_VERSION, features(true));
		expect(chart.notes.filter((n) => n.t > 16 && n.t < 39.5).length).toBeGreaterThan(10);
	});
	it('a quiet interlude charts nothing — no onset energy, no hit', () => {
		const chart = generateChart(breakSong, DUR, 'standard', HASH, CHART_VERSION, features(false));
		expect(chart.notes.filter((n) => n.t > 16 && n.t < 39.5)).toEqual([]);
	});
	it("a sung line's hold never stretches into the interlude after it", () => {
		const held: LyricLine[] = [{ time: 10, text: '啊' }, { time: 40, text: '明月幾時有把酒' }];
		const chart = generateChart(held, DUR, 'standard', HASH, CHART_VERSION, features(false));
		// The line still anchors on its start (the singer starts here)…
		expect(chart.notes.some((n) => n.anchor && Math.abs(n.t - 10) < 0.3)).toBe(true);
		// …but an ESTIMATED sung window is no evidence of a held note: v1 made this a hold that
		// ran 0.75 × 30s deep into the interlude.
		expect(chart.notes.filter((x) => x.type === 'hold' && x.t < 40)).toEqual([]);
		// With human timing (explicit end) a held note is real and stays inside its window.
		const tagged: LyricLine[] = [{ time: 10, text: '啊', end: 14 }, { time: 40, text: '明月幾時有把酒' }];
		const holds = generateChart(tagged, DUR, 'standard', HASH, CHART_VERSION, features(false)).notes.filter((x) => x.type === 'hold' && x.t < 40);
		expect(holds.length).toBe(1);
		expect(holds[0].t + holds[0].dur).toBeLessThanOrEqual(14);
	});
});

describe('SBTIME-GATE · 3 · the hit-box border: ONE definition, inside → border → outside', () => {
	it('inside before the hit, ON the border at perfect, outside after — counted from the inside out', () => {
		expect(borderSide(-0.3)).toBe('inside');
		expect(borderSide(0)).toBe('border');
		expect(borderSide(0.3)).toBe('outside');
		expect(growOut(-0.3, 1.6).scale).toBeLessThan(1);
		expect(growOut(0, 1.6).scale).toBe(1);
		expect(growOut(0.3, 1.6).scale).toBeGreaterThan(1);
		expect(growOut(-0.3, 1.6).borderDistance).toBeCloseTo(growOut(0.3, 1.6).borderDistance, 12);
	});
	it('the shape rests exactly on the box border: inset = −border width', () => {
		expect(HIT_SHAPE_INSET).toBe('calc(-1 * var(--hit-border))');
	});
	for (const [skin, shape, box] of [
		['SongBeatSquareSkin', 'note-shape', '.pad {'],
		['SongBeatRoundSkin', 'note-shape', '.pad {'],
		['SongBeatPulseSkin', 'pulse-ring', '.pulse-stage {']
	] as const) {
		it(`${skin}: the box border is --hit-border and the grow-out shape is inset by it`, () => {
			const src = read(`src/lib/components/${skin}.svelte`);
			expect(src).toContain(`<span class="${shape}" style:inset={HIT_SHAPE_INSET}`);
			const boxRule = src.slice(src.indexOf(box), src.indexOf('}', src.indexOf(box)));
			// The pads are buttons, so their border itself is in the one button source (buttons.css).
			if (box === '.pad {') {
				expect(boxRule).toMatch(/--hit-border: \dpx;/);
				expect(src).toMatch(/<button[^>]*class="pad[^"]* btn-game-pad"/);
				expect(read('src/lib/buttons.css')).toMatch(/\.btn-game-pad \{[^}]*border: var\(--hit-border\) solid/);
			} else expect(boxRule).toMatch(/--hit-border: \dpx; border: var\(--hit-border\) solid/);
			const shapeRule = src.slice(src.indexOf(`.${shape} {`), src.indexOf('}', src.indexOf(`.${shape} {`)));
			expect(shapeRule).not.toMatch(/\binset:/); // no private, skin-local box edge
		});
	}
});

describe('SBTIME-GATE · 4 · one clock: the chart lives on the audio clock the judge reads', () => {
	it('shiftLyricLines moves start, end and hand-set stamps together', () => {
		const l: LyricLine[] = [{ time: 1, text: '我愛', end: 3, chars: [{ text: '我', start: 1 }, { text: '愛', start: 2, end: 2.5 }] }];
		expect(shiftLyricLines(l, 0)).toBe(l);
		expect(shiftLyricLines(l, 0.5)).toEqual([{ time: 1.5, text: '我愛', end: 3.5, chars: [{ text: '我', start: 1.5 }, { text: '愛', start: 2.5, end: 3 }] }]);
	});
	it('a chart from shifted lines is the same chart moved by the offset', () => {
		const base = generateChart(breakSong, DUR, 'standard', HASH);
		const moved = generateChart(shiftLyricLines(breakSong, 0.4), DUR, 'standard', HASH);
		expect(moved.notes.map((n) => n.lane)).toEqual(base.notes.map((n) => n.lane));
		moved.notes.forEach((n, i) => expect(n.t).toBeCloseTo(base.notes[i].t + 0.4, 9));
		expect(chartCacheKey(HASH, 'standard', 0.4)).toBe(`${chartCacheKey(HASH, 'standard')}:o40`);
	});
});

describe('SBTIME-GATE · NpGame / NpLyrics wiring (source pins — no jsdom in this project)', () => {
	const game = read('src/lib/components/NpGame.svelte');
	const pane = read('src/lib/components/NpLyrics.svelte');
	it('the chart is generated from the audio-clock lines, keyed by the offset', () => {
		expect(game).toContain('const chartLines = $derived(shiftLyricLines(gameLines, lyricOffset));');
		expect(game).toContain('generateCharChart(chartLines,');
		expect(game).toContain('chartCacheKey(songHash, beat.difficulty, off)');
		expect(game).toContain('charChartCacheKey(songHash, beat.difficulty, off)');
		expect(game).not.toMatch(/generate(Char)?Chart\(gameLines/);
	});
	it('the strip shows the interlude ring (shared segments) and never an interlude word', () => {
		expect(game).toContain('lyricInterludes(gameLines, player.duration)');
		expect(game).toContain('stripStateAt(gameLines, segments, now - lyricOffset)');
		expect(game).toContain("{#if strip.kind === 'interlude'}<InterludeRing");
		expect(game).not.toMatch(/間奏|>Interlude</);
	});
	it('NpLyrics reads the same segment derivation', () => {
		expect(pane).toContain('lyricInterludes(lines, player.duration)');
	});
});
