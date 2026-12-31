// Deezer artist-info edge proxy (Phase 17, ENRICH-04 / D-16). A near-exact clone of
// related/+server.ts — the proven two-call own-origin proxy (search-by-name → fetch-by-id),
// edge Cache API, corsHeaders + OPTIONS, never-throws (empty shape on miss).
//
// Two upstream calls:
//   1. search/artist?q=<name>&limit=N → BEST hit's artist.id (pickBestArtistId, not data[0])
//   2. artist/{id}                    → { picture_xl, nb_fan, nb_album } (live-verified shapes)
//
// Output is a null-safe reshape to { picture, fans, albums }. NO secret, NO env read (Deezer
// public API, same posture as /api/deezer/search + /api/deezer/related). The client NEVER calls
// api.deezer.com directly (CORS + no-key posture); it always goes through this proxy.
//
// Security (V5 / T-17-11): `encodeURIComponent` the user-influenced name; the upstream host is a
// fixed constant (never user-supplied). T-17-13: cache ONLY a successful reshape with a bounded
// TTL — a hard miss returns the empty shape WITHOUT a long TTL (a transient upstream failure
// pinned 24h is worse UX). T-17-10: every upstream field is optional + null-safe.
import { ensureFoldReady } from '$lib/services/zh-convert';
import type { RequestHandler } from './$types';
import { fetchWithRetry, corsHeaders, jsonResponse, corsPreflight } from '$lib/proxy/http';
import { edgeCache } from '$lib/proxy/edge-cache';
import { pickBestArtistId, DEEZER_ARTIST_SEARCH_LIMIT } from '$lib/proxy/deezer-pick';

const DEEZER_ARTIST_SEARCH = 'https://api.deezer.com/search/artist';
const DEEZER_ARTIST_BYID = 'https://api.deezer.com/artist';

// Artist data changes rarely → cache 24h on success (D-16: long TTL).
const TTL = 86400;

// edgeCache() shared from $lib/proxy/edge-cache (quick-260713-mqv).

/** Client-facing reshape (mirrors DeezerArtistInfo in deezer.ts). */
interface ArtistResult {
	/** Deezer id and the profile's own name (artist-about.ts). Absent on a miss. */
	id?: number;
	name?: string;
	picture: string | null;
	fans: number | null;
	albums: number | null;
}

const EMPTY: ArtistResult = { picture: null, fans: null, albums: null };

// Shared JSON responder (src/lib/proxy/http.ts).
const jsonResult = (body: unknown, origin: string | null, ttl?: number): Response =>
	jsonResponse(body, origin, { ttl });

// Upstream shapes — we only read the fields we need; all optional (untrusted JSON, T-17-10).
interface DzArtistHit {
	id?: number;
	name?: string;
	/** Popularity, read by pickBestArtistId to skip namesake shell profiles. */
	nb_fan?: number;
}
interface DzSearchResp {
	data?: DzArtistHit[];
}
interface DzArtist {
	id?: number;
	name?: string;
	picture_xl?: string;
	nb_fan?: number;
	nb_album?: number;
	radio?: boolean;
}

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const name = (url.searchParams.get('name') ?? url.searchParams.get('artist') ?? '').trim();
	// quick-261010-exact: the caller's known name variants for this artist (MusicBrainz identity,
	// repeated `alias` params). They widen pickBestArtistId's "exact" set so a romanized Deezer
	// profile ("Keung To", 128 fans, real photo) can beat an exact-spelled CJK impostor profile
	// ("姜濤", 13 fans, Gin Lee's picture). The full URL (aliases included) is the edge-cache key,
	// so aliased lookups never read the pre-fix unaliased entry.
	const aliases = url.searchParams
		.getAll('alias')
		.map((a) => a.trim())
		.filter(Boolean);
	if (!name) return jsonResult(EMPTY, origin); // empty shape, no long cache

	// Cache key = own-origin request (T-wv8-06 — never the upstream URL).
	const cache = edgeCache();
	const cacheReq = new Request(url.toString());
	if (cache) {
		const hit = await cache.match(cacheReq);
		const cached = hit ? ((await hit.json()) as ArtistResult) : null;
		// An entry without an id was stored before the id was: look it up again.
		if (cached?.id) {
			return jsonResult(
				{
					id: cached.id,
					name: cached.name,
					picture: cached.picture ?? null,
					fans: cached.fans ?? null,
					albums: cached.albums ?? null
				},
				origin,
				TTL
			);
		}
	}

	try {
		// 1. Resolve artist NAME → artist.id via search/artist (V5: encodeURIComponent guards SSRF).
		// debug/upnext-diverse-fallback-kuwo-dead: ask for SEVERAL hits and pick by exact-name +
		// fan count. Deezer's artist search does not rank by popularity, so `limit=1` picked an
		// empty namesake shell — q=Coldplay returned id 316813311 (91 fans, blank picture hash)
		// instead of id 892 (18,367,520), which is exactly what the artist page was rendering.
		const searchUrl = `${DEEZER_ARTIST_SEARCH}?q=${encodeURIComponent(name)}&limit=${DEEZER_ARTIST_SEARCH_LIMIT}`;
		const searchRes = await fetchWithRetry(searchUrl, { signal: AbortSignal.timeout(8000) }, 2);
		await ensureFoldReady(); // conv-668: the compare below folds script, never cold
		const id = pickBestArtistId(((await searchRes.json()) as DzSearchResp)?.data ?? [], name, aliases);
		// Miss → empty shape, do NOT long-cache (T-17-13: negative TTL is worse UX).
		if (id === null) return jsonResult(EMPTY, origin);

		// 2. Fetch artist by id and reshape (T-17-10: every field optional + null-safe).
		const byIdUrl = `${DEEZER_ARTIST_BYID}/${encodeURIComponent(String(id))}`;
		const byIdRes = await fetchWithRetry(byIdUrl, { signal: AbortSignal.timeout(8000) }, 2);
		// WR-04 / T-17-13: a non-ok by-id response is a transient failure — empty shape, NO cache.
		if (!byIdRes.ok) return jsonResult(EMPTY, origin);
		const dz = (await byIdRes.json()) as DzArtist;
		// WR-04 / T-17-13: Deezer signals quota/rate-limit as HTTP 200 with an `{"error":{…}}`
		// body — it parses fine and every field coalesces to null. A real entity always carries
		// an id; without one this is NOT a successful reshape → empty shape, NO cache, no TTL.
		if (dz?.id == null) return jsonResult(EMPTY, origin);
		const out: ArtistResult = {
			id: dz.id,
			name: dz.name,
			picture: dz?.picture_xl ?? null,
			fans: dz?.nb_fan ?? null,
			albums: dz?.nb_album ?? null
		};
		// Cache ONLY a successful reshape (T-17-13/T-17-14).
		if (cache) {
			const cached = new Response(JSON.stringify(out satisfies ArtistResult), {
				status: 200,
				headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${TTL}` }
			});
			await cache.put(cacheReq, cached);
		}
		return jsonResult(out, origin, TTL);
	} catch {
		return jsonResult(EMPTY, origin); // never throws → caller leaves section absent (D-14)
	}
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
