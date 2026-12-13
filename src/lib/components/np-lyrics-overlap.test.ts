import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// NP-LYRICS-OVERLAP — screenshot-QA history row `openmusic-nowplaying-lyrics-overlap-2026-11-23`
// (Hector's Now Playing shot: two grey bars over the lyric lines, the credits row cut in half).
// That report was closed as a transient (translation skeleton + sheet handle at 0:05) with no
// gate; this is the gate (board todo sqa-history-gate-backfill-2026-12-10), class
// overlap/bounding-box: at 360×740 and 1280×900 the lyrics never share a rect with the cover or
// the transport row, and the grey bars (sheet handle, translation skeleton) never paint over a
// lyric line.
//
// No jsdom here (single node project), so like transport-geometry.test.ts this pins the REAL
// markup + <style> of NowPlaying.svelte / NpLyrics.svelte and the layout facts that make an
// overlap impossible:
//   - `.np` is a flex column: cover -> transport -> sheet stack in DOM order, never on top;
//   - the sheet and its panels stay in flow (the `position:absolute` sheet of before f251ed0 is
//     exactly what let the sheet slide over the transport row) and scroll inside their own box;
//   - the handle renders once, in the grip, above every panel — never inside the lyric flow;
//   - the translation skeleton is a block in the line's own slot, only while that line is pending
//     (XOR with its text), in normal flow — it stacks under the line, it cannot cover it;
//   - the cover's width fits the 360px and 1280px views inside `.np`'s side padding.
// Fails if any of those facts changes. The rendered half (any served page) is the fleet design
// lint T11 overlap rule (agent-board tools/design-lint/ui.js).
const np = readFileSync('src/lib/components/NowPlaying.svelte', 'utf-8');
const lyr = readFileSync('src/lib/components/NpLyrics.svelte', 'utf-8');

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
const styleOf = (src: string) => stripComments(src.slice(src.indexOf('<style')));
const markupOf = (src: string) => stripComments(src.slice(0, src.indexOf('<style')));

/** Every declaration block for an exact selector (top level or inside @media). */
function rules(src: string, selector: string): string[] {
	const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`(?:^|[}\\n,])\\s*${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'g');
	const out: string[] = [];
	for (const m of styleOf(src).matchAll(re)) out.push(m[1]);
	return out;
}
const decl = (block: string, prop: string) => block.match(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`))?.[1].trim();
const OUT_OF_FLOW = /(?:^|;|\s)position\s*:\s*(absolute|fixed)/;
const NEG_MARGIN = /(?:^|;|\s)margin(?:-top|-bottom|-block(?:-start|-end)?)?\s*:[^;]*-\d/;

const VIEWS = [
	{ name: '360×740', w: 360, h: 740 },
	{ name: '1280×900', w: 1280, h: 900 },
];

