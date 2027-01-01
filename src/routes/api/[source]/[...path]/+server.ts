// Same-origin metadata proxy (DATA-02).
//
// One catch-all route fronts all three catch-all sources (netease/qq/joox). It validates
// params.source against the PROXIES registry (404 unknown — threat T-01-01 / Security V5), builds the real
// upstream URL via the per-source ProxyAdapter (JOOX injects its token from
// platform.env here, never on the client — T-01-04), fetches with a head deadline +
// bounded retry, and forwards the upstream body with CORS scoped to the own origin
// (never `*` — T-01-02).
//
// CACHING (quick-260704-2os, CONCERNS perf #1): the `search` segment now edge-caches
// 200-OK responses in caches.default (short 300s TTL, keyed by the OWN-ORIGIN request,
// CORS re-applied per request on a hit — WR-01). `url`/`detail`/`lrc` remain the
// UNCHANGED streaming passthrough (no cache read/write) so no expiring playable-audio
// or lyric URL is ever frozen (the stale-URL bug class — T-2os-03).
//
// HEAD (quick-261001-0hr) is answered EXPLICITLY, never via SvelteKit's GET fallback: that fallback
// ran GET, which started streaming the whole audio body before any header left, so download-probe's
// HEAD-first size probe timed out at 8 s on every netease donor lookup (quick-260930-x3q deferred
// item 1). HEAD shares GET's validation through resolveUpstream so the two verbs cannot drift.
import type { RequestEvent, RequestHandler } from './$types';
import { PROXIES } from '$lib/proxy/proxy-registry';
import { fetchWithHeadDeadline, corsHeaders, isPage, jsonResponse, upstreamHead, RETRYABLE_STATUS_NO_429 } from '$lib/proxy/http';
import { upstreamThrottle, throttledResponse, retryAfterSeconds } from '$lib/proxy/upstream-throttle';
import { edgeCache } from '$lib/proxy/edge-cache';
import type { Env, ProxyAdapter } from '$lib/proxy/proxy-types';
import type { SourceId } from '$lib/sources/types';

// Search results are volatile (unlike Deezer cover art at 86400s), so a SHORT TTL keeps
// results reasonably fresh AND means any briefly-bad cache entry self-heals within minutes;
// 300s still absorbs the keystroke-hot burst + repeat-search traffic that is the bulk of the
// win. This is intentionally NOT the 86400 the Deezer cover route uses.
const SEARCH_TTL = 300;
// quick-261020-speed: DETAIL_TTL for edge-cached detail responses. 600s (10 min) is shorter
// than typical audio-URL expiry (hours), so a cached detail's URL is almost always still
// playable. If it IS stale, the app's dead-URL reporting + fallback re-resolves transparently.
// This makes replaying a song (repeat, skip-back, prefetch-then-play) instant.
const DETAIL_TTL = 600;

function isKnownSource(source: string): source is SourceId {
	return Object.prototype.hasOwnProperty.call(PROXIES, source);
}

// edgeCache() (caches.default narrowing + `typeof caches` dev guard) is shared from
// $lib/proxy/edge-cache (quick-260713-mqv). Cache key stays the own-origin Request below.

// Module-private (NOT exported — a +server.ts may only export verbs; a stray export 500s at request
// time): the shared GET/HEAD prologue. Returns the upstream URL, or the error Response to send.
function resolveUpstream({
	params,
	url,
	platform,
	request
}: RequestEvent): { upstream: string; origin: string | null; proxy: ProxyAdapter } | Response {
	const origin = request.headers.get('origin');

	if (!isKnownSource(params.source)) {
		return new Response('unknown source', { status: 404, headers: corsHeaders(origin) });
	}
	const proxy = PROXIES[params.source];
	// Sources with DEDICATED routes (e.g. fivesing) are absent from PROXIES — the catch-all
	// shouldn't match them anyway, but defend in depth (hvu).
	if (!proxy) {
		return new Response('source not served by catch-all', { status: 404, headers: corsHeaders(origin) });
	}

	// platform?.env is the verified Cloudflare-adapter path for bindings/secrets.
	const env = platform?.env as Env | undefined;

	try {
		return { upstream: proxy.buildUrl(params.path ?? '', url.searchParams, env), origin, proxy };
	} catch (err) {
		return new Response(`bad request: ${err instanceof Error ? err.message : 'invalid path'}`, {
			status: 400,
			headers: corsHeaders(origin)
		});
	}
}

