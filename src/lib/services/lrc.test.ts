import { describe, it, expect } from 'vitest';
import {
	parseLRC,
	blankStampTime,
	toPortableLrc,
	serializeLRC,
	inferQualityFromUrl,
	splitParenLines,
	hiddenByReplace,
	dominantScript,
	reorderPairs,
	lineSeekFraction,
	activeLineAt,
	lyricAnchorMetrics,
	normalizeLyricOffset,
	formatLyricOffset
} from './lrc';

describe('parseLRC', () => {
	// Test 1: sorted ascending by time, blank lines dropped.
	it('parses [mm:ss.xxx] lyrics into a time-sorted array, dropping blanks', () => {
		expect(parseLRC('[00:12.34]hello\n[00:01.00]world')).toEqual([
			{ time: 1, text: 'world' },
			{ time: 12.34, text: 'hello' }
		]);
	});

	// Test 2: the no-millis branch.
	it('handles the no-millis branch [mm:ss]', () => {
		expect(parseLRC('[01:05]line')).toEqual([{ time: 65, text: 'line' }]);
	});

	it('returns [] for empty/falsy input', () => {
		expect(parseLRC('')).toEqual([]);
	});

	it('drops lines whose text is blank after stripping the timestamp', () => {
		expect(parseLRC('[00:00.00]\n[00:02.00]kept')).toEqual([{ time: 2, text: 'kept' }]);
	});
});

// quick-261116-lyrux: serializeLRC is parseLRC's inverse (translated-lyrics file embed).
describe('stamps with a colon before the hundredths ([00:15:33])', () => {
	const T = ['[00:15:33]空が見える', '[00:19:00]歩く', '[00:21:05]'];

	it('parseLRC reads them as [00:15.33], a timed blank included', () => {
		expect(parseLRC(T.join('\n'))).toEqual(parseLRC('[00:15.33]空が見える\n[00:19.00]歩く\n[00:21.05]'));
		expect(parseLRC(T.join('\n')).map((l) => [l.time, l.text, l.end])).toEqual([[15.33, '空が見える', undefined], [19, '歩く', 21.05]]);
	});

	it('the explicit end tag, the blank row and the export form read them too', () => {
		expect(parseLRC('[00:10:50][00:12:00]a')).toEqual([{ time: 10.5, end: 12, text: 'a' }]);
		expect(blankStampTime('[00:21:05]')).toBe(21.05);
		expect(toPortableLrc('[00:10:50][00:12:00]a')).toBe('[00:10:50]a\n[00:12:00]');
	});
});

describe('serializeLRC', () => {
	it('formats [mm:ss.xx] stamps with centiseconds', () => {
		expect(
			serializeLRC([
				{ time: 1, text: 'world' },
				{ time: 65.5, text: 'line' },
				{ time: 600.25, text: 'late' }
			])
		).toBe('[00:01.00]world\n[01:05.50]line\n[10:00.25]late');
	});
	it('substitutes per-index texts (the translation column) when given', () => {
		const lines = [
			{ time: 1, text: '사랑해' },
			{ time: 2, text: '오늘 밤' }
		];
		expect(serializeLRC(lines, ['愛你', '今晚'])).toBe('[00:01.00]愛你\n[00:02.00]今晚');
	});
	it('drops blank final texts, mirroring parseLRC', () => {
		expect(
			serializeLRC(
				[
					{ time: 1, text: 'kept' },
					{ time: 2, text: 'gone' }
				],
				['kept', '  ']
			)
		).toBe('[00:01.00]kept');
	});
	it('round-trips through parseLRC (times to the centisecond, texts intact)', () => {
		const lines = [
			{ time: 3.21, text: 'alpha' },
			{ time: 42, text: 'beta' },
			{ time: 125.75, text: 'gamma' }
		];
		expect(parseLRC(serializeLRC(lines))).toEqual(lines);
	});
	it('returns an empty string for no lines', () => {
		expect(serializeLRC([])).toBe('');
	});
});

