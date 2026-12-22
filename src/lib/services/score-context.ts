// score-context — the PURE per-result-set summary scoreMatch reads for set-relative boosts
// (Phase 21, SRCH-01 / D-05 / D-06).
//
// A single candidate's score (score-match.ts) cannot know how the WHOLE result set looks:
// whether the candidate's artist shows up under several DISTINCT sources (a strong "this is
// the real artist" signal) and how long the user's query was (for the short-title proximity
// boost). computeSetContext folds the set once into a cheap summary that scoreMatch consults
// per candidate — so the O(set) work happens ONCE, not per candidate per signal.
//
// artistSources is keyed ARTIST-ONLY via `matchKey(artist, '')` (mirroring cover-cache's
// artistCoverCacheKey) so two different titles by the same artist collapse to one entry, and
// its value is the SET of distinct SourceIds — D-05 rewards cross-source PRESENCE, never raw
// row count (5 rows from one source is still size 1).
//
// PURE + import-light (only matchKey + the SourceId/Track types): no $state, no $app/*, no I/O.
// node-Vitest-testable exactly like score-match.ts / dedupe.ts matchKey.
import { matchKey, normField, titleKey } from '$lib/services/dedupe';
import { foldScript } from '$lib/services/zh-convert';
import { buildFameIndex, type FameIndex } from '$lib/services/fame';
import type { SourceId, Track } from '$lib/sources/types';

export interface SetContext {
	/** matchKey(artist,'') → the set of DISTINCT sources that artist appears under (D-05). */
	artistSources: Map<string, Set<SourceId>>;
	/** Reference length for D-06 short-title proximity. Single-token query: its trimmed
	 *  length. Multi-token query (quick-261116-srchrank): the LONGEST token's length — a
	 *  "title artist" query's full length (12 for "blue bigbang") is the wrong ruler for a
	 *  title: the exact 4-char title scored ~0 proximity while unrelated 12-char titles
	 *  maxed it. The title the user means is (part of) one segment, so the longest —
	 *  most distinctive — token is the scale. Only shortTitleBoost consumes this field. */
	queryLen: number;
	/**
	 * quick-261006-lyr LYRIC-01: the query reads as a pasted LYRIC line, not a title/artist.
	 * True when the trimmed query carries >= LYRIC_MIN_HAN Han chars — CJK song titles are
	 * rarely that long, while a lyric line usually is. Latin-only queries never engage (a long
	 * latin "title" searched verbatim, e.g. Bohemian Rhapsody, must keep its exact-title credit).
	 */
	lyricMode: boolean;
	/**
	 * quick-261006-lyr LYRIC-02: the title-only canonical key (titleKey) shared by the MOST
	 * candidates — the song the lyric-matching upstreams agree on. Null when lyricMode is off,
	 * or when no title is shared by >= 2 candidates (a consensus of one is no consensus).
	 * scoreMatch boosts consensus members and demotes the pasted-lyric mislabel (LYRIC-03).
	 */
	lyricConsensus: string | null;
	/**
	 * quick-261024-cig: the query's word tokens (trimmed, lowercased, punctuation-split,
	 * NOT script-folded) — scoreMatch's artist-intent term compares a candidate's ARTIST
	 * against the WHOLE query token by token. Raw (unfolded) on purpose: the fuzzy
	 * comparison must see the original script, because a Han name that differs by one
	 * character can be a DIFFERENT artist (姜涛 ≠ 姜濤) — folding would erase exactly the
	 * distinction the term's Han-exact rule relies on.
	 */
	queryTokens: string[];
	/**
	 * quick-261210-fame: popularity read off the RAW (pre-dedupe) search pool — distinct-source
	 * presence weighted by each source's own position (see fame.ts). Present only when the
	 * caller passes the pool (the search path, rankSearchResults); absent, every fame-aware term
	 * is inert, so callers without a pool score exactly as before.
	 */
	fame?: FameIndex;
	/**
	 * quick-261210-fame: the most distinct sources carrying a song whose TITLE covers every query
	 * token ("god plan" → Drake's God's Plan on 4 sources). ≥ 2 means the query reads as a known
	 * song title, so a low-fame act NAMED like the query is a namesake, not the artist the user
	 * means (spec #2 red flag). 0 without a pool.
	 */
	queryTitleSources: number;
	/**
	 * conv-524 (Dawn-App-Playbook §F "Lyric search: original artist, original song, rank one"):
	 * the normField'd artist the lyric pool UNANIMOUSLY names as the consensus song's original —
	 * see electLyricOriginal. Null outside lyric mode, without a consensus, or when the evidence
	 * is split (no guess: scoring then falls back to the plain consensus order).
	 */
	lyricOriginal: string | null;
}

