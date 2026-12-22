// quick-261210-fame (board todo openmusic-search-ranking-fame-first-2026-11-23): the FAME signal
// the search ranker breaks near-ties with. PURE — no store, no fetch, no DOM.
//
// WHY: when several candidates match the query equally well (every row titled "God's Plan" earns
// the same exact credit), the ranker had no popularity input at all, so whichever row the
// interleave happened to put first won — Hector's screenshot had a namesake cover act ahead of
// Drake. Fame was never in the score.
//
// THE SIGNAL (cost discipline — zero new requests): the RAW search pool we already fetched. Every
// upstream (QQ, Kuwo, Kugou, YT Music, Migu, …) orders its own results by its own relevance +
// popularity, and a global hit is carried by MANY of them near the top while a cover act shows up
// on one. Live 2026-12-10 "god plan": Drake's God's Plan sat at position 0/1 on kuwo, kugou,
// ytmusic AND qq; every cover/namesake row appeared on exactly one source. So:
//   song fame   = Σ over DISTINCT sources of the best positional weight 1/(1+pos) that song got
//   artist fame = the same sum over any row credited to that artist
// Positions are per-source order of appearance in the pool (searchAll's interleave preserves each
// source's own order). The pool must be the PRE-dedupe list — dedupeBest collapses exactly the
// cross-source evidence this counts.
import { songKey, normField } from '$lib/services/dedupe';
import type { SourceId, Track } from '$lib/sources/types';

export interface FameIndex {
	/** Song fame (≥ 0): Σ distinct-source best positional weight. 0 = unseen. */
	song(artist: string, title: string): number;
	/** How many distinct sources carry this song. */
	songSources(artist: string, title: string): number;
	/** Artist fame (≥ 0): Σ distinct-source best positional weight over the artist's rows. */
	artist(name: string): number;
	/** How many distinct sources carry any row by this artist. */
	artistSources(name: string): number;
	/** Every song in the pool: its title and distinct-source count (for query-title lookups). */
	songs(): ReadonlyArray<{ title: string; artist: string; sources: number }>;
}

type Acc = Map<SourceId, number>; // source → best weight seen

function bump(map: Map<string, Acc>, key: string, source: SourceId, w: number) {
	if (!key) return;
	let acc = map.get(key);
	if (!acc) map.set(key, (acc = new Map()));
	if ((acc.get(source) ?? 0) < w) acc.set(source, w);
}

const sum = (acc: Acc | undefined) => {
	let s = 0;
	if (acc) for (const w of acc.values()) s += w;
	return s;
};

export function buildFameIndex(pool: readonly Pick<Track, 'source' | 'artist' | 'title'>[]): FameIndex {
	const pos = new Map<SourceId, number>();
	const songs = new Map<string, Acc>();
	const artists = new Map<string, Acc>();
	const firstSeen = new Map<string, { title: string; artist: string }>();
	for (const r of pool) {
		const p = pos.get(r.source) ?? 0;
		pos.set(r.source, p + 1);
		const w = 1 / (1 + p);
		const sk = songKey(r.artist ?? '', r.title ?? '');
		if (sk !== '|' && !sk.startsWith('|')) {
			bump(songs, sk, r.source, w);
			if (!firstSeen.has(sk)) firstSeen.set(sk, { title: r.title ?? '', artist: r.artist ?? '' });
		}
		bump(artists, normField(r.artist ?? ''), r.source, w);
	}
	const songAcc = (a: string, t: string) => songs.get(songKey(a ?? '', t ?? ''));
	const artistAcc = (a: string) => artists.get(normField(a ?? ''));
	return {
		song: (a, t) => sum(songAcc(a, t)),
		songSources: (a, t) => songAcc(a, t)?.size ?? 0,
		artist: (a) => sum(artistAcc(a)),
		artistSources: (a) => artistAcc(a)?.size ?? 0,
		songs: () =>
			[...firstSeen.entries()].map(([k, v]) => ({ title: v.title, artist: v.artist, sources: songs.get(k)!.size }))
	};
}

/**
 * Bounded fame term for scoreMatch's ctx path: f / (f + 1) ∈ [0, 1). Strictly below 1 point, so
 * it can only reorder candidates whose match scores are within one point — the tie-break BAND,
 * never a replacement for the match score (spec: authentic-first stays authoritative).
 */
export function fameTerm(f: number): number {
	return f > 0 ? f / (f + 1) : 0;
}