describe('inferQualityFromUrl', () => {
	// Test 3: lossless vs 320k branches.
	it('returns lossless for .flac', () => {
		expect(inferQualityFromUrl('https://x/y.flac')).toEqual({ tag: 'lossless', label: 'LOSSLESS' });
	});

	it('returns 320k for .mp3 (the everything-else branch)', () => {
		expect(inferQualityFromUrl('https://x/y.mp3')).toEqual({ tag: '320k', label: '320K' });
	});

	it('treats wav/ape/alac/aiff as lossless', () => {
		for (const ext of ['wav', 'ape', 'alac', 'aiff']) {
			expect(inferQualityFromUrl(`https://x/y.${ext}`)).toEqual({
				tag: 'lossless',
				label: 'LOSSLESS'
			});
		}
	});

	it('returns {tag:null,label:""} for a null url', () => {
		expect(inferQualityFromUrl(null)).toEqual({ tag: null, label: '' });
	});

	it('ignores query strings when sniffing the extension', () => {
		expect(inferQualityFromUrl('https://x/y.flac?token=abc')).toEqual({
			tag: 'lossless',
			label: 'LOSSLESS'
		});
	});
});

describe('splitParenLines', () => {
	it('splits a line with one ASCII parens clause into two entries sharing the timestamp', () => {
		const out = splitParenLines([{ time: 10, text: 'or never (我们可以一同去往世界各地)' }]);
		expect(out).toEqual([
			{ time: 10, text: 'or never' },
			{ time: 10, text: '我们可以一同去往世界各地', fromParen: true }
		]);
	});

	it('recognises full-width parens too', () => {
		const out = splitParenLines([{ time: 5, text: '愛 (love) ／ 永遠（forever）' }]);
		expect(out[0]).toEqual({ time: 5, text: '愛 ／ 永遠' });
		expect(out[1]).toEqual({ time: 5, text: 'love', fromParen: true });
		expect(out[2]).toEqual({ time: 5, text: 'forever', fromParen: true });
		expect(out).toHaveLength(3);
	});

	it('passes lines without parens through untouched (no fromParen)', () => {
		const out = splitParenLines([{ time: 0, text: 'plain line' }]);
		expect(out).toEqual([{ time: 0, text: 'plain line' }]);
	});

	it('treats a whole-line parens (no other text) as a single line, no split', () => {
		const out = splitParenLines([{ time: 1, text: '(only this)' }]);
		expect(out).toEqual([{ time: 1, text: '(only this)' }]);
	});

	it('recognises all 9 bracket pairs when the clause script mismatches the main text', () => {
		// Latin main text + a CJK (Han) clause in each bracket type → each splits out.
		const pairs: [string, string][] = [
			['（', '）'],
			['(', ')'],
			['【', '】'],
			['[', ']'],
			['［', '］'],
			['「', '」'],
			['『', '』'],
			['〈', '〉'],
			['《', '》']
		];
		for (const [open, close] of pairs) {
			const out = splitParenLines([{ time: 2, text: `main line ${open}副歌${close}` }]);
			expect(out).toEqual([
				{ time: 2, text: 'main line' },
				{ time: 2, text: '副歌', fromParen: true }
			]);
		}
	});

	it('splits a CJK clause out of a Latin line (script mismatch)', () => {
		const out = splitParenLines([{ time: 10, text: 'or never （我们可以一同去往世界各地）' }]);
		expect(out).toEqual([
			{ time: 10, text: 'or never' },
			{ time: 10, text: '我们可以一同去往世界各地', fromParen: true }
		]);
	});

	it('NEVER drops a same-script bracketed clause — Latin backing vocals stay inline', () => {
		const out = splitParenLines([{ time: 3, text: 'oh yeah (oh oh)' }]);
		// same script (latin/latin) → no split, no fromParen entry, clause survives in text
		expect(out).toEqual([{ time: 3, text: 'oh yeah (oh oh)' }]);
		expect(out.some((l) => l.fromParen)).toBe(false);
	});

	it('NEVER drops a same-script CJK bracketed clause — Han quote stays inline', () => {
		const out = splitParenLines([{ time: 4, text: '愛「だよ」永遠' }]);
		// 'だよ' has kana → kana; main '愛永遠' is han → these DIFFER, so it WOULD split.
		// Use an all-Han same-script case to assert never-drop:
		const out2 = splitParenLines([{ time: 4, text: '我爱你「真的」哦' }]);
		expect(out2).toEqual([{ time: 4, text: '我爱你「真的」哦' }]);
		expect(out2.some((l) => l.fromParen)).toBe(false);
		// (out is referenced to keep the kana-vs-han mismatch documented)
		expect(out.some((l) => l.fromParen)).toBe(true);
	});

	it('passes a whole-line bracket / section marker through unsplit (D-09)', () => {
		expect(splitParenLines([{ time: 0, text: '[Chorus]' }])).toEqual([
			{ time: 0, text: '[Chorus]' }
		]);
		expect(splitParenLines([{ time: 1, text: '【副歌】' }])).toEqual([
			{ time: 1, text: '【副歌】' }
		]);
	});

	it('pairs each open bracket with its MATCHING close on a mixed-bracket line (Pitfall 4)', () => {
		// 愛（love）【chorus】: main text is Han (愛); both clauses are Latin → both split.
		const out = splitParenLines([{ time: 6, text: '愛（love）【chorus】' }]);
		expect(out).toEqual([
			{ time: 6, text: '愛' },
			{ time: 6, text: 'love', fromParen: true },
			{ time: 6, text: 'chorus', fromParen: true }
		]);
	});

	it('keeps a same-script clause inline while splitting a mismatched one on the same line', () => {
		// Latin main + Latin clause (oh oh) stays; Han clause splits out.
		const out = splitParenLines([{ time: 8, text: 'sing (oh oh) （副歌）' }]);
		expect(out).toEqual([
			{ time: 8, text: 'sing (oh oh)' },
			{ time: 8, text: '副歌', fromParen: true }
		]);
	});
});

