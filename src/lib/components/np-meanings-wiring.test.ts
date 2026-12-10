import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// GENIUS-MEANINGS wiring (openmusic-genius-annotations). No jsdom here (single node project), so
// like np-lyrics-overlap.test.ts this pins the REAL markup of NowPlaying.svelte / NpMeanings.svelte.
// FAILS if: the Meanings toggle disappears from any lyrics header (phone, mid, wide); the toggle
// stops opening the sheet to `full` on a phone (the cover pins to the top so meanings get the room);
// the pane stops swapping in place of NpLyrics; the loading state stops being a SKELETON (Hector's
// rule — never a spinner for a lyrics-sized area); or the Genius attribution / link-back /
// deep-link fallback drops out (Genius terms).
const np = readFileSync('src/lib/components/NowPlaying.svelte', 'utf-8');
const mn = readFileSync('src/lib/components/NpMeanings.svelte', 'utf-8');

describe('GENIUS-MEANINGS: NowPlaying wiring', () => {
	it('every lyrics header carries the Meanings toggle', () => {
		expect(np.match(/onclick=\{toggleMeanings\}/g)?.length).toBe(3);
	});
	it('the toggle opens the phone sheet to full and selects lyrics', () => {
		const fn = np.slice(np.indexOf('function toggleMeanings'), np.indexOf('function toggleMeanings') + 300);
		expect(fn).toContain("sheetState = 'full'");
		expect(fn).toContain("sheetDragY = offsetFor('full')");
		expect(fn).toContain("tab = 'lyrics'");
	});
	it('the lyrics pane swaps NpMeanings in place of NpLyrics', () => {
		expect(np).toMatch(/\{#if meanings\}<NpMeanings \/>\{:else\}<NpLyrics \{sheetState\} \/>\{\/if\}/);
	});
});

describe('GENIUS-MEANINGS: NpMeanings pane', () => {
	it('loads with a line skeleton, not a spinner', () => {
		expect(mn).toMatch(/<LoadingState label=\{t\('meanings\.loading'\)\} lines=\{\d+\} \/>/);
	});
	it('credits Genius and links back to the song whenever annotations show', () => {
		expect(mn).toContain("t('meanings.poweredBy')");
		expect(mn).toContain('href={result.song.url}');
	});
	it('every non-ok state offers the always-safe deep link', () => {
		expect(mn).toContain('href={deepLink}');
		expect(mn).toContain('geniusSearchUrl');
	});
	it('renders OpenMusic lyrics, never fetches lyrics from Genius', () => {
		expect(mn).toContain('readLyrics(track)');
		expect(mn).not.toMatch(/genius\.com\/[^'"]*lyrics/);
	});
});
