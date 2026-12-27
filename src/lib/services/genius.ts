// openmusic-genius-annotations — the lyrics MEANING layer (Genius-style annotations).
//
// PURE module (no fetch, no $state): shared by the edge route /api/genius (reshape + hit pick)
// and the Now Playing meanings pane (line alignment). Node-testable on both sides.
//
// Posture (research 2026-11-19, Genius API terms):
//   - The official Genius API serves ANNOTATIONS (GET /referents) but deliberately NOT full
//     lyrics. OpenMusic already has its own lyrics; a referent's `fragment` is used ONLY to pin
//     a meaning onto one of OpenMusic's own lines. Scraping genius.com lyrics is out (ToS).
//   - Every surface showing annotations credits Genius and links back to the song page.
//   - Annotations are never part of any paid unlock.
//   - No token configured / no match → the always-safe fallback: a deep link to Genius search.
import { foldScript } from '$lib/services/zh-convert';

export const GENIUS_WEB = 'https://genius.com';

/** One annotation on a fragment, reshaped to what the pane renders. */
export interface GeniusAnnotation {
	/** Plain-text body (text_format=plain). */
	body: string;
	/** Verified = written by the artist (or their verified team) — the artist decoding their own line. */
	verified: boolean;
	votes: number;
}

/** An annotated lyric fragment (Genius "referent"). */
export interface GeniusReferent {
	id: number;
	fragment: string;
	/** Link to the annotation on genius.com (attribution target). */
	url: string | null;
	annotations: GeniusAnnotation[];
}

/** The matched Genius song (the attribution + link-back target). */
export interface GeniusSong {
	id: number;
	title: string;
	artist: string;
	url: string;
}

/**
 * Client-facing contract of GET /api/genius?artist=&title=.
 *  - `ok`            song matched; referents may still be [] (no annotations yet).
 *  - `not-found`     the token works but Genius has no confident match for this song.
 *  - `unconfigured`  no GENIUS_ACCESS_TOKEN on the edge (a SUPPORTED state, never an error).
 *  - `error`         upstream failure; the pane shows the deep link, never a broken state.
 * `searchUrl` is ALWAYS present: the always-safe deep-link fallback.
 */
export type GeniusResult =
	| { status: 'ok'; song: GeniusSong; referents: GeniusReferent[]; searchUrl: string }
	| { status: 'not-found' | 'unconfigured' | 'error'; searchUrl: string; upstream?: number };

/** genius.com search page for a song — safe to link at all times (no API, no token). */
export function geniusSearchUrl(artist: string, title: string): string {
	const q = `${artist} ${title}`.trim();
	return `${GENIUS_WEB}/search?q=${encodeURIComponent(q)}`;
}

/**
 * Loose comparison form: lower-case, diacritics off, curly quotes/apostrophes folded,
 * bracketed asides "(feat. X)" / "[Chorus]" dropped, punctuation → space, whitespace collapsed.
 * Keeps CJK and other letters (\p{L}\p{N}) so non-Latin lyrics still compare.
 */
