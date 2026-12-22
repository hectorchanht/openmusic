// quick-261222-deepguide — the home "explore the deep features" guide
// (Hector 2026-12-22, Dawn Design v1.8 入門容易，精通艱難）.
//
// Newcomers land on search-and-play in the first minute; the deep systems
// (lyrics, translation, playlists, sync) sit one layer down and were only
// discoverable by wandering. This guide is the one lightweight, dismissible
// pointer at those EXISTING entrances — it adds no feature and blocks
// nothing: search stays first, the guide sits under it, and one tap on ✕
// hides it for good (localStorage, this device).
//
// Pure module: the storage key, the dismissed test and the destination
// table live here so they are unit-testable without a DOM; the component
// (DeepGuide.svelte) only renders and navigates.

/** localStorage flag: '1' once the user dismisses the guide. */
export const DEEP_GUIDE_DISMISSED_KEY = 'openmusic:deep-guide-dismissed:v1';

/** True only for the exact stored dismissal — anything else shows the guide. */
export function deepGuideDismissed(stored: string | null | undefined): boolean {
	return stored === '1';
}

/**
 * The deep entrances, in display order. `href` is the existing route each
 * chip opens in one tap; lyrics has no route of its own (it is the
 * NowPlaying tab of the current song), so its href is null and the
 * component opens the player sheet instead — or search, when nothing is
 * playing yet, which is the honest first step to a lyric.
 */
export const DEEP_GUIDE_DESTINATIONS = [
	{ id: 'lyrics', href: null },
	{ id: 'translation', href: '/settings/translation' },
	{ id: 'playlists', href: '/library?tab=playlists' },
	{ id: 'sync', href: '/settings/account' }
] as const;

export type DeepGuideDestinationId = (typeof DEEP_GUIDE_DESTINATIONS)[number]['id'];
