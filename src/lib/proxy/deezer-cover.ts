// Shared Deezer cover/search upstream call for the /api/* proxy routes (OG-EP-03).
//
// WHY THIS MODULE EXISTS: a SvelteKit `+server.ts` may export ONLY HTTP verbs. A top-level
// non-verb `export function` in a route file 500s at REQUEST time ("Invalid export") and unit
// tests miss it entirely because they import the module directly (project finding
// `svelte-server-endpoint-only-verb-exports`). `/api/og` (OG-EP-01) needs the same Deezer call
// that `/api/deezer/search` already had inline, so the shared half moves HERE instead of being
// exported from the route. Required, not cosmetic.
//
// This is a no-behavior-change extraction out of `src/routes/api/deezer/search/+server.ts`
// (quick-260606-wv8, WV8-01): the route keeps its own CORS shaping, cache orchestration, TTL,
// retries and timeout untouched. The proof is `api/deezer/search/deezer-endpoint.test.ts`
// passing with ZERO edits (T-30-03) — that file was written against the route and never touches
// an internal helper.
//
// LIVE Deezer probe (2026-06-06, re-confirmed by research 2026-08-07 — the facts this module is
// built on):
//  - GET https://api.deezer.com/search?q=<term> → { data: [...], total }. A no-match returns
//    { data: [], total: 0 } — a CLEAN 200 with NO error envelope. No API key is required.
//  - data[0].album.cover_xl (1000) / cover_big (500) / cover_medium (250);
//    data[0].artist.picture_xl / picture_big.
//  - Image host is cdn-images.dzcdn.net (under .dzcdn.net); all https:.
//  - api.deezer.com sends NO Access-Control-Allow-Origin → a browser fetch is CORS-BLOCKED, so
//    the edge proxy is REQUIRED (it also adds caching + own-origin posture parity).
//  - Rate limit ~50 req / 5 s → the route's caches.default TTL 86400 + the client CAP=3 +
//    AbortSignal.timeout keep us well under it (T-wv8-04 self-DoS guard).
//  - Measured cover bytes for one cover: cover_xl 208,487 · cover_big 72,650 · 264px 26,011
//    (§C.13) — the reason `prefer` exists below.
import { fetchWithRetry } from '$lib/proxy/http';
import { safeImageUrl, DEEZER_IMAGE_HOSTS } from '$lib/proxy/safe-image-url';
import { normalizeIsrc } from '$lib/services/isrc';

const DEEZER_SEARCH = 'https://api.deezer.com/search';

/** Cover/artist-picture is near-static; one full day keeps re-browsing off Deezer's rate cap. */
export const DEEZER_COVER_TTL = 86400;

/** Client-facing reshape of a Deezer search top result. */
export interface DeezerCover {
	cover: string | null;
	artistPicture: string | null;
	/** Top-N reshaped track hits (quick-260607-jau). Empty when `limit=1` (default — keeps
	 *  the existing cover-backfill consumers payload tiny + backward-compatible). When the
	 *  caller passes `?limit=N` (clamped to [1,25]) this populates with normalized hits for
	 *  dedupe/recommendation use. Cover-only callers ignore the field. */
	results?: DeezerHit[];
}

/** One Deezer search hit, reshaped to a normalized shape the client can consume. */
export interface DeezerHit {
	id: string;
	title: string;
	artist: string;
	album: string;
	cover: string | null;
	/** 30-second mp3 preview Deezer returns publicly (never the full track — that needs `arl`). */
	preview: string | null;
	/** quick-261121-canon: THIS hit's artist picture (picture_xl ?? picture_big, safe-validated).
	 *  The top-level `artistPicture` only ever describes data[0]'s artist — an artist-image
	 *  resolver scanning hits for the REQUESTED artist (the Megan case: hit #1 is a Maroon 5
	 *  collab, hit #2 IS Megan) needs the picture per hit. Optional in the type so pre-existing
	 *  hit literals stay valid; reshapeHit ALWAYS populates it (absent ⇒ treat as null). */
	artistPicture?: string | null;
	/** quick-261130-isrc: THIS hit's ISRC as Deezer returned it (live probe 2026-11-30: every
	 *  search hit carries `isrc`, e.g. "GBAHS1600463"), normalised; null when absent/invalid.
	 *  Optional in the type so pre-existing hit literals stay valid. */
	isrc?: string | null;
}

