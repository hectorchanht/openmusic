// The two download sheets, "Remove download" and "Download from…": which one is open, for which song.
// Any control may ask for one (TrackMenu, the ✓ and ⤓ of DownloadControl); (app)/+layout.svelte mounts
// each once, so a long list carries no sheets and a sheet outlives the row or menu that asked for it.
import type { DownloadProbe } from '$lib/services/download-probe';
import type { Track } from '$lib/sources/types';

class DownloadSheets {
	removing = $state.raw<{ track: Track; onremoved?: () => void } | null>(null);
	picking = $state.raw<{ track: Track; seed?: DownloadProbe | null; onsaved?: () => void } | null>(null);

	/** `onremoved` runs once the song has no copy left. */
	openRemove(track: Track, onremoved?: () => void) {
		this.removing = { track, onremoved };
	}
	/** `seed`: the song's own probe when the caller already has it. */
	openPicker(track: Track, opts: { seed?: DownloadProbe | null; onsaved?: () => void } = {}) {
		this.picking = { track, ...opts };
	}
}

export const downloadSheets = new DownloadSheets();