describe('lineSeekFraction', () => {
	it('returns time/duration when duration > 0', () => {
		expect(lineSeekFraction(30, 120)).toBe(0.25);
		expect(lineSeekFraction(0, 100)).toBe(0);
	});

	it('returns null when duration === 0', () => {
		expect(lineSeekFraction(10, 0)).toBeNull();
	});

	it('returns null for negative or non-finite duration', () => {
		expect(lineSeekFraction(10, -5)).toBeNull();
		expect(lineSeekFraction(10, Infinity)).toBeNull();
		expect(lineSeekFraction(10, NaN)).toBeNull();
	});

	// quick-260926-mis: a realigned line seeks to where it is actually sung (line.time + offset).
	it('shifts by offsetSec, floors at 0, and keeps the duration guard first', () => {
		expect(lineSeekFraction(5, 100, 3)).toBeCloseTo(0.08, 10);
		expect(lineSeekFraction(5, 100, -10)).toBe(0);
		expect(lineSeekFraction(5, 100)).toBe(0.05);
		expect(lineSeekFraction(5, 0, 3)).toBeNull();
	});
});

describe('lrc pipeline idempotency', () => {
	it('splitParenLines(reorderPairs(parseLRC(x))) is stable when applied twice', () => {
		const raw =
			'[00:10.00]we can go anywhere together\n' +
			'[00:10.00]我们可以一同去往世界各地\n' +
			'[00:20.00]another line （副歌）\n' +
			'[00:30.00]plain line';
		const pipe = (txt: string) => splitParenLines(reorderPairs(parseLRC(txt)));
		const once = pipe(raw);
		// Re-running reorder+split over the already-processed lines must be a no-op
		// (deterministic pure function of input — Pitfall 2 action item).
		const twice = splitParenLines(reorderPairs(once));
		expect(twice).toEqual(once);
	});
});

