// quick-261122-ugcb4 — wiring pins for the per-character highlight (the maths lives in
// services/lyric-chars.test.ts). Two surfaces, opposite richness (Hector 2026-11-20 20:31):
// the NowPlaying pane sweeps character by character; the Nowbar keeps one simple underline.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { reflowCharText, groupCharSpansBySurfaces, allocateChars, displayCharSpansFor, charSpansFor, charFillAt, songSyllableRate } from '$lib/services/lyric-chars';
import { lineEndAt, lineProgressAt, activeLineAt, parseLRC, lyricSongRate } from '$lib/services/lrc';

const np = readFileSync('src/lib/components/NpLyrics.svelte', 'utf-8');
const bar = readFileSync('src/lib/components/Nowbar.svelte', 'utf-8');
const script = readFileSync('src/lib/stores/lyric-script.svelte.ts', 'utf-8');

describe('NpLyrics per-character sweep', () => {
	it('reads characters through displayCharSpansFor (charSpansFor + sung-end estimation, quick-261130-sungend)', () => {
		expect(np).toContain("import { displayCharSpansFor, charFillAt, groupCharSpansBySurfaces, type TimedChar } from '$lib/services/lyric-chars'");
		expect(np).toContain('displayCharSpansFor(l, lineEndAt(lines, i, player.duration), songRate)');
	});
	it('sungend: both surfaces derive the song rate per LYRICS through the ONE lyricSongRate', () => {
		expect(np).toContain('const songRate = $derived(lyricSongRate(lines, player.duration));');
		expect(bar).toContain('const lyricRate = $derived(lyricSongRate(lyricLines, player.duration));');
	});
	it('only sung lines of the active group sweep (translations keep the plain line)', () => {
		expect(np).toContain('if (l.time !== activeTime || l.fromParen || l.isTranslation) continue;');
	});
	it('paints per frame off the audio clock, minus the lyric offset, into --p only', () => {
		expect(np).toContain('player.liveTime() - off');
		expect(np).toContain("el.style.setProperty('--p'");
		expect(np).toContain('cancelAnimationFrame(raf)');
	});
	it('keeps the per-frame path paint-only (no filter on the swept glyphs)', () => {
		const css = np.slice(np.indexOf('.lyrics .ch {'), np.indexOf('}', np.indexOf('.lyrics .ch {')));
		expect(css).not.toContain('filter');
	});
	it('the Nowbar carries no character sweep', () => {
		expect(bar).not.toMatch(/charSpansFor|class="ch"/);
	});
});

describe('sweepfix — no full-line white flash at line change (Hector 2026-11-22)', () => {
	it('a swept line carries .sweep alongside .active, except in replace mode (no sweep there)', () => {
		expect(np).toContain('class:sweep={sweepLine}');
		expect(np).toContain("settings.translateMode === 'replace'");
	});
	it('.sweep keeps the 72% unsung colour and no shadow, AFTER the .active rule so it wins (quick-261213-lyrwhite)', () => {
		const activeAt = np.indexOf('.lyrics p.active {');
		const sweepAt = np.indexOf('.lyrics p.sweep {');
		expect(activeAt).toBeGreaterThan(-1);
		expect(sweepAt).toBeGreaterThan(activeAt);
		const css = np.slice(sweepAt, np.indexOf('}', sweepAt));
		expect(css).toContain('color: color-mix(in srgb, var(--color-text) 72%, transparent)');
		expect(css).toContain('text-shadow: none');
		expect(css).not.toContain('font-weight');
	});
	it('the swept glyphs themselves carry no inherited text-shadow', () => {
		const css = np.slice(np.indexOf('.lyrics .ch {'), np.indexOf('}', np.indexOf('.lyrics .ch {')));
		expect(css).toContain('text-shadow: none');
	});
	it('the furigana branch sweeps too: surfaces re-group the timed characters into .ch spans', () => {
		expect(np).toContain('groupCharSpansBySurfaces(chs, spans.map((s) => s.surface))');
		expect(np).toContain('furiChars.get(i)?.[si]');
		// both the ruby (chosen) and plain (unread) furigana spans render .ch on the active line
		expect(np.match(/furiChars[\s\S]{0,2000}class="ch"/g)?.length).toBeGreaterThan(0);
	});
	it('groupCharSpansBySurfaces groups, splits straddles in time proportion, and refuses mismatches', () => {
		const chars = allocateChars('愛してる', 0, 4); // 4 chars, 1s each
		expect(groupCharSpansBySurfaces(chars, ['愛し', 'てる'])?.map((g) => g.map((c) => c.text).join(''))).toEqual(['愛し', 'てる']);
		const split = groupCharSpansBySurfaces([{ text: '愛し', start: 0, end: 2 }], ['愛', 'し']);
		expect(split).toEqual([
			[{ text: '愛', start: 0, end: 1 }],
			[{ text: 'し', start: 1, end: 2 }]
		]);
		expect(groupCharSpansBySurfaces(chars, ['愛し'])).toBeNull();
		expect(groupCharSpansBySurfaces([], ['愛'])).toBeNull();
	});
});

