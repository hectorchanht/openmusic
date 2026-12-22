// Artist-tile identity merging for the search results row (quick-260831-s0c). PURE — no store, no
// fetch, no DOM — so the rules are node-testable and the search page stays a thin caller.
//
// THE PROBLEM: the tiles are derived from the raw `track.artist` strings the sources return, and
// different sources spell the same artist differently. A search for "jay chow" produced THREE
// tiles — 周傑倫, Jay Chou, 周杰倫 — for one person.
//
// THE KEY: Last.fm already resolves every spelling to ONE entity, and the search page ALREADY
// calls artist.getinfo per tile to fetch its avatar. Measured 2026-09-01: 周傑倫 / 周杰倫 / 周杰伦 /
// "Jay Chou" all return the same record (122,572 listeners), as do 陳奕迅 / "Eason Chan" (69,834).
// So exposing that canonical name turns the merge into a free grouping step — zero extra requests.
//
// Falling back to the lowercased raw name when Last.fm has no canonical keeps an unknown artist
// exactly as it renders today (one tile per distinct spelling) instead of over-merging.
import { detectLang } from '$lib/i18n/detect';
import { fuzzyArtistMatchesQuery } from '$lib/services/score-match';
import { tokenizeQuery } from '$lib/services/score-context';
import { foldScript } from '$lib/services/zh-convert';
import type { FameIndex } from '$lib/services/fame';
import type { Track } from '$lib/sources/types';

/** One artist tile as the search page renders it. */
export interface ArtistTile {
	name: string;
	image: string | null;
	trackCount: number;
	/** Last.fm's canonical entity name, when the enrichment call returned one. */
	canonical?: string | null;
	/** quick-261210-fame: artist fame from the search pool (fame.ts) — the row's primary order. */
	fame?: number;
	/** quick-261210-fame: the tile is a low-fame act named like the song the query names. */
	namesake?: boolean;
}

/**
 * Choose which spelling to DISPLAY for a merged artist.
 *
 * The user's artist-language setting decides: with `zh-Hant` the group shows 周傑倫, with `en` it
 * shows Jay Chou — the same rule the artist page applies via MusicBrainz aliases, but resolved
 * locally here from the spellings the search results already contain (a per-tile MusicBrainz
 * lookup would cost one request each against a ~1 req/s budget).
 *
 * Order: a candidate whose detected script matches the setting → the Last.fm canonical → the
 * most-represented spelling. Ties inside a script break on track count, so the dominant spelling
 * in the actual results wins.
 *
 * `'auto'` and `'off'` are app sentinels, not language tags — they skip straight to the
 * most-represented spelling, leaving today's behaviour untouched for users who never set a
 * preference.
 */
export function pickTileName(
	candidates: { name: string; trackCount: number }[],
	canonical: string | null | undefined,
	artistLang: string | null | undefined
): string {
	if (!candidates.length) return (canonical ?? '').trim();
	// Most-represented first; every branch below inherits this ordering as its tie-break.
	const ranked = candidates.toSorted((a, b) => b.trackCount - a.trackCount);
	const tag = (artistLang ?? '').trim();

	if (tag && tag !== 'auto' && tag !== 'off') {
		const match = ranked.find((c) => detectLang(c.name) === tag);
		if (match) return match.name;
		// The setting asks for a script none of the spellings use. Last.fm's canonical is the
		// best remaining guess at a "proper" name (it is the romanized form for CJK artists).
		const canon = (canonical ?? '').trim();
		if (canon && tag === 'en' && detectLang(canon) === 'en') return canon;
	}
	return ranked[0].name;
}

/**
 * Merge tiles that Last.fm resolved to the same artist.
 *
 * Grouping key is the lowercased canonical name; a tile with no canonical falls back to its own
 * lowercased name, so unknown artists never collapse into each other. Track counts sum (the
 * merged tile is genuinely more represented than any single spelling), the first non-null image
 * wins, and the merged list is re-sorted by the summed count so the row still leads with the
 * most-represented artist.
 */
export function mergeArtistTiles(tiles: ArtistTile[], artistLang: string | null | undefined): ArtistTile[] {
	const groups = new Map<string, { members: ArtistTile[]; canonical: string | null; firstIdx: number }>();

	tiles.forEach((t, idx) => {
		const canon = (t.canonical ?? '').trim();
		const key = (canon || t.name).toLowerCase();
		const g = groups.get(key);
		if (g) {
			g.members.push(t);
			if (!g.canonical && canon) g.canonical = canon;
		} else {
			groups.set(key, { members: [t], canonical: canon || null, firstIdx: idx });
		}
	});

	const merged: (ArtistTile & { firstIdx: number })[] = [];
	for (const g of groups.values()) {
		const trackCount = g.members.reduce((sum, m) => sum + m.trackCount, 0);
		merged.push({
			name: pickTileName(g.members, g.canonical, artistLang),
			// First real avatar wins — the members are the same artist, so any of their images works,
			// and a null must not shadow a resolved one.
			image: g.members.find((m) => m.image)?.image ?? null,
			trackCount,
			canonical: g.canonical,
			fame: Math.max(0, ...g.members.map((m) => m.fame ?? 0)),
			namesake: g.members.every((m) => m.namesake),
			firstIdx: g.firstIdx
		});
	}

	// Same ordering contract the unmerged row had: fame desc (quick-261210-fame), then count
	// desc, first-seen as the tie-break.
	return merged
		.sort((a, b) => (b.fame ?? 0) - (a.fame ?? 0) || b.trackCount - a.trackCount || a.firstIdx - b.firstIdx)
		.map(({ firstIdx: _drop, ...tile }) => tile);
}