export const GET: RequestHandler = async (event) => {
	const { params, url } = event;
	const resolved = resolveUpstream(event);
	if (resolved instanceof Response) return resolved;
	const { upstream, origin, proxy } = resolved;

	// Normalize the path exactly as the adapters do so the route agrees with them on what
	// "search" is. `search` AND `detail` are cacheable (quick-261020-speed): search at 300s,
	// detail at 600s (shorter than URL expiry; stale URLs self-heal via dead-URL reporting).
	// `url`/`lrc` (and anything else) always take the passthrough — `url` is the raw audio
	// redirect/stream, never safe to edge-cache.
	const type = (params.path || 'search').replace(/^\/+|\/+$/g, '');
	// openmusic-gdnetease-cf-edge-429: an adapter may own its cache policy (ProxyAdapter.cacheTtl —
	// gdnetease caches its small-JSON url/lrc legs to spare a rate-limited upstream). Absent → the
	// default rule above, unchanged for netease/qq/kuwo/joox.
	const ownTtl = proxy.cacheTtl ? proxy.cacheTtl(type) : undefined;
	const cacheable = ownTtl !== undefined ? ownTtl !== null : type === 'search' || type === 'detail';
	const ttl = ownTtl ?? (type === 'detail' ? DETAIL_TTL : SEARCH_TTL);

	// Cache key = the OWN-ORIGIN request (NEVER the upstream URL as key — T-2os-02 / T-wv8-06
	// parity; the JOOX-token-bearing upstream URL must never leak into a cache key). Guarded for
	// the dev runtime (`vite dev` has no Cache API) so local dev still hits live upstream.
	const cache = cacheable ? edgeCache() : null;
	const cacheReq = cacheable ? new Request(url.toString()) : null;

	if (cache && cacheReq) {
		const hit = await cache.match(cacheReq);
		if (hit) {
			// The stored entry is CORS-FREE — re-apply corsHeaders(origin) for THIS request so a
			// cross-origin (preview vs prod) hit never receives a prior requester's
			// Access-Control-Allow-Origin (WR-01). Content-type is stored on the cached Response.
			const body = await hit.text();
			return new Response(body, {
				status: 200,
				headers: {
					...corsHeaders(origin),
					'content-type': hit.headers.get('content-type') ?? 'application/json',
					'Cache-Control': `public, max-age=${ttl}`
				}
			});
		}
	}

	// openmusic-gdnetease-cf-edge-429: the upstream rate-limited this source recently — answer the
	// documented skip (429 + THROTTLE_HEADER) at the edge instead of adding to its hot bucket. Sits
	// AFTER the cache read so a cached answer is still served while throttled.
	const backoff = upstreamThrottle.remaining(params.source);
	if (backoff > 0) return throttledResponse(origin, backoff);

	// quick-260930-x3q: 8 s covers the headers only for a media body (netease /url audio streams
	// for longer than that); JSON bodies keep the whole-response 8 s bound.
	// openmusic-gdnetease-cf-edge-429: 5xx still retried; a 429 is NOT (a retry 150 ms later only
	// re-hits the full bucket — it used to cost gdstudio 3 hits per throttled request).
	let res: Response;
	try {
		res = await fetchWithHeadDeadline(upstream, 8000, 2, RETRYABLE_STATUS_NO_429);
	} catch {
		// A dead or hanging upstream used to surface as our own 500. Not 502/504: Cloudflare swaps those bodies.
		return jsonResponse({ error: 'upstream unavailable' }, origin, { status: 503, cacheControl: 'no-store' });
	}

	if (res.status === 429) {
		// gdstudio's zone answers CF error 1015 to Worker egress (shared IPs). Trip the per-source
		// backoff and send the marked skip so the client walks to the next source without counting
		// it against the apiFetch circuit breaker.
		void res.body?.cancel().catch(() => {});
		const wait = retryAfterSeconds(res.headers.get('retry-after'));
		upstreamThrottle.trip(params.source, wait);
		return throttledResponse(origin, wait);
	}

	// 404, like /api/stream-url: the upstream has no file for this song, which is not an outage.
	if (res.ok && proxy.streamsAudio?.(type) && isPage(res.headers.get('content-type'))) {
		void res.body?.cancel().catch(() => {});
		return jsonResponse({ error: 'unavailable' }, origin, { status: 404, cacheControl: 'no-store' });
	}

	if (cacheable && res.status === 200 && cache && cacheReq) {
		// Search/detail bodies are small JSON — buffer once, use the same buffer for both the cache
		// put and the response (a Response body is single-use). NEVER cache non-200 (T-2os-04).
		const buf = await res.arrayBuffer();
		const contentType = res.headers.get('content-type') ?? 'application/json';
		// Store a CORS-FREE copy (origin re-applied per request on a hit — WR-01).
		await cache.put(
			cacheReq,
			new Response(buf, {
				status: 200,
				headers: { 'content-type': contentType, 'Cache-Control': `public, max-age=${ttl}` }
			})
		);
		return new Response(buf, {
			status: 200,
			headers: {
				...corsHeaders(origin),
				'content-type': contentType,
				// quick-261024-sets: this used to hard-code SEARCH_TTL even for detail — the
				// response must carry THIS type's ttl (detail = DETAIL_TTL), like the stored
				// copy above and the hit path both already do.
				'Cache-Control': `public, max-age=${ttl}`
			}
		});
	}

	// Passthrough: forward body unchanged; add only CORS + content-type. This is the path
	// url/detail/lrc always take (and search on a non-200 or no-cache runtime), preserving
	// audio-URL freshness and lyric streaming — no Cache-Control header here (matches today).
	return new Response(res.body, {
		status: res.status,
		headers: {
			...corsHeaders(origin),
			'content-type': res.headers.get('content-type') ?? 'application/json'
		}
	});
};

