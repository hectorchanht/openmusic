// Discography pack service — dynamic discography for ANY artist (Hector 2026-10-10:
// "Dynamic discography"). Reuses the artist page's loadDiscography (MusicBrainz for CJK),
// then fetches each album's tracklist for the pack view and the tip-jar-gated bulk download.
import type { DiscographyEntry } from '$lib/services/discography';
import { resolveStub } from '$lib/services/discovery';
import { getAlbumTracklist } from '$lib/services/lastfm';
import { deezerAlbumTracks } from '$lib/services/deezer';
import { mbTracks } from '$lib/services/musicbrainz';
import { library } from '$lib/stores/library.svelte';
import type { Track } from '$lib/sources/types';

/** Fetch the tracklist for one album (MusicBrainz → Deezer id → Last.fm, like the album page). */
// quick-261023-discmerge: the param is the base DiscographyEntry — the merged discography
// page passes entries straight from loadDiscography without wrapping them.
export async function fetchAlbumTracklist(
	album: DiscographyEntry,
	artistName: string
): Promise<{ artist: string; title: string }[]> {
	try {
		// MusicBrainz FIRST when present (CJK artists — original-script tracklist).
		if (album.mbid) {
			const rows = await mbTracks(album.mbid, artistName);
			if (rows.length) return rows.map((tr) => ({ artist: tr.artist, title: tr.title }));
		}
		// Deezer id next.
		if (album.id) {
			const dzTracks = await deezerAlbumTracks(album.id);
			if (dzTracks.length) return dzTracks.map((tr) => ({ artist: tr.artist, title: tr.title }));
		}
		// Last.fm fallback by name.
		if (artistName) {
			const lf = await getAlbumTracklist(album.name, artistName).catch(() => []);
			return lf;
		}
	} catch {
		// Never throw — a missing tracklist just means that album is skipped.
	}
	return [];
}

/**
 * Resolve stubs to playable Tracks, in order, max 4 at once. THE one bulk resolver (album, discography and
 * chart packs). debug download-state-lost-on-page-return: every hit goes to `library.rememberStub`, the
 * memory the rows read, and a song the store already knows is not looked up again, so a second
 * "Download all" costs no request for songs that are on the device (conv-747).
 */
export async function resolvePackTracks(
	stubs: readonly { artist: string; title: string }[],
	onProgress?: (done: number, total: number) => void
): Promise<Track[]> {
	const out: (Track | null)[] = stubs.map((s) => library.stubTrack(s.artist, s.title));
	let next = 0;
	let done = 0;
	async function worker() {
		while (next < stubs.length) {
			const i = next++;
			const s = stubs[i];
			if (!out[i]) {
				const tr = await resolveStub(s.artist, s.title).catch(() => null);
				out[i] = tr;
				if (tr) library.rememberStub(s.artist, s.title, tr);
			}
			done++;
			onProgress?.(done, stubs.length);
		}
	}
	await Promise.all([worker(), worker(), worker(), worker()]);
	return out.filter((t): t is Track => t !== null);
}
