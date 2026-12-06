// openmusic-pilot-fixes-2026-11-30 #5 — the mini-player's "Open now playing" tap right after a song
// starts. While the first track is still resolving (no player.current yet, only a pendingTrack
// stub) the button used to be `disabled`, so the tap was dropped silently and only a second tap,
// after the resolve, opened the player. Now the tap is KEPT: 'defer' means "open as soon as the
// track is current" (and forget it if the resolve fails).

export type OpenIntent = 'open' | 'defer' | 'none';

export function openIntent(hasCurrent: boolean, hasPending: boolean): OpenIntent {
	if (hasCurrent) return 'open';
	return hasPending ? 'defer' : 'none';
}

/** What a held deferred open does when the player state changes. */
export function settleDeferredOpen(hasCurrent: boolean, hasPending: boolean): 'open' | 'drop' | 'wait' {
	if (hasCurrent) return 'open';
	return hasPending ? 'wait' : 'drop';
}