describe('script lock keeps hand-set character timing', () => {
	it('parseLyrics re-slices spans onto the re-scripted text', () => {
		expect(script).toContain('reflowCharText(l.chars, text)');
	});
	it('reflowCharText maps grapheme-for-grapheme, null on a count mismatch', () => {
		const spans = [
			{ text: '愛', start: 1, end: 2 },
			{ text: '國', start: 2, end: 3 }
		];
		expect(reflowCharText(spans, '爱国')).toEqual([
			{ text: '爱', start: 1, end: 2 },
			{ text: '国', start: 2, end: 3 }
		]);
		expect(reflowCharText(spans, '爱')).toBeNull();
	});
});

// quick-261130-sungend — the NpLyrics render path end-to-end over a parsed LRC: the exact maths the
// component runs (songRate over sung lines → displayCharSpansFor per active line).
describe('sungend — NpLyrics render path', () => {
	const lrc = [
		'[00:00.00]一二三四五六七八',
		'[00:03.00]一二三四五六七八',
		'[00:06.00]一二三四五六七八',
		'[00:09.00]我愛你',
		'[00:21.00]<00:21.00>我<00:24.00>愛<00:28.00>你',
		'[00:33.00]完'
	].join('\n');
	const lines = parseLRC(lrc);
	const dur = 40;
	const rate = songSyllableRate(lines.map((l, i) => ({ text: l.text, start: l.time, end: lineEndAt(lines, i, dur) })));
	const spansAt = (i: number) => displayCharSpansFor(lines[i], lineEndAt(lines, i, dur), rate);

	it('calibrates from the normal-density lines (3s / 8 = 0.375 s/syllable)', () => {
		expect(rate).toBeCloseTo(0.375, 6);
		expect(lyricSongRate(lines, dur)).toBe(rate);
	});
	it('lyricSongRate skips translations / paren clauses (they never calibrate the sung rate)', () => {
		const withTr = [...lines.slice(0, 3).map((l) => ({ ...l, isTranslation: true })), ...lines.slice(3)];
		expect(lyricSongRate(withTr, dur)).not.toBe(rate);
	});
	it('gate 5: explicit-stamp lines render with their own spans untouched', () => {
		expect(spansAt(4)).toEqual(charSpansFor(lines[4], lineEndAt(lines, 4, dur)));
		expect(spansAt(4).map((c) => [c.start, c.end])).toEqual([[21, 24], [24, 28], [28, 33]]);
	});
	it('the long-gap short line finishes its sweep early, normal lines are untouched', () => {
		const sw = spansAt(3);
		expect(sw[sw.length - 1].end).toBeLessThan(12);
		expect(spansAt(0)).toEqual(charSpansFor(lines[0], 3));
	});
	it('gate 6: after the display end all --p = 1 AND the line is still the active line until the next', () => {
		const sw = spansAt(3);
		for (const t of [13, 17, 20.9]) {
			expect(activeLineAt(lines, t).idx).toBe(3);
			expect(sw.map((c) => charFillAt(c, t))).toEqual([1, 1, 1]);
		}
		expect(activeLineAt(lines, 21).idx).toBe(4);
	});
	it('sibling: the Nowbar underline (lineProgressAt + songRate) fills by the same display end', () => {
		const sw = spansAt(3);
		const doneAt = sw[sw.length - 1].end;
		expect(lineProgressAt(lines, doneAt + 0.01, 0, dur, rate).frac).toBe(1);
		expect(lineProgressAt(lines, doneAt + 0.01, 0, dur).frac).toBeLessThan(0.5); // no rate → legacy maths
		expect(lineProgressAt(lines, 22, 0, dur, rate)).toEqual(lineProgressAt(lines, 22, 0, dur)); // explicit stamps
		expect(bar).toContain('lineProgressAt(lines, player.liveTime(), off, dur, rate)');
	});
	it('display only: LRC serialization and the editor keep the true lineEndAt', () => {
		const ser = readFileSync('src/lib/services/lrc.ts', 'utf-8');
		expect(ser).toContain('serializeCharSpans(charSpansFor(lines[i], lineEndAt(lines, i)), lineEndAt(lines, i))');
		const ed = readFileSync('src/lib/components/LyricsEditor.svelte', 'utf-8');
		expect(ed).not.toMatch(/displayCharSpansFor|sungDisplayEnd|songSyllableRate/);
	});
});

describe('lyrwhite — highlight stands out (Hector 2026-12-13)', () => {
	it('inactive 46% < unsung tail 72% < sung pure white, with a glow on the active line', () => {
		expect(np).toContain('color: color-mix(in srgb, var(--color-text) 46%, transparent)');
		expect(np).toContain('var(--color-lyric-active) calc(var(--p) * 100% - 0.12em)');
		expect(np).toContain('color-mix(in srgb, var(--color-text) 72%, transparent) calc(var(--p) * 100% + 0.12em)');
		const activeAt = np.indexOf('.lyrics p.active {');
		const css = np.slice(activeAt, np.indexOf('}', activeAt));
		expect(css).toContain('color: var(--color-lyric-active)');
		expect(css).toContain('0 0 18px');
	});
});
