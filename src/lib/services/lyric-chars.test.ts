// quick-261122-ugcb4 — the character layer: pre-allocation, enhanced-LRC round-trip, 0.1s edits.
import { describe, it, expect } from 'vitest';
import {
	splitLineChars,
	allocateChars,
	parseCharStamps,
	serializeCharSpans,
	charSpansFor,
	isAllocation,
	nudgeCharStart,
	setCharStart,
	retimeChars,
	charFillAt,
	MIN_CHAR_SEC,
	syllableWeight,
	songSyllableRate,
	sungDisplayEnd,
	displayCharSpansFor,
	SUNG_RATE_FALLBACK
} from './lyric-chars';
import { parseLRC, serializeLRC } from './lrc';

describe('pre-allocation — the layer never starts blank', () => {
	it('splits graphemes, folding whitespace onto the previous character', () => {
		expect(splitLineChars('我愛你')).toEqual(['我', '愛', '你']);
		expect(splitLineChars('I love')).toEqual(['I ', 'l', 'o', 'v', 'e']);
		expect(splitLineChars('👍🏽ok')).toEqual(['👍🏽', 'o', 'k']);
	});
	it('equal share of the line window, in singing order, ending exactly at the line end', () => {
		const a = allocateChars('我愛你', 12, 15);
		expect(a.map((c) => [c.text, c.start, c.end])).toEqual([
			['我', 12, 13],
			['愛', 13, 14],
			['你', 14, 15]
		]);
	});
	it('charSpansFor allocates when a line has no hand-set characters', () => {
		const spans = charSpansFor({ text: 'abcd', time: 0 }, 4);
		expect(spans.map((c) => c.start)).toEqual([0, 1, 2, 3]);
		expect(isAllocation(spans, 'abcd', 0, 4)).toBe(true);
	});
	it('falls back to allocation when explicit spans no longer match the text (edited line)', () => {
		const spans = charSpansFor({ text: 'xyz', time: 0, chars: [{ text: 'a', start: 0, end: 1 }] }, 3);
		expect(spans.map((c) => c.text)).toEqual(['x', 'y', 'z']);
	});
});

describe('enhanced-LRC format — lossless structured data', () => {
	it('parses starts, implicit ends and an explicit end marker (held note / gap)', () => {
		const p = parseCharStamps('<00:12.00>我<00:12.80>愛<00:13.50>你<00:14.60>');
		expect(p?.text).toBe('我愛你');
		expect(p?.chars).toEqual([
			{ text: '我', start: 12, end: 12.8 },
			{ text: '愛', start: 12.8, end: 13.5 },
			{ text: '你', start: 13.5, end: 14.6 }
		]);
	});
	it('a mid-line end marker ends the previous character before the next starts', () => {
		const p = parseCharStamps('<00:01.00>a<00:01.50><00:02.00>b');
		expect(p?.chars).toEqual([
			{ text: 'a', start: 1, end: 1.5 },
			{ text: 'b', start: 2 }
		]);
	});
	it('serialize ∘ parse round-trips (centisecond precision)', () => {
		const chars = [
			{ text: '我', start: 12, end: 12.8 },
			{ text: '愛', start: 12.8, end: 13.2 },
			{ text: '你', start: 13.5, end: 14.6 }
		];
		const s = serializeCharSpans(chars, 15);
		expect(s).toBe('<00:12.00>我<00:12.80>愛<00:13.20><00:13.50>你<00:14.60>');
		const back = parseCharStamps(s);
		expect(charSpansFor({ text: back!.text, time: 12, chars: back!.chars }, 15)).toEqual(chars);
	});
	it('word-level enhanced LRC from elsewhere parses as word spans', () => {
		const p = parseCharStamps('<00:01.00>hello <00:02.00>world');
		expect(p?.text).toBe('hello world');
		expect(p?.chars.map((c) => c.text)).toEqual(['hello ', 'world']);
	});
	it('parseLRC strips character stamps from display text and keeps the spans', () => {
		const [l] = parseLRC('[00:12.00][00:15.00]<00:12.00>我<00:13.00>愛<00:14.00>你');
		expect(l.text).toBe('我愛你');
		expect(l.end).toBe(15);
		expect(l.chars?.length).toBe(3);
	});
	it('serializeLRC writes hand-set spans back; lines without them stay byte-clean', () => {
		const lrc = '[00:12.00][00:15.00]<00:12.00>我<00:13.00>愛<00:14.00>你\n[00:15.00]plain';
		expect(serializeLRC(parseLRC(lrc))).toBe(lrc);
	});
});