describe('NP-LYRICS-OVERLAP — lyrics never share a rect with cover/transport; grey bars never cover a lyric line', () => {
	it('.np is a flex column, so cover -> transport -> sheet stack in DOM order', () => {
		const b = rules(np, '.np');
		expect(b.length, '.np rule').toBeGreaterThan(0);
		expect(decl(b[0], 'display')).toBe('flex');
		expect(decl(b[0], 'flex-direction')).toBe('column');
		const m = markupOf(np);
		const cover = m.indexOf('class="cover"'), transport = m.indexOf('<div class="transport"'), sheet = m.indexOf('class="sheet"');
		expect(cover, 'cover present').toBeGreaterThanOrEqual(0);
		expect(transport, 'transport after cover').toBeGreaterThan(cover);
		expect(sheet, 'sheet after transport').toBeGreaterThan(transport);
	});

	it('the sheet and its panels stay in flow (no absolute/fixed, no negative pull-up) and scroll inside their own box', () => {
		for (const sel of ['.sheet', '.sheet.half', '.sheet.full', '.panel', '.sheet.half .panel']) {
			const bs = rules(np, sel);
			expect(bs.length, `rule ${sel}`).toBeGreaterThan(0);
			for (const b of bs) {
				expect(b, `${sel} must stay in flow`).not.toMatch(OUT_OF_FLOW);
				expect(b, `${sel} must not pull itself up over the transport row`).not.toMatch(NEG_MARGIN);
			}
		}
		const panel = rules(np, '.panel')[0];
		expect(decl(panel, 'overflow-y')).toBe('auto');
		expect(rules(np, '.sheet.half .panel').some((b) => decl(b, 'min-height') === '0')).toBe(true);
	});

	it('the lyrics pane renders only inside a sheet panel', () => {
		const m = markupOf(np);
		const sheet = m.indexOf('class="sheet"');
		const uses = [...m.matchAll(/\{@render lyricsPane\(\)\}/g)].map((x) => x.index!);
		expect(uses.length, 'lyricsPane rendered').toBeGreaterThan(0);
		for (const i of uses) {
			expect(i, 'lyricsPane after the sheet opens').toBeGreaterThan(sheet);
			const before = m.slice(0, i);
			expect(before.lastIndexOf('class="panel"'), 'lyricsPane sits in a .panel').toBeGreaterThan(sheet);
		}
	});

	it('the sheet handle renders once, in the grip, above every panel — never in the lyric flow', () => {
		const m = markupOf(np);
		const handles = [...m.matchAll(/class="handle"/g)].map((x) => x.index!);
		expect(handles.length, 'exactly one handle').toBe(1);
		const grip = m.lastIndexOf('class="grip"', handles[0]);
		expect(grip, 'handle inside .grip').toBeGreaterThan(m.indexOf('class="sheet"'));
		expect(handles[0], 'handle before the first panel').toBeLessThan(m.indexOf('class="panel"'));
		expect(markupOf(lyr), 'NpLyrics renders no handle of its own').not.toMatch(/class="handle"/);
		for (const b of rules(np, '.handle')) expect(b).not.toMatch(OUT_OF_FLOW);
	});

	it('the translation skeleton is a block in the line’s own slot, only while pending, in normal flow', () => {
		const m = markupOf(lyr);
		const sk = [...m.matchAll(/class="sk tr-skbar"/g)].map((x) => x.index!);
		expect(sk.length, 'one translation skeleton site').toBe(1);
		const branch = m.slice(0, sk[0]);
		const lastIf = branch.lastIndexOf('{#if trPending[i]}');
		expect(lastIf, 'skeleton lives in the {#if trPending[i]} branch').toBeGreaterThan(-1);
		expect(branch.slice(lastIf), 'no other branch opens between the pending test and the skeleton').not.toMatch(/\{:else|\{\/if/);
		const bar = rules(lyr, '.lyrics .tr-skbar');
		expect(bar.length, '.lyrics .tr-skbar rule').toBe(1);
		expect(decl(bar[0], 'display')).toBe('block');
		expect(bar[0]).not.toMatch(OUT_OF_FLOW);
		expect(bar[0]).not.toMatch(NEG_MARGIN);
		for (const sel of ['.lyrics', '.lyrics p']) for (const b of rules(lyr, sel)) {
			expect(b, `${sel} in flow`).not.toMatch(OUT_OF_FLOW);
			expect(b, `${sel} no negative margin`).not.toMatch(NEG_MARGIN);
		}
		const sync = rules(lyr, '.sync');
		expect(sync.length, '.sync rule').toBe(1);
		expect(decl(sync[0], 'position'), 'the sync bar is sticky (in flow), never absolute over lines').toBe('sticky');
	});

	for (const v of VIEWS) {
		it(`at ${v.name} the cover fits inside .np's padding (no sideways spill onto neighbours)`, () => {
			const cover = rules(np, '.cover')[0];
			const w = decl(cover, 'width')!;
			const mm = w.match(/^min\(\s*(\d+(?:\.\d+)?)vw\s*,\s*(\d+(?:\.\d+)?)px\s*\)$/);
			expect(mm, `.cover width is min(Nvw, Mpx): ${w}`).not.toBeNull();
			const coverW = Math.min((Number(mm![1]) / 100) * v.w, Number(mm![2]));
			const pad = decl(rules(np, '.np')[0], 'padding')!.match(/^0\s+(\d+)px/);
			expect(pad, '.np side padding').not.toBeNull();
			const inner = v.w - 2 * Number(pad![1]);
			expect(coverW, `cover ${coverW}px fits ${inner}px`).toBeLessThanOrEqual(inner);
			expect(decl(cover, 'aspect-ratio')?.replace(/\s/g, '')).toBe('1/1');
			expect(coverW, `cover leaves room for transport + sheet in ${v.h}px`).toBeLessThan(v.h / 2);
		});
	}
});

describe('re-centre after layout changes (quick-261213-recenter)', () => {
	it('anchor reads every height-affecting translation setting', () => {
		for (const dep of [
			'settings.lyricsLang',
			'settings.translateMode',
			'settings.lyricsHideParenLines',
			'settings.lyricsHideParenTranslation',
			'settings.lyricsFurigana',
			'translated.length'
		]) {
			expect(lyr).toContain(`void ${dep};`);
		}
	});
	it('a ResizeObserver re-anchors on lyrics/panel height change (the class, not toggles)', () => {
		expect(lyr).toContain('new ResizeObserver');
		expect(lyr).toContain('ro.observe(root)');
		expect(lyr).toContain("root.closest('.panel')");
		expect(lyr).toContain('document.fonts.ready');
	});
});

describe('lyrics offset title toggle + one-click reset (quick-261213-offsettitle)', () => {
	it('lyrics tab carries its own always-visible timing title toggle', () => {
		expect(lyr).toContain('class="sync-title"');
		expect(lyr).toContain('onclick={toggleLyricSyncOpen}');
		expect(lyr).toContain('aria-expanded={lyricSyncOpen()}');
	});
	it('sync row has an explicit reset button, not only the readout tap', () => {
		expect(lyr).toContain('class="reset" onclick={resetOffset}');
		expect(lyr).toContain("t('lyrics.offsetResetButton')");
	});
});
