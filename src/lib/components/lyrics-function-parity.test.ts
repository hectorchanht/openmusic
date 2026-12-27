import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// quick-261130-lytbar — FUNCTION-PARITY GATE (Hector 2026-11-23, GOLD ALL DAWN:
// "改 UI 唔准掉功能 — must not throw away functions because we change ui").
// The lsheet move (quick-261120-lsheet) twice dropped a lyrics control silently:
// the skip whitelist (restored quick-261121-trfix) and the lyrics-tab TOOLBAR
// Show/Hide (restored here). This file makes the next drop a red test instead of
// a Hector screenshot. Source technique (no jsdom in this project), same as
// lyrics-settings-sheet.test.ts.
//
// Rule 1: every lyrics field in the settings store has a control. The sheet is
//   the lyrics home; a field that lives elsewhere must be listed in OTHER_HOMES
//   with the file that hosts it, and that file must really reference it.
//   Adding a new `lyrics*` field without a control = FAIL.
// Rule 2: every function of the pre-sheet Fix-lyrics picker (TrackMenu, still
//   live) exists in the sheet too.
// Rule 3: the toolbar toggle really gates the toolbar, and never the way back in.
const read = (p: string) => readFileSync(p, 'utf-8');
const store = read('src/lib/stores/settings.svelte.ts');
const sheet = read('src/lib/components/LyricsSettingsSheet.svelte');
const pane = read('src/lib/components/NpLyrics.svelte');
const np = read('src/lib/components/NowPlaying.svelte');
const menu = read('src/lib/components/TrackMenu.svelte');
const offsetStore = read('src/lib/stores/lyric-offset.svelte.ts');

// Lyrics fields hosted outside the sheet ON PURPOSE (each with its home). Empty since
// quick-261201-pou batch 1: lyrics text size and the Nowbar lyric line moved INTO the sheet.
const OTHER_HOMES: Record<string, string> = {};
// Lyrics fields with NO control ON PURPOSE: the store keeps them (persisted, harmless) but no
// surface honours them, so a control would be a silent no-op. Each names the proof.
const RETIRED: Record<string, { file: string; proof: string }> = {
	// quick-261123-lyricspin (Hector): the active line is pinned at the middle, always.
	lyricsAnchor: { file: 'src/lib/components/NpLyrics.svelte', proof: 'const anchorPct = 50;' }
};
// How a field is written from the sheet when not by direct `settings.X` assignment.
const SHEET_VIA: Record<string, string> = {
	lyricsToolbar: 'setLyricSyncOpen(!lyricSyncOpen())'
};

const lyricsFields = [...store.matchAll(/^\t(\w*[lL]yrics\w*|translateMode) = \$state/gm)].map((m) => m[1]);

describe('lyrics function parity — every store field has a control (quick-261130-lytbar)', () => {
	it('finds the lyrics fields (guards the extractor itself)', () => {
		for (const f of ['lyricsLang', 'lyricsSkip', 'translateMode', 'lyricsHideParenLines', 'lyricsHideParenTranslation', 'lyricsDedupeIdentical', 'lyricsFurigana', 'lyricsToolbar']) {
			expect(lyricsFields).toContain(f);
		}
	});

	it.each(lyricsFields)('%s has a live control', (f) => {
		if (RETIRED[f]) {
			// still dead? If the pane honours the field again, it needs a control again.
			expect(read(RETIRED[f].file)).toContain(RETIRED[f].proof);
			return;
		}
		if (OTHER_HOMES[f]) {
			expect(read(OTHER_HOMES[f])).toContain(`settings.${f}`);
			return;
		}
		const via = SHEET_VIA[f];
		if (via) expect(sheet).toContain(via);
		else expect(sheet).toMatch(new RegExp(`settings\\.${f}\\s*=`));
	});
});

describe('lyrics function parity — the old Fix-lyrics picker vs the sheet', () => {
	// [what the TrackMenu picker has, what the sheet must have]
	const PAIRS: [string, string, string][] = [
		['upstream candidates', 'collectLyricCandidates', 'collectLyricCandidates'],
		['pick a candidate', 'pickLyrics(c.lrc)', 'pickCandidate(c.lrc)'],
		['community versions', '<CommunityLyricsList', '<CommunityLyricsList'],
		['use automatic', "t('menu.lyricsAuto')", "t('menu.lyricsAuto')"],
		['write your own', "t('menu.writeOwnLyrics')", "t('menu.writeOwnLyrics')"],
		['lyrics toolbar show/hide', '<LyricsTimingToggle', 'setLyricSyncOpen(']
	];
	it.each(PAIRS)('%s', (_name, inMenu, inSheet) => {
		expect(menu).toContain(inMenu);
		expect(sheet).toContain(inSheet);
	});
});

describe('lyrics toolbar toggle — real hide/reveal wiring (quick-261130-lytbar)', () => {
	it('the sheet toggle reads and writes the ONE flag', () => {
		expect(sheet).toContain("label={t('lyricsSettings.toolbar')}");
		expect(sheet).toContain('checked={lyricSyncOpen()}');
		expect(sheet).toContain('onchange={() => setLyricSyncOpen(!lyricSyncOpen())}');
	});

	it('the flag IS the persisted settings field', () => {
		expect(offsetStore).toMatch(/export function lyricSyncOpen\(\): boolean \{\s*return settings\.lyricsToolbar;/);
		expect(offsetStore).toMatch(/settings\.lyricsToolbar = v;\s*settings\.save\(\);/);
	});

	it('the pane renders the toolbar ONLY under the flag, and its ✕ clears the same flag', () => {
		const at = pane.indexOf('{#if lyricSyncOpen()}');
		expect(at).toBeGreaterThan(-1);
		const block = pane.slice(at, pane.indexOf('</div>\n\t{/if}', at));
		expect(block).toContain('<div class="sync btn-group-line">');
		expect(block).toContain('onclick={() => setLyricSyncOpen(false)}');
		// the lyrics list itself sits OUTSIDE the gate — hiding the toolbar never hides lyrics
		expect(block).not.toContain('<div class="lyrics"');
	});

	it('the sheet entry button is never gated by the toolbar flag (point-of-use: the way back in stays)', () => {
		expect(np).toContain('class="lyr-set"');
		expect(np).not.toContain('lyricSyncOpen()');
	});
});