/**
 * quick-261024-cig: stable-partition a tile row so a tile whose artist fuzzy-equals the
 * whole query leads it. The row's default order is raw track COUNT, which answers "who
 * has the most rows in this result set" — for an artist-name query that is the wrong
 * question: uploader / playlist accounts with many loosely-matching rows out-count the
 * artist the user typed, and the live "cigarette after sex" search put the Cigarettes
 * After Sex tile FIFTH even while its songs (after the scoreMatch artist-intent fix)
 * filled the entire top of the song list. Same fuzzy equality as the song ranking
 * (score-match's fuzzyArtistMatchesQuery — plurals / typos / transpositions, Han exact),
 * so tile and songs can never disagree about who the query names. Non-matching tiles
 * keep their exact relative order; no match (or no tokens) returns the input unchanged.
 */
export function prioritizeArtistIntent(tiles: ArtistTile[], queryTokens: string[]): ArtistTile[] {
	if (!queryTokens.length || tiles.length < 2) return tiles;
	// quick-261116-srchrank: also try every CONTIGUOUS WINDOW of the query — a "title artist"
	// search ("blue bigbang") names the artist in only PART of the query, so the whole-query
	// compare could never lead BIGBANG's tile (live: junk uploader tiles sat beside it). A
	// window hit is the same fuzzy equality, just scoped to the window the artist occupies.
	const windows: string[][] = [];
	for (let len = queryTokens.length; len >= 1; len--) {
		for (let i = 0; i + len <= queryTokens.length; i++) windows.push(queryTokens.slice(i, i + len));
	}
	// quick-261210-fame: a namesake tile (low-fame act named like the song the query names) is
	// never an intent hit — "god plan" must not lead with an uploader called "God's Plan".
	const hits = tiles.filter((t) => !t.namesake && windows.some((w) => fuzzyArtistMatchesQuery(t.name, w)));
	if (!hits.length || hits.length === tiles.length) return tiles;
	const hitSet = new Set(hits);
	return [...hits, ...tiles.filter((t) => !hitSet.has(t))];
}

/**
 * quick-261210-fame (spec #3): the search page's ARTISTS row, derived from the RANKED song list
 * (moved here from the page so it is node-testable and shares the song ranker's fame signal).
 * Order: artist fame desc (cross-source presence × native position in the raw pool) → row count
 * → first-seen; then the artist-intent lead, minus namesakes. When the query reads as a known
 * song title (≥ 2 sources), an act carried by fewer sources than that song and named like it is
 * a namesake — the song's famous artist leads instead (Drake for "god plan").
 */
export function deriveArtistTiles(rows: Track[], query: string, fame?: FameIndex): ArtistTile[] {
	if (!query.trim() || rows.length === 0) return [];
	const groups = new Map<string, { name: string; count: number; firstIdx: number }>();
	rows.forEach((row, idx) => {
		const display = (row.artist ?? '').trim();
		if (!display) return;
		const key = display.toLowerCase();
		const existing = groups.get(key);
		if (existing) existing.count++;
		else groups.set(key, { name: display, count: 1, firstIdx: idx });
	});
	const tokens = tokenizeQuery(query);
	let titleSources = 0;
	if (fame && tokens.length) {
		const want = tokenizeQuery(foldScript(query));
		for (const s of fame.songs()) {
			if (s.sources <= titleSources) continue;
			const have = new Set(tokenizeQuery(foldScript(s.title)));
			if (want.every((tk) => have.has(tk))) titleSources = s.sources;
		}
	}
	const tiles = [...groups.values()]
		.map((g) => ({
			g,
			fame: fame?.artist(g.name) ?? 0,
			namesake: titleSources >= 2 && (fame?.artistSources(g.name) ?? 0) < titleSources
		}))
		.sort((a, b) => b.fame - a.fame || b.g.count - a.g.count || a.g.firstIdx - b.g.firstIdx)
		.map(({ g, fame: f, namesake }) => ({
			name: g.name,
			image: null,
			trackCount: g.count,
			canonical: null,
			fame: f,
			namesake
		}));
	return prioritizeArtistIntent(tiles, tokens);
}
