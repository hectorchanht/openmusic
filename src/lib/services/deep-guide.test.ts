import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	DEEP_GUIDE_DESTINATIONS,
	DEEP_GUIDE_DISMISSED_KEY,
	deepGuideDismissed
} from './deep-guide';

// quick-261222-deepguide — Home's deep-features guide （入門容易，精通艱難）:
// signposts the EXISTING deep entrances, dismisses into localStorage, and
// never blocks the search-and-play first minute.

describe('deep guide destinations', () => {
	it('points at lyrics / translation / playlists / sync, existing entrances only', () => {
		expect(DEEP_GUIDE_DESTINATIONS.map((d) => d.id)).toEqual([
			'lyrics',
			'translation',
			'playlists',
			'sync'
		]);
		const href = Object.fromEntries(DEEP_GUIDE_DESTINATIONS.map((d) => [d.id, d.href]));
		expect(href.translation).toBe('/settings/translation');
		expect(href.playlists).toBe('/library?tab=playlists');
		expect(href.sync).toBe('/settings/account');
		// Lyrics is the NowPlaying tab of the current song, not a route.
		expect(href.lyrics).toBeNull();
	});

	it('dismissal is the exact stored flag; anything else shows the guide', () => {
		expect(deepGuideDismissed('1')).toBe(true);
		expect(deepGuideDismissed(null)).toBe(false);
		expect(deepGuideDismissed(undefined)).toBe(false);
		expect(deepGuideDismissed('')).toBe(false);
		expect(deepGuideDismissed('0')).toBe(false);
		expect(DEEP_GUIDE_DISMISSED_KEY).toContain('deep-guide-dismissed');
	});
});

describe('deep guide wiring (source pins, no jsdom)', () => {
	const comp = readFileSync('src/lib/components/DeepGuide.svelte', 'utf-8');
	const home = readFileSync('src/routes/(app)/+page.svelte', 'utf-8');

	it('dismiss writes localStorage; chips navigate without dismissing', () => {
		expect(comp).toContain('localStorage.setItem(DEEP_GUIDE_DISMISSED_KEY');
		expect(comp).toContain('localStorage.getItem(DEEP_GUIDE_DISMISSED_KEY)');
		expect(comp).toContain('onclick={dismiss}');
		// The chip handler never calls dismiss — exploring one entrance keeps
		// the others signposted.
		const open = comp.match(/function open\([\s\S]*?\n\t\}/);
		expect(open).not.toBeNull();
		expect(open![0]).not.toContain('dismiss');
	});

	it('lyrics chip opens the NowPlaying lyrics tab; no song falls back to search', () => {
		expect(comp).toContain("requestNpTab('lyrics')");
		expect(comp).toContain('player.expand()');
		expect(comp).toContain("goto('/search')");
		// The tab target exists in the store union NowPlaying consumes.
		const store = readFileSync('src/lib/stores/np-tab.svelte.ts', 'utf-8');
		expect(store).toContain("'lyrics'");
	});

	it('home renders it UNDER the search pill, never over the main path', () => {
		const pill = home.indexOf('class="searchpill"');
		const guide = home.indexOf('<DeepGuide />');
		const picks = home.indexOf("t('home.topPicks')");
		expect(pill).toBeGreaterThan(-1);
		expect(guide).toBeGreaterThan(pill);
		expect(picks).toBeGreaterThan(guide);
	});

	it('no-stretch geometry: equal minmax(0,1fr) chips, ellipsized labels, fixed close box', () => {
		expect(comp).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
		expect(comp).toContain('text-overflow: ellipsis');
		expect(comp).toMatch(/\.dg-close \{[^}]*width: 44px;[^}]*height: 44px;/s);
		expect(comp).toMatch(/\.dg-chip \{[^}]*min-height: 48px;/s);
	});
});