/**
 * Validate an image URL before it leaves the edge (parity with the discovery route's
 * safeImageUrl, threat T-wv8-05). The client renders it as an `<img src>` attribute; even so
 * we reject anything that could break out of an attribute / inject a CSS url() layer. Allowed:
 * https:// only, on a *.dzcdn.net host, with NO CSS/attribute-breaking characters. Anything
 * else → null (the field becomes null → the tile keeps its gradient, never a broken image).
 *
 * DEEZER-ONLY BY NAME (OG-EP-03): the allowlist is per-tier, so a Deezer body can never smuggle
 * an mzstatic/kuwo URL past this check (and vice versa for the iTunes/kuwo siblings).
 */
export function safeDeezerImageUrl(raw: string | null | undefined): string | null {
	// quick-261020-batch2: thin wrapper over the canonical safeImageUrl(raw, DEEZER_IMAGE_HOSTS)
	// — byte-identical behavior (the old `host === 'cdn-images.dzcdn.net'` check was redundant:
	// that host already ends with '.dzcdn.net'). Kept as a named export: deezer-cover.test.ts
	// exercises it directly.
	return safeImageUrl(raw, DEEZER_IMAGE_HOSTS);
}

/** Safe preview URL — only https + on a cdnt-preview.dzcdn.net (the 30s mp3 host). */
export function safeDeezerPreviewUrl(raw: string | null | undefined): string | null {
	// quick-261020-batch2: same collapse as safeDeezerImageUrl — DEEZER_IMAGE_HOSTS' suffix
	// covers the preview host; behavior unchanged.
	return safeImageUrl(raw, DEEZER_IMAGE_HOSTS);
}

// ---- Deezer response sub-shapes (only the fields we read; all optional — untrusted JSON). ----
interface DzAlbum {
	id?: number;
	title?: string;
	cover_xl?: string;
	cover_big?: string;
	cover_medium?: string;
}
interface DzArtist {
	id?: number;
	name?: string;
	picture_xl?: string;
	picture_big?: string;
}
interface DzResult {
	id?: number;
	title?: string;
	preview?: string;
	isrc?: string;
	album?: DzAlbum;
	artist?: DzArtist;
}
interface DeezerSearchResponse {
	data?: DzResult[];
	total?: number;
}

/**
 * Pick the album cover variant. `'xl'` is the LEGACY order (cover_xl ?? cover_big ??
 * cover_medium) the client tiles have always received and must keep receiving byte-identically.
 * `'big'` flips to cover_big first for `/api/og`: measured 72,650 B vs 208,487 B for the same
 * cover (§C.13), and a crawler's fetch budget is what OG-EP-01 exists to stay inside (Pitfall 6).
 */
function pickAlbumCover(album: DzAlbum | undefined, prefer: 'xl' | 'big'): string | null {
	if (!album) return null;
	return prefer === 'big'
		? (album.cover_big ?? album.cover_xl ?? album.cover_medium ?? null)
		: (album.cover_xl ?? album.cover_big ?? album.cover_medium ?? null);
}

/**
 * Pick the artist picture variant — same `prefer` contract as pickAlbumCover.
 * quick-261122-ogartbig: this branch used to be `picture_xl ?? picture_big` UNCONDITIONALLY,
 * so `/api/og?type=artist` streamed ~200 KB where the song/album cards stream ~72 KB.
 * `'xl'` (default, every client caller) stays byte-identical.
 */
function pickArtistPicture(artist: DzArtist | undefined, prefer: 'xl' | 'big'): string | null {
	if (!artist) return null;
	return prefer === 'big'
		? (artist.picture_big ?? artist.picture_xl ?? null)
		: (artist.picture_xl ?? artist.picture_big ?? null);
}

/** Normalize one Deezer hit to the client-facing shape. */
function reshapeHit(it: DzResult | undefined, prefer: 'xl' | 'big' = 'xl'): DeezerHit | null {
	if (!it || it.id === undefined || it.id === null) return null;
	// The legacy xl-first order is the DEFAULT and stays byte-identical for every client caller
	// (dedupe / recommendation, quick-260607-jau). quick-261102-covgate: /api/og now also reads
	// `results` (it identity-validates candidates instead of trusting data[0]), so `prefer`
	// reaches here — a 'big' caller gets the card-sized cover per hit, an 'xl' caller (every
	// pre-existing one) gets exactly what it got before.
	const rawCover = pickAlbumCover(it.album, prefer);
	return {
		id: String(it.id),
		title: it.title ?? '',
		artist: it.artist?.name ?? '',
		album: it.album?.title ?? '',
		cover: safeDeezerImageUrl(rawCover),
		preview: safeDeezerPreviewUrl(it.preview),
		artistPicture: safeDeezerImageUrl(pickArtistPicture(it.artist, prefer)),
		isrc: normalizeIsrc(it.isrc)
	};
}

