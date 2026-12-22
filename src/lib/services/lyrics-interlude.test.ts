import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	insertInterlude,
	resizeInterlude,
	deleteInterlude,
	interludesFromEditorLines,
	interludeSegmentsFromSpans,
	activeInterludeAt,
	interludePreviewAt,
	INTERLUDE_PREVIEW_MIN_SEC,
	interludeCountdown,
	serializeEditorLines,
	editorLinesFromLrc,
	type EditorLine
} from './lyrics-editor';
import { parseLRC, lineEndAt, toPortableLrc, blankStampTime } from './lrc';

// quick-261201-lyinterlude — the interlude (blank-time / pure-music) seams, Hector
// 2026-11-23 16:59 / 17:14 / 17:19 CST. Each test fails if its seam breaks:
//   · segment ops (insert / resize / delete) + the monotonic guard
//   · the countdown rule (ceil, zero exactly at the end, ring gone at the end)
//   · save/load round-trip AND portable-LRC export → re-import → same segment
//   · every surface renders the ONE InterludeRing reading the ONE flag (default off)

const L = (start: number, end: number, text: string): EditorLine => ({ start, end, text });
const chained = (): EditorLine[] => [L(10, 14, 'one'), L(14, 18, 'two'), L(18, 22, 'three')];
const DUR = 60;

function monotonic(lines: EditorLine[]) {
	for (let i = 0; i < lines.length; i++) {
		expect(lines[i].end).toBeGreaterThan(lines[i].start);
		if (i) expect(lines[i].start).toBeGreaterThanOrEqual(lines[i - 1].end - 1e-9);
	}
}

describe('segment ops', () => {
	it('insert between two lines creates a real segment and ripples the rest', () => {
		const r = insertInterlude(chained(), [], 1, 5, DUR);
		expect(r.segments).toEqual([{ start: 14, end: 19 }]);
		expect(r.lines.map((l) => [l.start, l.end])).toEqual([[10, 14], [19, 23], [23, 27]]);
		expect(r.lines.every((l) => l.text.trim().length > 0)).toBe(true); // no fake empty line
		monotonic(r.lines);
		// the segment IS the derived gap — one model, editor and playback
		expect(interludesFromEditorLines(r.lines, DUR).find((s) => s.start === 14)).toEqual({ start: 14, end: 19 });
	});

	it('insert before the first line and after the last line', () => {
		const head = insertInterlude(chained(), [], 0, 3, DUR);
		expect(head.lines[0].start).toBe(13);
		const tail = insertInterlude(chained(), [], 3, 4, DUR);
		expect(tail.segments).toEqual([{ start: 22, end: 26 }]);
		expect(tail.lines).toEqual(chained());
	});

	it('resize by ±0.1 rides the following lines; can never go below 0.1s or past the song', () => {
		const ins = insertInterlude(chained(), [], 1, 5, DUR);
		const longer = resizeInterlude(ins.lines, ins.segments, 0, 19.1, DUR);
		expect(longer.segments[0]).toEqual({ start: 14, end: 19.1 });
		expect(longer.lines[1].start).toBe(19.1);
		const crushed = resizeInterlude(ins.lines, ins.segments, 0, 0, DUR);
		expect(crushed.segments[0].end).toBe(14.1); // stops at the guard, no overlap
		monotonic(crushed.lines);
		const huge = resizeInterlude(ins.lines, ins.segments, 0, 999, DUR);
		expect(huge.lines[huge.lines.length - 1].end).toBeLessThanOrEqual(DUR);
		monotonic(huge.lines);
	});

	// quick-261210-iring: found live on the local preview — an insert/resize rippled a TAIL
	// segment (after the last line) to 29–45s on a 40s song. Segments are bounded by the
	// duration exactly like lines: clamp the end, drop one squeezed under 0.1s.
	it('no segment ever rides past the song end (tail segment clamps on insert and resize)', () => {
		const lines = [L(8, 12, 'A'), L(12, 16, 'B'), L(20, 24, 'C')];
		const segs = interludesFromEditorLines(lines, 40); // head 0–8, mid 16–20, tail 24–40
		expect(segs[segs.length - 1]).toEqual({ start: 24, end: 40 });
		const ins = insertInterlude(lines, segs, 1, 5, 40);
		for (const s of ins.segments) expect(s.end).toBeLessThanOrEqual(40);
		monotonic(ins.lines);
		expect(ins.segments[ins.segments.length - 1]).toEqual({ start: ins.lines[2].end, end: 40 });
		const mid = ins.segments.findIndex((s) => s.start === 12);
		const grown = resizeInterlude(ins.lines, ins.segments, mid, ins.segments[mid].end + 0.1, 40);
		for (const s of grown.segments) expect(s.end).toBeLessThanOrEqual(40);
		for (const s of grown.segments) expect(s.end - s.start).toBeGreaterThanOrEqual(0.1 - 1e-9);
	});

	it('delete closes the gap back to the original chain', () => {
		const ins = insertInterlude(chained(), [], 1, 5, DUR);
		const del = deleteInterlude(ins.lines, ins.segments, 0);
		expect(del.segments).toEqual([]);
		expect(del.lines.map((l) => [l.start, l.end])).toEqual(chained().map((l) => [l.start, l.end]));
	});
});

