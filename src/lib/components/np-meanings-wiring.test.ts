import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// GENIUS-MEANINGS wiring (openmusic-genius-annotations). No jsdom here (single node project), so
// like np-lyrics-overlap.test.ts this pins the REAL markup of NowPlaying.svelte / NpMeanings.svelte.
// FAILS if: the Genius TAB disappears from any header (phone, mid, wide) or regresses to a
// toggle inside the lyrics header (Hector 2026-12-13: "kinda confusing as toggle"); selecting
// it stops opening the sheet to `full` on a phone; the loading state stops being a SKELETON (Hector's
// rule — never a spinner for a lyrics-sized area); or the Genius attribution / link-back /
// deep-link fallback drops out (Genius terms).
const np = readFileSync('src/lib/components/NowPlaying.svelte', 'utf-8');
const mn = readFileSync('src/lib/components/NpMeanings.svelte', 'utf-8');

describe('GENIUS-MEANINGS: NowPlaying wiring', () => {
	it('Genius is a real tab in every header (phone tablist, mid, wide), never a toggle', () => {
		expect(np.match(/data-tab="genius"/g)?.length).toBe(3);
		expect(np).toContain('id="np-tab-genius"');
		expect(np).toContain("aria-selected={tab === 'genius'}");
		expect(np).not.toContain('toggleMeanings');
		// The arrow keys follow the order of the tabs in the markup (arrowKeys).
		expect([...np.matchAll(/id="np-tab-(\w+)"/g)].map((m) => m[1])).toEqual(['queue', 'lyrics', 'genius', 'game', 'comments', 'related', 'about']);
	});
	it('selecting Genius opens the phone sheet to full (reading room)', () => {
		const fn = np.slice(np.indexOf('function selectTab'), np.indexOf('function selectTab') + 700);
		expect(fn).toContain("next === 'genius'");
		expect(fn).toContain("sheetState = 'full'");
	});
	it('the genius pane renders NpMeanings in all three layouts', () => {
		expect(np).toContain('{#snippet geniusPane()}');
		expect(np.match(/@render geniusPane\(\)/g)?.length).toBe(3);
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