/** quick-261006-lyr LYRIC-01: Han-char count at/above which a query is lyric-like, not title-like. */
export const LYRIC_MIN_HAN = 7;
const HAN_CHAR = /\p{Script=Han}/gu;

/** Count the Han (CJK) characters in a string. */
function hanCount(s: string): number {
	return (s.match(HAN_CHAR) ?? []).length;
}

/**
 * quick-261006-lyr LYRIC-02: elect the consensus title for a lyric-mode result set — the
 * titleKey shared by the most candidates. qq/kuwo match lyrics server-side and return every
 * cover whose lyrics contain the line, so the true song's canonical title (木纹 here, not the
 * lyric text itself) is the runaway winner by count. A track whose title IS the lyric (the
 * mislabeled upload) forms a bucket of one and can never win. Requires >= 2 sharers so a set
 * of all-unique titles yields null (no boost, no demotion — graceful degradation).
 */
function electLyricConsensus(rows: Track[]): string | null {
	const counts = new Map<string, number>();
	const firstSeen: string[] = [];
	for (const r of rows) {
		const k = titleKey(r.title);
		if (!k) continue;
		if (!counts.has(k)) {
			counts.set(k, 1);
			firstSeen.push(k);
		} else {
			counts.set(k, (counts.get(k) as number) + 1);
		}
	}
	let best: string | null = null;
	let bestCount = 0;
	for (const k of firstSeen) {
		const c = counts.get(k) as number;
		if (c > bestCount) {
			bestCount = c;
			best = k;
		}
	}
	return bestCount >= 2 ? best : null;
}

/**
 * conv-524: elect the ORIGINAL artist of the lyric consensus song from the raw pool. Giants: the
 * MusicBrainz work → recordings model (the original act accumulates the song's recordings —
 * studio, live, re-releases, compilations — on every catalog) and consensus voting across
 * independent rankers (each upstream is one voter). Per artist over rows whose titleKey is the
 * consensus: distinct SOURCES carrying it and total ROWS (every version). The winner must
 * Pareto-dominate every other artist — strictly more sources AND at least as many rows. Split
 * evidence elects nobody: a region-gapped original (absent from the CN catalogs, present on one
 * source with many versions) must not lose to a cover the CN catalogs all carry, and a guess is
 * worse than no boost. Live 2026-12-17: 天青色等煙雨 → 周杰倫 4 sources / 14 rows vs best cover
 * 3 / 3; 讓我們紅塵作伴 → 動力火車 3 / 10 vs 2 / 2.
 */
export interface LyricElection {
	/** The unanimous original (normField'd artist), or null when the evidence is split. */
	original: string | null;
	/**
	 * The Pareto front when split: every artist no other strictly out-sources while matching its
	 * rows, most sources first, capped at 6 — the contenders an external first-release date may
	 * choose between (services/lyric-original). `artist` is a raw credit as the pool spells it,
	 * `title` a raw consensus-title row of theirs (the MusicBrainz query text).
	 */
	contenders: { key: string; artist: string; title: string }[];
}

type ArtistTally = { artist: string; title: string; sources: Set<SourceId>; rows: number };

/** X strictly out-sources Y while matching its rows — Y cannot be the original over X. */
const dominates = (x: ArtistTally, y: ArtistTally) => x.sources.size > y.sources.size && x.rows >= y.rows;

