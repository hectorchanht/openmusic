// quick-261210-fame (spec #4, ONE FUNCTION ONE PATH): THE search ranker. The search page's song
// list (every partial, the settle, load-more), its ARTISTS row and the voice play_song top-1 all
// rank through here, so the row a user sees first and the song voice plays first cannot disagree
// — voice plays its top-1 without confirmation, so a wrong top-1 is a wrong song.
//
// Steps: dedupeBest (one row per song, ranked group head) → computeSetContext over the deduped
// rows WITH the raw pool (fame: cross-source presence × native position, zero new requests) →
// rankPool (official before variant, full length before clips) scored by scoreMatch with that
// context. PURE: no store, no fetch.
import { dedupeBest } from '$lib/services/dedupe';
import { rankPool } from '$lib/services/song-variant';
import { scoreMatch } from '$lib/services/score-match';
import { computeSetContext } from '$lib/services/score-context';
import type { FameIndex } from '$lib/services/fame';
import type { SourceId, Track } from '$lib/sources/types';

export interface RankedSearch {
	tracks: Track[];
	/** The pool's fame index — the artist tiles read the same signal (deriveArtistTiles). */
	fame: FameIndex | undefined;
}

/** `raw` is searchAll's interleaved (PRE-dedupe) list; per-source order inside it is the signal. */
export function rankSearchResults(raw: Track[], query: string, preferred?: SourceId): RankedSearch {
	const rows = dedupeBest(raw, preferred);
	const ctx = computeSetContext(rows, query, raw);
	const q = { artist: query, title: query };
	return { tracks: rankPool(rows, query, { score: (c) => scoreMatch(q, c, ctx) }), fame: ctx.fame };
}