describe('0.1s boundary editing', () => {
	const base = allocateChars('abc', 0, 3); // a 0–1, b 1–2, c 2–3
	it('nudging a start moves the shared boundary with the previous character', () => {
		const n = nudgeCharStart(base, 1, 0.1, 0, 3);
		expect(n[1].start).toBeCloseTo(1.1);
		expect(n[0].end).toBeCloseTo(1.1);
		expect(n[2]).toEqual(base[2]);
	});
	it('character 0 is anchored to the line start (no-op)', () => {
		expect(nudgeCharStart(base, 0, 0.1, 0, 3)).toEqual(base);
	});
	it('clamps so every character keeps a minimum length', () => {
		const n = setCharStart(base, 1, 5, 0, 3);
		expect(n[1].start).toBeCloseTo(2 - MIN_CHAR_SEC);
		const m = setCharStart(base, 1, -5, 0, 3);
		expect(m[1].start).toBeCloseTo(MIN_CHAR_SEC);
	});
	it('retime maps spans linearly onto a moved / resized line window', () => {
		const r = retimeChars(base, { start: 0, end: 3 }, { start: 10, end: 16 });
		expect(r.map((c) => [c.start, c.end])).toEqual([
			[10, 12],
			[12, 14],
			[14, 16]
		]);
	});
});

describe('charFillAt — the per-character highlight', () => {
	const c = { text: '愛', start: 1, end: 2 };
	it('0 before, fraction during, 1 after', () => {
		expect(charFillAt(c, 0.5)).toBe(0);
		expect(charFillAt(c, 1.25)).toBeCloseTo(0.25);
		expect(charFillAt(c, 3)).toBe(1);
	});
});

// quick-261130-sungend — SUNG-END ESTIMATION (display layer). The gate from the board todo.