describe('countdown rule (ring number) — ceil(end − now), zero exactly at the end', () => {
	const seg = { start: 14, end: 19 };
	it('mid-segment the number equals the seconds left, rounded up', () => {
		expect(interludeCountdown(seg, 14)).toBe(5);
		expect(interludeCountdown(seg, 16.6)).toBe(3); // 2.4s left → 3
		expect(interludeCountdown(seg, 18.8)).toBe(1); // 0.2s left → 1
		expect(interludeCountdown(seg, 16)).toBe(3); // exactly 3s left → 3, not 4
		expect(interludeCountdown(seg, 19)).toBe(0);
		expect(interludeCountdown(seg, 25)).toBe(0);
	});
	it('activeInterludeAt carries progress + remaining, and is gone at the end (ring exits)', () => {
		const a = activeInterludeAt([seg], 16.5);
		expect(a?.progress).toBeCloseTo(0.5);
		expect(a?.remaining).toBe(3);
		expect(activeInterludeAt([seg], 19)).toBeNull();
		expect(activeInterludeAt([seg], 13.99)).toBeNull();
	});
});

// quick-261222-lyrpreview (Hector 2026-12-22 08:16): the ring previews DURING
// the line before a long blank, so the blank never arrives unannounced.
describe('preview rule — spinner shown while the preceding line still sings', () => {
	// Line sung 10–14 (explicit end), blank 14–22, next line at 22.
	const seg = { start: 14, end: 22 };
	it('previews for the whole preceding line, hands over exactly at the blank start', () => {
		expect(interludePreviewAt([seg], 10, 14)).toEqual(seg); // line just started
		expect(interludePreviewAt([seg], 13.9, 14)).toEqual(seg); // still singing
		expect(interludePreviewAt([seg], 14, 14)).toBeNull(); // blank starts: active ring owns it
		expect(activeInterludeAt([seg], 14)?.progress).toBe(0);
		expect(activeInterludeAt([seg], 22)).toBeNull(); // next line enters: ring gone
	});
	it('legacy window (lineEndAt runs to the next line) previews the inferred blank', () => {
		// No explicit end: sung estimate ends 14, next line 22, windowEnd = 22.
		expect(interludePreviewAt([seg], 12, 22)).toEqual(seg);
	});
	it('a short gap never previews (breath, not a blank)', () => {
		const breath = { start: 14, end: 14 + INTERLUDE_PREVIEW_MIN_SEC - 0.1 };
		expect(interludePreviewAt([breath], 12, 14)).toBeNull();
		const exact = { start: 14, end: 14 + INTERLUDE_PREVIEW_MIN_SEC };
		expect(interludePreviewAt([exact], 12, 14)).toEqual(exact); // threshold inclusive
	});
	it('a blank belonging to a LATER line never previews early', () => {
		// Current line window ends 14; the only blank follows a later line.
		expect(interludePreviewAt([{ start: 30, end: 40 }], 12, 14)).toBeNull();
	});
	it('no active line (head blank / nothing sung yet) previews nothing', () => {
		expect(interludePreviewAt([{ start: 0, end: 10 }], 2, 0)).toBeNull();
		expect(interludePreviewAt([seg], 12, 0)).toBeNull();
	});
	it('tail blank previews during the last line (window runs to the duration)', () => {
		const tail = { start: 50, end: 60 };
		expect(interludePreviewAt([tail], 46, 60)).toEqual(tail);
		expect(interludePreviewAt([tail], 50, 60)).toBeNull();
	});
	it('pane renders the preview in the same slot, ring spins indeterminate, no countdown', () => {
		const pane = readFileSync('src/lib/components/NpLyrics.svelte', 'utf-8');
		expect(pane).toContain('interludePreviewAt(');
		expect(pane).toContain('<div class="interlude-slot"><InterludeRing progress={0} remaining={0} preview /></div>');
		const ring = readFileSync('src/lib/components/InterludeRing.svelte', 'utf-8');
		expect(ring).toContain('value={preview ? undefined : progress}');
		expect(ring).toContain('settings.lyricsInterludeCountdown && !preview');
	});
});

