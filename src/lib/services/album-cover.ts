// album-cover — first-cover-up shared album art (quick-261214-albcover, Hector
// 2026-12-14: "if one of the song cover is up, or the album cover is up, while album
// cover can be set to the same cause they are in the same album, they should have
// same album cover first as lazy move"). Pure picker: enrichment cover wins when
// present (official, hi-res); otherwise the FIRST already-known track cover that
// canonically belongs to this album/artist becomes the shared cover for hero +
// every row, instantly, with zero per-row fetch chains. A wrong-identity candidate
// never becomes the album cover just for being first.
import { normField } from '$lib/services/dedupe';

export interface AlbumCoverCandidate {
	cover: string | null | undefined;
	artist?: string | null;
	album?: string | null;
	/** User-pinned covers outrank auto candidates. */
	pinned?: boolean;
}

function sameName(a?: string | null, b?: string | null): boolean {
	if (!a || !b) return false;
	return normField(a) === normField(b);
}

export function pickSharedAlbumCover(opts: {
	enrichmentCover?: string | null;
	albumName: string;
	albumArtist: string;
	candidates: readonly AlbumCoverCandidate[];
}): string | null {
	const valid = opts.candidates.filter(
		(c): c is AlbumCoverCandidate & { cover: string } =>
			!!c.cover &&
			/^https:\/\//.test(c.cover) &&
			// Identity gate: album match OR artist match (tracklist stubs are this
			// album's songs by construction; library entries must prove it).
			(sameName(c.album, opts.albumName) || sameName(c.artist, opts.albumArtist) || (!c.album && !c.artist))
	);
	const pinned = valid.find((c) => c.pinned);
	if (pinned) return pinned.cover;
	if (opts.enrichmentCover && /^https:\/\//.test(opts.enrichmentCover)) return opts.enrichmentCover;
	return valid[0]?.cover ?? null;
}