describe('sung-end estimation (quick-261130-sungend)', () => {
	it('syllable weight: CJK grapheme = 1, Latin word = vowel groups, punctuation = 0', () => {
		expect(syllableWeight('我愛你')).toBe(3);
		expect(syllableWeight('I love you')).toBe(3);
		expect(syllableWeight('愛してる')).toBe(4);
		expect(syllableWeight('사랑해')).toBe(3);
		expect(syllableWeight('我愛你，')).toBe(3);
		expect(syllableWeight('baby 我愛你')).toBe(5);
		expect(syllableWeight('啊')).toBe(1);
		expect(syllableWeight('')).toBe(0);
	});

	it('gate 1: a long-gap short line compresses to the estimated end (worked example 我愛你)', () => {
		const end = sungDisplayEnd('我愛你', 10, 22, SUNG_RATE_FALLBACK);
		expect(end).toBeCloseTo(10 + 3 * 0.36 * 1.25 + 0.72, 6); // ≈ 12.07, was 22 (4s/char crawl)
		const spans = displayCharSpansFor({ text: '我愛你', time: 10 }, 22, SUNG_RATE_FALLBACK);
		expect(spans[spans.length - 1].end).toBeCloseTo(end, 6);
		expect(spans[0].start).toBe(10);
	});

	it('gate 2: a normal-density line keeps display end === lineEnd (byte-for-byte untouched)', () => {
		expect(sungDisplayEnd('一二三四五六七八', 0, 3, SUNG_RATE_FALLBACK)).toBe(3);
		const text = '一二三四五六七八九十一二三四五六七八九十'; // 20 chars, T≈9.72, D=12 < 1.3T
		expect(sungDisplayEnd(text, 0, 12, SUNG_RATE_FALLBACK)).toBe(12);
		expect(displayCharSpansFor({ text, time: 0 }, 12, SUNG_RATE_FALLBACK)).toEqual(charSpansFor({ text, time: 0 }, 12));
	});

	it('single held char gets the sustain floor (啊, 8s → 2.5s — the stated trade-off)', () => {
		expect(sungDisplayEnd('啊', 0, 8, SUNG_RATE_FALLBACK)).toBeCloseTo(2.5, 6);
	});

	it('gate 3: display end never exceeds lineEnd, never before start + one minimum char per unit', () => {
		for (const [text, s, e, r] of [
			['我愛你', 5, 100, 0.01],
			['我', 0, 1000, 0.0001],
			['a b c d e f', 1, 1.2, 5],
			['長長長長長長長長長長', 0, 0.05, 0.36],
			['x', 3, 3, 0.36]
		] as const) {
			const d = sungDisplayEnd(text, s, e, r);
			expect(d).toBeLessThanOrEqual(e);
			if (e > s) expect(d).toBeGreaterThanOrEqual(Math.min(e, s + MIN_CHAR_SEC));
		}
	});

	it('gate 4: adaptive rate — a slow song (median 0.6) compresses less than a fast one (0.25)', () => {
		const mk = (r: number) => Array.from({ length: 7 }, (_, i) => ({ text: '一二三四五', start: i * 10, end: i * 10 + 5 * r }));
		expect(songSyllableRate(mk(0.6))).toBeCloseTo(0.6, 6);
		expect(songSyllableRate(mk(0.25))).toBeCloseTo(0.25, 6);
		const slow = sungDisplayEnd('我愛你', 0, 20, 0.6);
		const fast = sungDisplayEnd('我愛你', 0, 20, 0.25);
		expect(slow).toBeGreaterThan(fast);
		expect(slow).toBeLessThan(20);
	});

	it('rate: median over the [0.15, 0.80] band only; fallback 0.36 when nothing qualifies', () => {
		expect(songSyllableRate([])).toBe(SUNG_RATE_FALLBACK);
		expect(songSyllableRate([{ text: '我愛你', start: 0, end: 12 }])).toBe(SUNG_RATE_FALLBACK); // 4s/syl — a gap, not a rate
		expect(
			songSyllableRate([
				{ text: '一二', start: 0, end: 0.6 }, // 0.3
				{ text: '一二', start: 0, end: 1.0 }, // 0.5
				{ text: '一二', start: 0, end: 20 } // 10 — excluded
			])
		).toBeCloseTo(0.4, 6);
	});

	it('guardrail: explicit hand-set char stamps are NEVER compressed', () => {
		const line = {
			text: '我愛你',
			time: 10,
			chars: [
				{ text: '我', start: 10, end: 13 },
				{ text: '愛', start: 13, end: 17 },
				{ text: '你', start: 17 }
			]
		};
		expect(displayCharSpansFor(line, 22, SUNG_RATE_FALLBACK)).toEqual(charSpansFor(line, 22));
		expect(displayCharSpansFor(line, 22, SUNG_RATE_FALLBACK)[2].end).toBe(22);
	});

	it('guardrail: an explicit line end is human timing too — untouched', () => {
		expect(displayCharSpansFor({ text: '我愛你', time: 10, end: 22 }, 22, SUNG_RATE_FALLBACK)).toEqual(allocateChars('我愛你', 10, 22));
	});

	it('gate 6: after the display end every char is fully lit (--p = 1) for the rest of the window', () => {
		const spans = displayCharSpansFor({ text: '我愛你', time: 10 }, 22, SUNG_RATE_FALLBACK);
		for (const t of [12.2, 15, 21.99]) expect(spans.map((c) => charFillAt(c, t))).toEqual([1, 1, 1]);
		// still a sweep: starts at 0, progresses left → right
		expect(spans.map((c) => charFillAt(c, 10))).toEqual([0, 0, 0]);
		const mid = spans.map((c) => charFillAt(c, 11));
		expect(mid[0]).toBe(1);
		expect(mid[2]).toBe(0);
	});

	it('deterministic: same inputs → same display end', () => {
		expect(sungDisplayEnd('I love you', 3, 15, 0.31)).toBe(sungDisplayEnd('I love you', 3, 15, 0.31));
	});
});
