// quick-261006-44u — "open NowPlaying at tab X" request signal.
//
// The track menu's View-comments / View-related actions need to flip NowPlaying to a
// tab from OUTSIDE the component (the menu closes first, then the sheet flips).
// `tab` is local $state in NowPlaying.svelte, so this is a reactive request counter
// the component watches in a $effect — the same shape as lyricSyncRequest() in
// lyric-offset.svelte.ts: the effect depends on the counter alone, never on the tab.
//
// A LEAF store (no imports): the caller passes everything, so it stays node-testable
// and cannot form an import cycle.

// quick-261207-sblink: 'game' — the `?game=songbeat` deep link opens Now Playing on Song Beat.
// quick-261222-deepguide: 'lyrics' — Home's deep-features guide opens Now Playing
// straight on the lyrics tab (the pending seam covers a not-yet-mounted sheet).
export type NpTabTarget = 'comments' | 'related' | 'game' | 'lyrics';

// `pending`: a request NowPlaying has not consumed yet. The menu shortcuts fire while the sheet is
// open (the effect consumes them at once), but the deep link fires BEFORE NowPlaying mounts — and a
// fresh mount seeds its seen-counter from the current value, so a bare counter bump would be lost.
// NowPlaying takes a pending request as its initial tab instead (takePendingNpTab).
const _req = $state({ tab: null as NpTabTarget | null, n: 0, pending: false });

/** Bumped on every request. CALL inside a $effect to react to "show me the tab". */
export function npTabRequest(): number {
	return _req.n;
}

/** Which tab the latest request targets. Read inside the request effect (untracked). */
export function npTabTarget(): NpTabTarget | null {
	return _req.tab;
}

/** Ask NowPlaying to switch to `tab` (selectTab also opens the sheet when closed). */
export function requestNpTab(tab: NpTabTarget): void {
	_req.tab = tab;
	_req.pending = true;
	_req.n++;
}

/** Consume the unconsumed request, if any: its target once, then null until the next request. */
export function takePendingNpTab(): NpTabTarget | null {
	if (!_req.pending) return null;
	_req.pending = false;
	return _req.tab;
}