describe('persistence + LRC export / re-import', () => {
	const ins = insertInterlude(chained(), [], 1, 5, DUR);

	it('saved form round-trips the segment (save → reopen in the editor)', () => {
		const saved = serializeEditorLines(ins.lines);
		const back = editorLinesFromLrc(saved, DUR);
		expect(interludesFromEditorLines(back, DUR)).toEqual(interludesFromEditorLines(ins.lines, DUR));
	});

	it('playback sees the same segment from the saved form (NpLyrics derivation)', () => {
		const lines = parseLRC(serializeEditorLines(ins.lines));
		const segs = interludeSegmentsFromSpans(lines.map((l, i) => ({ start: l.time, end: lineEndAt(lines, i, DUR) })), DUR);
		expect(segs).toContainEqual({ start: 14, end: 19 });
	});

	it('export: no double-tag rows; a blank timed row marks the interlude; chained ends emit nothing', () => {
		const out = toPortableLrc(serializeEditorLines(ins.lines));
		const rows = out.split('\n');
		expect(rows.some((r) => /^\[[^\]]+\]\[/.test(r))).toBe(false); // other players would repeat the line
		expect(rows).toEqual(['[00:10.00]one', '[00:14.00]', '[00:19.00]two', '[00:23.00]three', '[00:27.00]']);
	});

	it('re-import of the exported LRC recognises the blank row as the same interlude segment', () => {
		const portable = toPortableLrc(serializeEditorLines(ins.lines));
		const viaEditor = editorLinesFromLrc(portable, DUR);
		expect(viaEditor.map((l) => [l.start, l.end, l.text])).toEqual(ins.lines.map((l) => [l.start, l.end, l.text]));
		expect(interludesFromEditorLines(viaEditor, DUR)).toEqual(interludesFromEditorLines(ins.lines, DUR));
		const viaParse = parseLRC(portable);
		expect(viaParse.map((l) => l.text)).toEqual(['one', 'two', 'three']); // blank never becomes a lyric line
		expect(viaParse[0].end).toBe(14);
	});

	it('plain LRC (no double tags) passes through the export byte-identical', () => {
		const plain = '[ti:x]\n[00:01.00]a\n[00:02.50]b\n';
		expect(toPortableLrc(plain)).toBe(plain);
	});

	it('an explicit [start][end] still wins over a later blank row', () => {
		const l = parseLRC('[00:01.00][00:02.00]a\n[00:03.00]\n[00:05.00]b');
		expect(l[0].end).toBe(2);
		expect(blankStampTime('[00:03.00]')).toBe(3);
		expect(blankStampTime('[00:03.00]x')).toBeNull();
	});
});

describe('one ring, one flag — every interlude surface (source pins, no jsdom)', () => {
	const read = (p: string) => readFileSync(p, 'utf-8');
	const ring = read('src/lib/components/InterludeRing.svelte');
	const pane = read('src/lib/components/NpLyrics.svelte');
	const editor = read('src/lib/components/LyricsEditor.svelte');
	const game = read('src/lib/components/NpGame.svelte');
	const sheet = read('src/lib/components/LyricsSettingsSheet.svelte');
	const defaults = read('src/lib/config/defaults.ts');

	it('InterludeRing IS the DownloadRing, fed segment progress; the number only behind the flag', () => {
		// quick-261222-lyrpreview: preview feeds undefined (indeterminate spin);
		// the active ring still feeds the segment progress, unchanged.
		expect(ring).toContain('<DownloadRing value={preview ? undefined : progress}>');
		expect(ring).toContain('settings.lyricsInterludeCountdown');
		expect(ring).toMatch(/\{#if showCount\}<span class="count"[^>]*>\{remaining\}<\/span>\{\/if\}/);
		expect(ring).not.toMatch(/t\('/); // no text label, ever
	});

	it('default is ring only; the sheet has the toggle', () => {
		expect(defaults).toContain('lyricsInterludeCountdown: false');
		expect(sheet).toContain("label={t('lyricsSettings.interludeCountdown')}");
		expect(sheet).toMatch(/settings\.lyricsInterludeCountdown = !settings\.lyricsInterludeCountdown/);
	});

	it('NpLyrics, the editor preview and the SongBeat strip all render InterludeRing from activeInterludeAt', () => {
		for (const src of [pane, editor, game]) {
			expect(src).toContain("import InterludeRing from '$lib/components/InterludeRing.svelte'");
			expect(src).toMatch(/<InterludeRing progress=\{\w+\.progress\} remaining=\{\w+\.remaining\} \/>/);
			// The game strip reads it through songbeat stripStateAt (quick-261210-sbtime).
			expect(src).toMatch(src === game ? /stripStateAt\(/ : /activeInterludeAt/);
		}
		expect(read('src/lib/services/songbeat.ts')).toContain('activeInterludeAt(segments, clock)');
	});

	it('the editor row keeps the static spinner as the inserted-segment placeholder (no text row)', () => {
		expect(editor).toContain('data-interlude');
		expect(editor).toContain('<LoaderCircle size={14} class="spin" />');
	});

	it('lyrics leave the app only in portable form (file-tag seam + its no-thrash comparison)', () => {
		expect(read('src/lib/services/audio-tags.ts')).toContain("file.setProperty('LYRICS', toPortableLrc(fields.lyrics))");
		expect(read('src/lib/services/retag.ts')).toContain('current.lyrics !== toPortableLrc(entry.lyrics)');
	});
});
