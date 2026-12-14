// Deezer chart edge proxy (home top-hits + top-artists SOURCE).
//
// WHY: Last.fm chart items arrive WITHOUT cover URLs, forcing a per-tile cover backfill
// (dozens of fetches) that mostly failed at runtime. Deezer's /chart returns top tracks WITH
// `album.cover_*` and top artists WITH `picture_*` embedded — so ONE request yields a fully
// covered shelf and the backfill becomes a rare backup, not the norm (user directive).
//
// Mirrors the /api/deezer/search posture VERBATIM: own-origin CORS, OPTIONS 204 preflight,
// caches.default edge cache keyed by the OWN-ORIGIN Request, fetchWithRetry + AbortSignal.timeout,
// a safeImageUrl host allow-list (https + *.dzcdn.net). Carries NO secret — Deezer's public
// /chart needs no key, so there is NO platform.env read.
//
// Deezer /chart shape (only the fields read; all optional — untrusted JSON):
//   { tracks: { data: [ { title, artist: { name, picture_* }, album: { cover_* } } ] },
//     artists: { data: [ { name, picture_xl, picture_big } ] } }
//
// 39-D-16: `?genre={id}` (allowlisted against DEEZER_GENRE_IDS) reads Deezer's genre chart
// `/chart/{id}/tracks?limit=50` instead — shape `{ data: DzTrack[] }` — and answers
// `{ tracks, artists: [] }` through the SAME reshape + image allowlist. An unknown or
// non-numeric genre is ignored and falls through to today's `/chart` call.
import type { RequestHandler } from './$types';
import { fetchWithRetry, jsonResponse, corsPreflight } from '$lib/proxy/http';
import { edgeCache } from '$lib/proxy/edge-cache';
import { safeImageUrl as checkImageUrl, DEEZER_IMAGE_HOSTS } from '$lib/proxy/safe-image-url';
import { DEEZER_GENRE_IDS } from '$lib/services/home-layout';

const DEEZER_CHART = 'https://api.deezer.com/chart';
// Charts shift slowly; an hour keeps re-browsing well under Deezer's ~50 req/5s rate cap.
const TTL = 3600;

/** A discovery track/artist item carrying its cover natively (parity with lastfm.ts shapes). */
export interface DeezerChartItem {
	artist: string;
	title: string;
	image: string | null;
	mbid: null;
}
export interface DeezerChartArtist {
	name: string;
	image: string | null;
	mbid: null;
	/** quick-261214-fans: Deezer nb_fan when the chart payload carries it (Fans chart). */
	fans: number | null;
}
export interface DeezerChart {
	tracks: DeezerChartItem[];
	artists: DeezerChartArtist[];
}

// edgeCache() shared from $lib/proxy/edge-cache (quick-260713-mqv).

/** Bind this route's allowlist once; the guard itself is shared (src/lib/proxy/safe-image-url.ts). */
const safeImageUrl = (raw: string | null | undefined) => checkImageUrl(raw, DEEZER_IMAGE_HOSTS);

interface DzAlbum {
	cover_xl?: string;
	cover_big?: string;
	cover_medium?: string;
}
interface DzArtist {
	name?: string;
	picture_xl?: string;
	picture_big?: string;
	nb_fan?: number;
}
interface DzTrack {
	title?: string;
	artist?: DzArtist;
	album?: DzAlbum;
}
interface DeezerChartResponse {
	tracks?: { data?: DzTrack[] };
	artists?: { data?: DzArtist[] };
}
/** `/chart/{id}/tracks` — a bare track list, no artists block (39-D-16). */
interface DeezerGenreResponse {
	data?: DzTrack[];
}

/** Reshape the Deezer /chart envelope into covered track + artist items (empty arrays on miss). */
function reshapeChart(data: DeezerChartResponse, limit: number): DeezerChart {
	const tracks: DeezerChartItem[] = (data?.tracks?.data ?? [])
		.slice(0, limit)
		.map((t) => ({
			artist: (t.artist?.name ?? '').trim(),
			title: (t.title ?? '').trim(),
			// psi-home-163mb-payload-lcp: `cover_big` (500px, ~72 KB) first, not `cover_xl` (1000px,
			// ~208 KB) — a chart tile is ≤130 css px and the same URL seeds the now-playing hero, where
			// 500px matches the KKBOX (500) / kuwo (600) / Apple (600) tiers it sits beside. ~150 xl
			// covers were ~18 MB of a cold home load. The `d:` share token is size-independent.
			image: safeImageUrl(t.album?.cover_big ?? t.album?.cover_xl ?? t.album?.cover_medium),
			mbid: null as null
		}))
		.filter((t) => t.artist && t.title);
	const artists: DeezerChartArtist[] = (data?.artists?.data ?? [])
		.slice(0, limit)
		.map((a) => ({
			name: (a.name ?? '').trim(),
			image: safeImageUrl(a.picture_big ?? a.picture_xl),
			mbid: null as null,
			fans: typeof a.nb_fan === 'number' && Number.isFinite(a.nb_fan) ? a.nb_fan : null
		}))
		.filter((a) => a.name);
	return { tracks, artists };
}

// Shared JSON responder (src/lib/proxy/http.ts).
const jsonResult = (body: unknown, origin: string | null, ttl?: number): Response =>
	jsonResponse(body, origin, { ttl });

const EMPTY: DeezerChart = { tracks: [], artists: [] };

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const limitRaw = Number(url.searchParams.get('limit') ?? '18');
	const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.trunc(limitRaw)), 100) : 18;
	// 39-D-16 / T-39-16: allowlist gate — only a known Deezer genre id reaches the upstream URL.
	const genreRaw = Number(url.searchParams.get('genre'));
	const genre = DEEZER_GENRE_IDS.includes(genreRaw) ? genreRaw : null;

	const cache = edgeCache();
	const cacheReq = new Request(url.toString());
	if (cache) {
		const hit = await cache.match(cacheReq);
		if (hit) {
			const cached = (await hit.json()) as DeezerChart;
			return jsonResult(
				{ tracks: cached.tracks ?? [], artists: cached.artists ?? [] },
				origin,
				TTL
			);
		}
	}

	try {
		// The only pass-through is the allowlisted numeric genre id (39-D-16); the upstream limit is
		// the literal 50 and `limit` is applied in reshape. No user string reaches the URL.
		// Bounded retry + native timeout.
		const upstream =
			genre !== null ? `https://api.deezer.com/chart/${genre}/tracks?limit=50` : DEEZER_CHART;
		const res = await fetchWithRetry(upstream, { signal: AbortSignal.timeout(8000) }, 2);
		let result: DeezerChart;
		if (genre !== null) {
			// Feed the genre list through the ONE reshape so the ONE safeImageUrl binding serves both.
			const body = (await res.json()) as DeezerGenreResponse;
			result = { tracks: reshapeChart({ tracks: { data: body?.data } }, limit).tracks, artists: [] };
		} else {
			result = reshapeChart((await res.json()) as DeezerChartResponse, limit);
		}
		if (cache) {
			const cached = new Response(JSON.stringify(result satisfies DeezerChart), {
				status: 200,
				headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${TTL}` }
			});
			await cache.put(cacheReq, cached);
		}
		return jsonResult(result, origin, TTL);
	} catch {
		// Upstream error / malformed JSON → empty (caller falls back to Last.fm chart).
		return jsonResult(EMPTY, origin);
	}
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