describe('dominantScript', () => {
	it('classifies a pure-Han (CN) line as han', () => {
		expect(dominantScript('稻香')).toBe('han');
	});

	it('classifies a kanji+kana (JP) line as kana — any kana presence wins over Han count (A1)', () => {
		expect(dominantScript('君のため')).toBe('kana');
		// kanji-heavy JP line with only a little kana still resolves to kana
		expect(dominantScript('心配だ')).toBe('kana');
	});

	it('classifies a hangul (KR) line as hangul', () => {
		expect(dominantScript('사랑해')).toBe('hangul');
	});

	it('classifies an English (latin) line as latin', () => {
		expect(dominantScript('or never')).toBe('latin');
	});

	it('classifies a digits/punctuation-only line as other', () => {
		expect(dominantScript('123 ... !!!')).toBe('other');
		expect(dominantScript('')).toBe('other');
	});

	it('resolves a mixed Han+Latin line by max count (no kana → max wins)', () => {
		// mostly Han, a couple of latin chars → han
		expect(dominantScript('告白气球 oh')).toBe('han');
		// mostly latin, a couple of Han → latin
		expect(dominantScript('hello world 你')).toBe('latin');
	});
});

describe('reorderPairs', () => {
	it('moves the EN original above its CN translation within a same-timestamp group', () => {
		// Song is EN-dominant overall; CN line is the translation → original (EN) first.
		const input = [
			{ time: 10, text: '我们可以一同去往世界各地' },
			{ time: 10, text: 'we can go anywhere together' }
		];
		const out = reorderPairs(input);
		expect(out).toEqual([
			{ time: 10, text: 'we can go anywhere together' },
			{ time: 10, text: '我们可以一同去往世界各地', isTranslation: true }
		]);
	});

	it('returns a pure-CN song unchanged (no-op)', () => {
		const input = [
			{ time: 0, text: '稻香' },
			{ time: 5, text: '麦田' },
			{ time: 10, text: '回家' }
		];
		expect(reorderPairs(input)).toEqual(input);
	});

	it('moves a JP-kana original above its CN translation', () => {
		const input = [
			{ time: 3, text: '永远的爱' },
			{ time: 3, text: '君のため' }
		];
		const out = reorderPairs(input);
		expect(out).toEqual([
			{ time: 3, text: '君のため' },
			{ time: 3, text: '永远的爱', isTranslation: true }
		]);
	});

	it('moves a KR-hangul original above its CN translation', () => {
		const input = [
			{ time: 7, text: '我爱你' },
			{ time: 7, text: '사랑해' }
		];
		const out = reorderPairs(input);
		expect(out).toEqual([
			{ time: 7, text: '사랑해' },
			{ time: 7, text: '我爱你', isTranslation: true }
		]);
	});

	it('preserves stable relative order of non-reordered lines in a 3-line group', () => {
		// EN-dominant song; one EN original + two CN translation siblings.
		// Original moves to front; the two CN lines keep their relative order.
		const input = [
			{ time: 4, text: '第一句翻译' },
			{ time: 4, text: 'the only english line' },
			{ time: 4, text: '第二句翻译' }
		];
		const out = reorderPairs(input);
		expect(out).toEqual([
			{ time: 4, text: 'the only english line' },
			{ time: 4, text: '第一句翻译', isTranslation: true },
			{ time: 4, text: '第二句翻译', isTranslation: true }
		]);
	});

	it('is idempotent: reorderPairs(reorderPairs(x)) === reorderPairs(x)', () => {
		const input = [
			{ time: 10, text: '我们可以一同去往世界各地' },
			{ time: 10, text: 'we can go anywhere together' },
			{ time: 20, text: '另一句' },
			{ time: 20, text: 'another line here' }
		];
		const once = reorderPairs(input);
		const twice = reorderPairs(once);
		expect(twice).toEqual(once);
	});
});