export function electLyricOriginal(rows: readonly Track[], consensus: string | null): LyricElection {
	const none: LyricElection = { original: null, contenders: [] };
	if (!consensus) return none;
	const per = new Map<string, ArtistTally>();
	for (const r of rows) {
		if (titleKey(r.title) !== consensus) continue;
		const a = normField(r.artist ?? '');
		if (!a) continue;
		let e = per.get(a);
		if (!e) per.set(a, (e = { artist: r.artist, title: r.title, sources: new Set<SourceId>(), rows: 0 }));
		e.sources.add(r.source);
		e.rows++;
	}
	const all = [...per.entries()];
	const front = all
		.filter(([, e]) => !all.some(([, o]) => o !== e && dominates(o, e)))
		.sort(([, x], [, y]) => y.sources.size - x.sources.size || y.rows - x.rows);
	if (front.length === 1) {
		const [key, e] = front[0];
		// A unanimous winner still needs ≥ 2 independent sources — one catalog is one voter.
		if (e.sources.size >= 2) return { original: key, contenders: [] };
		return none;
	}
	return {
		original: null,
		contenders: front.slice(0, 6).map(([key, e]) => ({ key, artist: e.artist, title: e.title }))
	};
}

/**
 * quick-261024-cig: the query tokenization SetContext.queryTokens uses, exported so other
 * query-intent consumers (the search page's artist tiles) split the query IDENTICALLY
 * instead of growing a second tokenizer.
 */
export function tokenizeQuery(query: string): string[] {
	return (query || '')
		.trim()
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

/**
 * Fold a result set + query into the cheap summary scoreMatch reads for set-relative boosts.
 * Pure: no I/O, no mutation of inputs. Deterministic.
 */
/**
 * conv-524: the pool's unanimous original wins; only a SPLIT pool takes the external hint (a
 * MusicBrainz first-release pick, services/lyric-original), and only when the hint names one of
 * the contenders — an outside date may break a tie, never overrule the pool or add an artist.
 */
function pickLyricOriginal(e: LyricElection, hint?: string | null): string | null {
	if (e.original) return e.original;
	const h = hint ? normField(hint) : '';
	return h && e.contenders.some((c) => c.key === h) ? h : null;
}

export function computeSetContext(
	rows: Track[],
	query: string,
	pool?: readonly Track[],
	/** conv-524: a split lyric pool's external original pick (raw artist credit). */
	lyricHint?: string | null
): SetContext {
	const artistSources = new Map<string, Set<SourceId>>();
	for (const r of rows) {
		const key = matchKey(r.artist, ''); // artist-only key (D-05): titles must not split it
		let set = artistSources.get(key);
		if (!set) {
			set = new Set<SourceId>();
			artistSources.set(key, set);
		}
		set.add(r.source); // Set de-dupes: 5 rows from one source stays size 1 (rows != sources)
	}
	const trimmed = (query || '').trim();
	// quick-261006-lyr LYRIC-01/02: the consensus election is meaningful only in lyric mode —
	// skip the O(set) titleKey pass for every normal title/artist search.
	const lyricMode = hanCount(trimmed) >= LYRIC_MIN_HAN;
	// quick-261024-cig: tokenizeQuery — the same split scoreMatch's token helpers use
	// (non letter/digit runs), so query and candidate artist tokenize identically.
	const queryTokens = tokenizeQuery(trimmed);
	// quick-261210-fame: fame + the query-as-song-title reading, only when the raw pool is given.
	const fame = pool ? buildFameIndex(pool) : undefined;
	let queryTitleSources = 0;
	if (fame && queryTokens.length) {
		const want = tokenizeQuery(foldScript(trimmed));
		for (const s of fame.songs()) {
			if (s.sources <= queryTitleSources) continue;
			const have = new Set(tokenizeQuery(foldScript(s.title)));
			if (want.every((tk) => have.has(tk))) queryTitleSources = s.sources;
		}
	}
	const lyricConsensus = lyricMode ? electLyricConsensus(rows) : null;
	return {
		fame,
		queryTitleSources,
		artistSources,
		// quick-261116-srchrank: multi-token → longest token (see the field doc); a lyric
		// line is ONE token here (no spaces), so lyric mode keeps the full-length ruler.
		queryLen:
			queryTokens.length >= 2 ? Math.max(...queryTokens.map((tk) => tk.length)) : trimmed.length,
		lyricMode,
		lyricConsensus,
		// conv-524: the raw pool when given (pre-dedupe — dedupeBest collapses exactly the
		// cross-source and multi-version evidence the election counts), else the rows.
		lyricOriginal: lyricMode ? pickLyricOriginal(electLyricOriginal(pool ?? rows, lyricConsensus), lyricHint) : null,
		queryTokens
	};
}
