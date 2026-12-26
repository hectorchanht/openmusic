// GET /api/genius?artist=&title= — the lyrics MEANING layer (openmusic-genius-annotations).
//
// Edge proxy over the OFFICIAL Genius API (api.genius.com), two calls:
//   1. GET /search?q=<artist title>         → pick the hit that IS this song (pickGeniusHit)
//   2. GET /referents?song_id=&text_format=plain → every annotated fragment + annotation body
// Genius deliberately does NOT serve full lyrics through the API and this route never asks for
// them; OpenMusic's own lyrics carry the text, fragments only align meanings onto its lines.
// No genius.com page is ever fetched (scraping is against Genius ToS).
//
// Token posture (same as LASTFM_KEY): GENIUS_ACCESS_TOKEN lives in platform.env, goes upstream
// ONLY as the Authorization header, never reaches the client, a log line or a cache key.
// Absent token is a SUPPORTED state → 200 { status: 'unconfigured', searchUrl }.
//
// Cache posture (Genius terms): the song MAPPING (artist+title → Genius song) is cached long
// (MAP_TTL); annotation BODIES short-TTL only (REF_TTL). Both keyed on own-origin URLs.
import { ensureFoldReady } from '$lib/services/zh-convert';
import type { RequestHandler } from './$types';
import { fetchWithRetry, corsHeaders, corsPreflight } from '$lib/proxy/http';
import { edgeCache } from '$lib/proxy/edge-cache';
import type { Env } from '$lib/proxy/proxy-types';
import {
	geniusSearchUrl,
	pickGeniusHit,
	reshapeReferents,
	type GeniusResult,
	type GeniusSearchResponse,
	type GeniusReferentsResponse,
	type GeniusSong
} from '$lib/services/genius';

const API = 'https://api.genius.com';
const MAP_TTL = 30 * 86400; // song mapping: long
const REF_TTL = 3600; // annotation bodies: short
const MAX_FIELD = 200;

function json(body: GeniusResult, origin: string | null, ttl?: number): Response {
	const headers: Record<string, string> = { ...corsHeaders(origin), 'content-type': 'application/json' };
	if (ttl != null) headers['Cache-Control'] = `public, max-age=${ttl}`;
	return new Response(JSON.stringify(body), { status: 200, headers });
}

async function cached<T>(key: string, ttl: number, load: () => Promise<T | undefined>): Promise<T | undefined> {
	const cache = edgeCache();
	const req = new Request(key);
	if (cache) {
		const hit = await cache.match(req);
		if (hit) return (await hit.json()) as T;
	}
	const val = await load();
	if (cache && val !== undefined) {
		await cache.put(req, new Response(JSON.stringify(val), { headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` } }));
	}
	return val;
}

export const GET: RequestHandler = async ({ url, platform, request }) => {
	const origin = request.headers.get('origin');
	const artist = (url.searchParams.get('artist') ?? '').trim().slice(0, MAX_FIELD);
	const title = (url.searchParams.get('title') ?? '').trim().slice(0, MAX_FIELD);
	const searchUrl = geniusSearchUrl(artist, title);
	if (!title) return json({ status: 'not-found', searchUrl }, origin);

	const token = (platform?.env as Env | undefined)?.GENIUS_ACCESS_TOKEN;
	if (!token) return json({ status: 'unconfigured', searchUrl }, origin);

	const auth = {
		headers: {
			Authorization: `Bearer ${token.trim()}`,
			Accept: 'application/json',
			'User-Agent': 'OpenMusic/1.0 (+https://openmusic.lol)'
		}
	};
	// quick-261213-geniusdiag: surface the upstream HTTP status (never the token) so a
	// bad paste (401) is distinguishable from Genius blocking the edge (403) in one probe.
	let upstream = 0;
	const base = `${url.origin}/api/genius/__cache`;
	try {
		// 1. mapping (long TTL). `null` = confidently no match — cached too, so a miss is cheap.
		const map = await cached<{ song: GeniusSong | null }>(
			`${base}/map?a=${encodeURIComponent(artist.toLowerCase())}&t=${encodeURIComponent(title.toLowerCase())}`,
			MAP_TTL,
			async () => {
				const q = encodeURIComponent(`${artist} ${title}`.trim());
				const res = await fetchWithRetry(`${API}/search?q=${q}`, { ...auth, signal: AbortSignal.timeout(8000) }, 1);
				if (!res.ok) { upstream = res.status; return undefined; } // not cached — next request retries
				await ensureFoldReady(); // conv-668: the compare below folds script, never cold
				return { song: pickGeniusHit((await res.json()) as GeniusSearchResponse, artist, title) };
			}
		);
		if (!map) return json({ status: 'error', searchUrl, upstream }, origin);
		if (!map.song) return json({ status: 'not-found', searchUrl }, origin, REF_TTL);
		const song = map.song;

		// 2. annotations (short TTL). quick-261213-geniusshow (Hector 2026-12-13: "make sure
		// genius content are really shown"): page through ALL referents — a heavily annotated
		// song carries far more than one 50-page, and page 1 alone silently hid the rest.
		// Cap 6 pages (300 referents); a later page failing returns what already landed
		// (partial meanings beat an error pane), page 1 failing stays a retryable error.
		const refs = await cached<{ referents: ReturnType<typeof reshapeReferents> }>(
			`${base}/ref?id=${song.id}`,
			REF_TTL,
			async () => {
				const all: ReturnType<typeof reshapeReferents> = [];
				for (let page = 1; page <= 6; page++) {
					const res = await fetchWithRetry(
						`${API}/referents?song_id=${song.id}&text_format=plain&per_page=50&page=${page}`,
						{ ...auth, signal: AbortSignal.timeout(8000) },
						1
					).catch(() => null);
					if (!res?.ok) { upstream = res?.status ?? 0; return page === 1 ? undefined : { referents: all }; }
					const body = (await res.json()) as GeniusReferentsResponse;
					all.push(...reshapeReferents(body));
					if ((body.response?.referents?.length ?? 0) < 50) break;
				}
				return { referents: all };
			}
		);
		if (!refs) return json({ status: 'error', searchUrl, upstream }, origin);
		return json({ status: 'ok', song, referents: refs.referents, searchUrl }, origin, REF_TTL);
	} catch {
		return json({ status: 'error', searchUrl }, origin);
	}
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
