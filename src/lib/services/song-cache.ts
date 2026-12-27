// quick-261213-songcache (Hector 2026-12-13: "cache per song" / "cache whatever
// possible, like every action in menu"): one bundle per song — Genius meanings,
// comments thread, community lyrics, similar artists, cover — fetched through the
// normal clients so the service worker's runtime SWR cache stores every response.
// After this, every menu action / NP tab for the song reopens instantly and works
// offline. Never-throw, deduped per song identity for the session.
import { loadMeanings } from '$lib/services/genius-client';
import { fetchComments, commentThreadKey } from '$lib/services/comments';
import { fetchCommunityLyrics } from '$lib/services/community-lyrics';
import { getSimilarArtists } from '$lib/services/similar';
import { warmCovers } from '$lib/services/cover-first-paint';
import type { Track } from '$lib/sources/types';

const done = new Set<string>();
const MAX = 500;

export function songCacheKey(t: Track): string {
	return `${(t.artist ?? '').toLowerCase()}|${(t.title ?? '').toLowerCase()}`;
}

export function cacheSongBundle(track: Track | null | undefined): void {
	if (!track?.title) return;
	const key = songCacheKey(track);
	if (done.has(key)) return;
	if (done.size >= MAX) done.clear();
	done.add(key);
	const artist = track.artist ?? '';
	const title = track.title;
	void (async () => {
		try {
			void loadMeanings(artist, title).catch(() => {});
			if (artist) void getSimilarArtists(artist).catch(() => {});
			// no-cache: image warm-up INTO the browser cache
			if (track.cover) void fetch(track.cover).catch(() => {});
			const k = await commentThreadKey(artist, title);
			if (k) {
				void fetchComments(k).catch(() => {});
				void fetchCommunityLyrics(k).catch(() => {});
			}
		} catch {
			/* speculative cache work is invisible on failure */
		}
	})();
}

/** Idle backfill for the songs the user already owns (liked + downloaded), one
 *  bundle at a time so it never competes with playback or a foreground search. */
export function cacheLibraryBundles(tracks: readonly Track[], cap = 60): void {
	if (typeof window === 'undefined') return;
	const queue = tracks.slice(0, cap);
	// conv-670: heal the owned songs' covers now, so the library paints healed covers when it opens.
	const warm = () => void warmCovers(tracks);
	let i = 0;
	const step = () => {
		if (i >= queue.length) return;
		cacheSongBundle(queue[i++]);
		const ric = (window as { requestIdleCallback?: (cb: () => void, o?: object) => void }).requestIdleCallback;
		if (ric) ric(step, { timeout: 4000 });
		else setTimeout(step, 1500);
	};
	const ric = (window as { requestIdleCallback?: (cb: () => void, o?: object) => void }).requestIdleCallback;
	if (ric) {
		ric(step, { timeout: 4000 });
		ric(warm, { timeout: 4000 });
	} else {
		setTimeout(step, 3000);
		setTimeout(warm, 3000);
	}
}

export function __resetSongCache(): void {
	done.clear();
}