// quick-260919-1we: the active-line scan, lifted verbatim out of NowPlaying so the Nowbar's one-line
// variant shares it. These assertions ARE the extraction's regression gate — NowPlaying's scroll
// anchor and its sibling-active test both read this return, so a "cleanup" that changed the group
// contract would silently desync the highlighted line from the scrolled-to line.
describe('activeLineAt', () => {
	const L = (time: number, text: string) => ({ time, text });

	it('is inactive before the first timestamp', () => {
		expect(activeLineAt([L(5, 'a'), L(10, 'b')], 0)).toEqual({ idx: -1, time: -1 });
		expect(activeLineAt([L(5, 'a')], 4.99)).toEqual({ idx: -1, time: -1 });
	});

	it('activates at/after a timestamp — exactly ON the boundary counts', () => {
		const lines = [L(5, 'a'), L(10, 'b')];
		expect(activeLineAt(lines, 5)).toEqual({ idx: 0, time: 5 });
		expect(activeLineAt(lines, 7.2)).toEqual({ idx: 0, time: 5 });
		expect(activeLineAt(lines, 10)).toEqual({ idx: 1, time: 10 });
	});

	it('anchors a same-timestamp GROUP on its FIRST entry (do not "fix" this to the last)', () => {
		// The CN original + inline-translation pair, the reason the contract is what it is.
		const lines = [L(5, 'original'), L(5, 'translation'), L(5, '(paren)'), L(9, 'next')];
		expect(activeLineAt(lines, 6)).toEqual({ idx: 0, time: 5 });
		// `time` is what every sibling compares against to render itself active.
		expect(lines.filter((l) => l.time === activeLineAt(lines, 6).time)).toHaveLength(3);
	});

	it('an empty array is inactive', () => {
		expect(activeLineAt([], 12)).toEqual({ idx: -1, time: -1 });
	});

	it('past the final timestamp the last line stays active (no wrap, no reset)', () => {
		const lines = [L(5, 'a'), L(10, 'b')];
		expect(activeLineAt(lines, 10_000)).toEqual({ idx: 1, time: 10 });
	});

	// quick-260926-mis: positive offset = lyrics shifted LATER, so the lyric clock is now - offset.
	it('scans against now - offsetSec; omitted offset is identical to today', () => {
		const lines = [L(5, 'a'), L(10, 'b')];
		expect(activeLineAt(lines, 7, 3)).toEqual({ idx: -1, time: -1 });
		expect(activeLineAt(lines, 7, -3)).toEqual({ idx: 1, time: 10 });
		expect(activeLineAt(lines, 7)).toEqual({ idx: 0, time: 5 });
	});

	// quick-261122-tsfix regression witness: a lyric whose every stamp sits AT the duration
	// (the 刺蝟的智慧 case) can never activate a line before the song is over — this is WHY
	// the repair lives in the editor (hasDegenerateStamps + re-time), not in this scan.
	it('all stamps at the duration never activate', () => {
		const lines = [L(222, 'a'), L(222, 'b'), L(222, 'c')];
		expect(activeLineAt(lines, 0)).toEqual({ idx: -1, time: -1 });
		expect(activeLineAt(lines, 100)).toEqual({ idx: -1, time: -1 });
		expect(activeLineAt(lines, 221.9)).toEqual({ idx: -1, time: -1 });
	});
});

describe('normalizeLyricOffset (quick-260926-mis)', () => {
	it('maps non-finite to 0', () => {
		expect(normalizeLyricOffset(NaN)).toBe(0);
		expect(normalizeLyricOffset(Infinity)).toBe(0);
		expect(normalizeLyricOffset(-Infinity)).toBe(0);
	});

	it('rounds to 0.1s, half up', () => {
		expect(normalizeLyricOffset(2.34)).toBe(2.3);
		expect(normalizeLyricOffset(2.35)).toBe(2.4);
		expect(normalizeLyricOffset(0)).toBe(0);
	});

	it('folds -0 to +0', () => {
		expect(Object.is(normalizeLyricOffset(-0.04), 0)).toBe(true);
	});

	it('clamps to ±600s', () => {
		expect(normalizeLyricOffset(9999)).toBe(600);
		expect(normalizeLyricOffset(-9999)).toBe(-600);
	});
});

describe('formatLyricOffset (quick-260926-mis)', () => {
	it('signs every value, one decimal, U+2212 minus', () => {
		expect(formatLyricOffset(0)).toBe('+0.0s');
		expect(formatLyricOffset(1.5)).toBe('+1.5s');
		expect(formatLyricOffset(-2.3)).toBe('\u22122.3s');
		expect(formatLyricOffset(12)).toBe('+12.0s');
	});
});