export function normText(s: string): string {
	// conv-668: script-folded. The lyric lines arrive in the user's display script, Genius in its own.
	return foldScript(s)
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[‘’ʼ`]/g, "'")
		.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
		.replace(/'/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/** Title form for matching a search hit: drops "feat."/"ft." tails and remaster/live suffixes. */
function normTitle(s: string): string {
	return normText(s.replace(/\s[-–—]\s.*(remaster|live|version|edit|mix).*$/i, '').replace(/\b(feat|ft)\.?\s.*$/i, ''));
}

// ---- upstream shapes (only the fields read) ----
interface GHitSong {
	id?: number;
	title?: string;
	url?: string;
	primary_artist?: { name?: string };
}
export interface GeniusSearchResponse {
	response?: { hits?: Array<{ type?: string; result?: GHitSong }> };
}
interface GAnnotation {
	body?: { plain?: string };
	verified?: boolean;
	votes_total?: number;
	state?: string;
}
interface GReferent {
	id?: number;
	fragment?: string;
	url?: string;
	annotations?: GAnnotation[];
}
export interface GeniusReferentsResponse {
	response?: { referents?: GReferent[] };
}

/**
 * Pick the search hit that IS this song: title must match (normalized, either containing the
 * other) AND the primary artist must overlap the track's artist string. No confident match →
 * null — never pin another song's meanings onto this one (a wrong annotation is worse than none).
 */
export function pickGeniusHit(data: GeniusSearchResponse | null | undefined, artist: string, title: string): GeniusSong | null {
	const hits = data?.response?.hits ?? [];
	const wantT = normTitle(title);
	const wantA = normText(artist);
	if (!wantT) return null;
	for (const h of hits) {
		if (h?.type && h.type !== 'song') continue;
		const r = h?.result;
		if (!r?.id || !r.url || !r.title) continue;
		const gotT = normTitle(r.title);
		const gotA = normText(r.primary_artist?.name ?? '');
		if (!gotT || !gotA) continue;
		const titleOk = gotT === wantT || (Math.min(gotT.length, wantT.length) >= 4 && (gotT.includes(wantT) || wantT.includes(gotT)));
		const artistOk = !wantA || wantA.includes(gotA) || gotA.includes(wantA);
		if (titleOk && artistOk) {
			return { id: r.id, title: r.title, artist: r.primary_artist?.name ?? '', url: r.url };
		}
	}
	return null;
}

/** Reshape /referents into the pane's contract; drops empty / rejected annotations. */
export function reshapeReferents(data: GeniusReferentsResponse | null | undefined): GeniusReferent[] {
	const out: GeniusReferent[] = [];
	for (const r of data?.response?.referents ?? []) {
		if (!r?.id || !r.fragment) continue;
		const annotations: GeniusAnnotation[] = (r.annotations ?? [])
			.filter((a) => a?.state !== 'rejected' && (a?.body?.plain ?? '').trim())
			.map((a) => ({ body: (a.body?.plain ?? '').trim(), verified: a.verified === true, votes: a.votes_total ?? 0 }))
			// Verified (the artist's own word) first, then by votes.
			.sort((a, b) => Number(b.verified) - Number(a.verified) || b.votes - a.votes);
		if (!annotations.length) continue;
		out.push({ id: r.id, fragment: r.fragment.trim(), url: r.url ?? null, annotations });
	}
	return out;
}

/** Minimum normalized length for a containment match — shorter parts ("oh", "yeah") are noise. */
const MIN_PART = 4;

export interface MeaningAlignment {
	/** lyric line index → referent ids anchored on that line (in fragment order). */
	byLine: Map<number, number[]>;
	/** referent id → every lyric line its fragment covers (first = anchor). */
	spans: Map<number, number[]>;
	/** Referents whose fragment matched no OpenMusic line (shown after the lyrics, never dropped). */
	unplaced: number[];
}

/**
 * Pin each referent's fragment onto OpenMusic's OWN lyric lines. A fragment may span several
 * lines (split on newlines); each part matches the first line at/after the previous part's line
 * whose normalized text contains it (or is contained by it). A referent whose first line is
 * already an anchor moves to the next occurrence (a chorus annotated twice maps in order).
 */
export function alignMeanings(lines: readonly string[], referents: readonly GeniusReferent[]): MeaningAlignment {
	const norm = lines.map(normText);
	const byLine = new Map<number, number[]>();
	const spans = new Map<number, number[]>();
	const unplaced: number[] = [];
	const used = new Set<number>();

	const matches = (l: string, part: string) =>
		!!l && (l === part || (part.length >= MIN_PART && l.includes(part)) || (l.length >= MIN_PART && part.includes(l)));
	const findFrom = (part: string, from: number): number => {
		for (let i = Math.max(0, from); i < norm.length; i++) if (matches(norm[i], part)) return i;
		return -1;
	};

	for (const r of referents) {
		const parts = r.fragment
			.split(/\n+/)
			.map(normText)
			.filter((p) => p.length >= MIN_PART || /[^\x00-\x7f]/.test(p));
		let placed: number[] | null = null;
		let from = 0;
		// Try each occurrence of the first part until one anchor is free.
		while (parts.length) {
			const anchor = findFrom(parts[0], from);
			if (anchor < 0) break;
			const covered = [anchor];
			let at = anchor + 1;
			for (const p of parts.slice(1)) {
				const i = findFrom(p, at);
				if (i < 0 || i - at > 3) continue; // a later part must sit close to the anchor
				covered.push(i);
				at = i + 1;
			}
			if (!used.has(anchor)) {
				placed = covered;
				break;
			}
			from = anchor + 1;
			if (findFrom(parts[0], from) < 0) {
				placed = covered; // every occurrence taken — share the last anchor rather than drop it
				break;
			}
		}
		if (!placed) {
			unplaced.push(r.id);
			continue;
		}
		used.add(placed[0]);
		spans.set(r.id, placed);
		const list = byLine.get(placed[0]) ?? [];
		list.push(r.id);
		byLine.set(placed[0], list);
	}
	return { byLine, spans, unplaced };
}