/**
 * Reshape a Deezer search envelope. `limit=1` (cover-mode) yields the cheap legacy payload
 * (cover/artistPicture from data[0] only) so existing backfill callers stay byte-compatible.
 * `limit>1` populates `results` with up to `limit` normalized hits for dedupe/recommendation
 * callers (quick-260607-jau).
 *
 * `data` is `unknown` (OG-EP-03): `/api/og` hands over a raw parsed body, and this is untrusted
 * third-party JSON either way — it is narrowed inside and every field access is optional, so a
 * malformed/empty body yields the `{ cover: null, artistPicture: null }` sentinel, never a throw.
 */
export function reshapeDeezerSearch(
	data: unknown,
	limit: number,
	prefer: 'xl' | 'big' = 'xl'
): DeezerCover {
	const body = (data ?? {}) as DeezerSearchResponse;
	const arr = Array.isArray(body.data) ? body.data : [];
	const top = arr[0];
	const rawPicture = pickArtistPicture(top?.artist, prefer);
	const base: DeezerCover = {
		cover: safeDeezerImageUrl(pickAlbumCover(top?.album, prefer)),
		artistPicture: safeDeezerImageUrl(rawPicture)
	};
	if (limit > 1) {
		base.results = arr
			.slice(0, limit)
			.map((it) => reshapeHit(it, prefer))
			.filter((h): h is DeezerHit => h !== null);
	}
	return base;
}

/**
 * Build the upstream Deezer search URL. Passthrough-only: `q` is encodeURIComponent'd into a
 * FIXED template — no command/template construction (T-wv8-01).
 */
export function deezerSearchUrl(q: string, limit = 1, kind: 'track' | 'album' = 'track'): string {
	return `${DEEZER_SEARCH}${kind === 'album' ? '/album' : ''}?q=${encodeURIComponent(q)}&limit=${limit}`;
}

/** An album row IS the album (title + cover_* at its top level); nest it where a track row has it. */
function albumRowsAsHits(data: unknown): unknown {
	const rows = (data as { data?: unknown } | null)?.data;
	if (!Array.isArray(rows)) return data;
	return { data: (rows as (DzAlbum & DzResult)[]).map((r) => ({ ...r, album: r.album ?? r })) };
}

/**
 * Bounded, never-throws Deezer search → reshaped { cover, artistPicture }.
 *
 * TWO-VALUED RETURN (the contract `/api/og` negative-caching depends on, §C.9):
 *  - `null` = FAULT. Returned on: already-aborted signal, non-ok response, malformed JSON,
 *    abort/timeout, network failure, or any thrown error. A fault must NEVER be cached — the
 *    caller retries on the next request instead of pinning a miss for the whole TTL.
 *  - `{ cover: null, artistPicture: null }` = CLEAN MISS. Deezer answered 200 with
 *    `{ data: [], total: 0 }` (its documented no-match shape) — cacheable.
 *
 * `retries` is passed through to fetchWithRetry (extra attempts after the first). `prefer`
 * selects the cover variant (see pickAlbumCover). `limit` mirrors the route's `?limit` param:
 * >1 populates `results` (quick-260607-jau) — kept here so the extraction does not regress
 * `deezerSearchTracks()` (deezer.ts:186, calls with limit=10).
 */
export async function fetchDeezerCover(
	q: string,
	signal: AbortSignal,
	retries = 2,
	prefer: 'xl' | 'big' = 'xl',
	limit = 1,
	// media-card-flagship: 'album' asks /search/album. An album card used to search TRACKS, and no
	// track of "BIGBANG MADE" ranks in the top 5 on an album called MADE.
	kind: 'track' | 'album' = 'track'
): Promise<DeezerCover | null> {
	if (signal.aborted) return null;
	try {
		// RAW fetch (not apiFetch — fetch→apiFetch audit): fetchWithRetry is the SERVER-SIDE
		// (Cloudflare edge) fetch of the UPSTREAM api.deezer.com URL. apiFetch is the CLIENT
		// seam — it prepends the /api base and must not run edge-side. Bounded retry + the
		// caller's native AbortSignal.timeout (T-wv8-04, 429/5xx backoff is free).
		const res = await fetchWithRetry(deezerSearchUrl(q, limit, kind), { signal }, retries);
		if (!res.ok) return null;
		const data = (await res.json()) as unknown;
		return reshapeDeezerSearch(kind === 'album' ? albumRowsAsHits(data) : data, limit, prefer);
	} catch {
		// Non-ok / abort / timeout / malformed JSON / network failure → fault sentinel (null).
		return null;
	}
}