// HEAD — size/type only, body ALWAYS null; the upstream body is never pulled (upstreamHead).
// Expose-Headers matters for the Capacitor WebView (https://localhost → openmusic.lol is
// cross-origin, and Content-Length / Accept-Ranges are not readable there otherwise).
export const HEAD: RequestHandler = async (event) => {
	const resolved = resolveUpstream(event);
	if (resolved instanceof Response) return new Response(null, { status: resolved.status, headers: resolved.headers });
	const { upstream, origin, proxy } = resolved;
	try {
		const r = await upstreamHead(upstream, 8000);
		const type = (event.params.path ?? '').replace(/^\/+|\/+$/g, '');
		if (proxy.streamsAudio?.(type) && isPage(r.headers['content-type'])) {
			return new Response(null, { status: 404, headers: corsHeaders(origin) });
		}
		return new Response(null, {
			status: r.status,
			headers: {
				...corsHeaders(origin),
				...r.headers,
				'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Accept-Ranges'
			}
		});
	} catch {
		// Upstream timeout / network failure — a gateway timeout, still CORS-scoped.
		return new Response(null, { status: 504, headers: corsHeaders(origin) });
	}
};

// CORS preflight — scoped to the own origin via corsHeaders (never `*`).
export const OPTIONS: RequestHandler = ({ request }) => {
	return new Response(null, { status: 204, headers: corsHeaders(request.headers.get('origin')) });
};
