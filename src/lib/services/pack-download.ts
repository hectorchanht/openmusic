// pack-download.ts — "Download all" of a chart pack as ONE job the library store owns (Hector conv-747).
// The six pack pages each kept `downloading` in component $state, so leaving the page lost the busy
// state and a second press started the whole run again. The page only mirrors `library.packJobs[key]`.
import { downloadAlbum } from '$lib/services/download-album';
import { resolvePackTracks } from '$lib/services/discography-pack';
import { library } from '$lib/stores/library.svelte';
import { track } from '$lib/posthog';

/**
 * Resolve and download every song of the pack. Songs already on the device are reused, never fetched
 * again (download-album.ts 40-D-05). Null = this pack is already running, so the press did nothing.
 */
export async function downloadPack(
	key: string,
	songs: readonly { artist: string; title: string }[],
	album: string
): Promise<{ saved: number; total: number } | null> {
	if (!songs.length || !library.beginPackJob(key, songs.length)) return null;
	try {
		// quick-261010-posthog: a real bulk download is starting.
		track('pack_download_started', { pack: key });
		const resolved = await resolvePackTracks(songs);
		if (!resolved.length) return { saved: 0, total: 0 };
		library.setPackProgress(key, 0, resolved.length);
		return await downloadAlbum(resolved, { artist: 'OpenMusic', album }, (n, total) => library.setPackProgress(key, n, total));
	} finally {
		library.endPackJob(key);
	}
}