describe('lyricAnchorMetrics', () => {
	// Centring case (anchorPct 50, the default): the visible band IS the whole container (full sheet /
	// desktop column), so the head and tail padding come out symmetric.
	it('centres in the band and pads head/tail symmetrically when band == container', () => {
		expect(
			lyricAnchorMetrics({
				visTopWithin: 0,
				visHeight: 800,
				clientHeight: 800,
				lineHeight: 40,
				anchorPct: 50
			})
		).toEqual({ anchorWithin: 380, padTop: 380, padBottom: 380 });
	});

	// quick-260926-m72: anchorPct is a percent of the visible band — 0 puts the line top on the band
	// top, 100 puts the line bottom on the band bottom; out-of-range clamps, non-finite reads as 0.
	it.each([
		[0, { anchorWithin: 0, padTop: 0, padBottom: 60 }],
		[100, { anchorWithin: 60, padTop: 60, padBottom: 0 }],
		[25, { anchorWithin: 15, padTop: 15, padBottom: 45 }],
		[150, { anchorWithin: 60, padTop: 60, padBottom: 0 }],
		[Number.NaN, { anchorWithin: 0, padTop: 0, padBottom: 60 }]
	])('anchors at anchorPct %s of the visible band', (anchorPct, expected) => {
		expect(
			lyricAnchorMetrics({ visTopWithin: 0, visHeight: 100, clientHeight: 100, lineHeight: 40, anchorPct })
		).toEqual(expected);
	});

	// Half sheet: the container spans the viewport but only a sub-band of it is visible. The tail pad
	// must use clientHeight (what the browser clamps scrollTop against), NOT the shorter visHeight.
	it('pads the tail against clientHeight, not the shorter visible band', () => {
		expect(
			lyricAnchorMetrics({
				visTopWithin: 0,
				visHeight: 400,
				clientHeight: 800,
				lineHeight: 40,
				anchorPct: 50
			})
		).toEqual({ anchorWithin: 180, padTop: 180, padBottom: 580 });
	});

	// A mid-transition measurement must never reach the DOM as `NaNpx` or a negative padding.
	it('clamps non-finite and negative measurements to finite, non-negative output', () => {
		const out = lyricAnchorMetrics({
			visTopWithin: Number.NaN,
			visHeight: Number.NaN,
			clientHeight: 0,
			lineHeight: -40,
			anchorPct: Number.POSITIVE_INFINITY
		});
		for (const v of Object.values(out)) {
			expect(Number.isFinite(v)).toBe(true);
			expect(v).toBeGreaterThanOrEqual(0);
		}
	});

	// IDENTITY: the default (50) must be bit-identical to the centre expression that shipped before
	// the anchor became configurable.
	it('reproduces the previous centre expression at anchorPct 50 for finite inputs', () => {
		const cases = [
			{ visTopWithin: 0, visHeight: 791, clientHeight: 791, lineHeight: 27 },
			{ visTopWithin: 120, visHeight: 305, clientHeight: 900, lineHeight: 54 },
			{ visTopWithin: 7, visHeight: 100, clientHeight: 100, lineHeight: 21 }
		];
		for (const c of cases) {
			expect(lyricAnchorMetrics({ ...c, anchorPct: 50 }).anchorWithin).toBe(
				c.visTopWithin + c.visHeight / 2 - c.lineHeight / 2
			);
		}
	});
});

describe('hiddenByReplace (openmusic-japanese-lines-hidden-behind-zh-2026-12-31)', () => {
	const lines = splitParenLines(reorderPairs(parseLRC('[00:10.00]愛してる (我爱你)\n[00:20.00]さよなら\n[00:20.00]只有再见\n[00:30.00]ひとり')));
	const hidden = (o: Partial<Parameters<typeof hiddenByReplace>[2]>) =>
		lines.filter((_, i) => hiddenByReplace(lines, i, { mode: 'replace', translationOn: true, siblingShown: true, ...o })).map((l) => l.text);

	it('hides only originals that have a translation at their stamp', () => {
		expect(hidden({})).toEqual(['愛してる', 'さよなら']);
	});
	it('hides nothing with translation off, in below mode, or when the translation is not shown', () => {
		expect(hidden({ translationOn: false })).toEqual([]);
		expect(hidden({ mode: 'below' })).toEqual([]);
		expect(hidden({ siblingShown: false })).toEqual([]);
	});
});
