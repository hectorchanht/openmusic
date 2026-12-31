// Shared Cloudflare edge-cache accessor for the /api/* proxy routes (quick-260713-mqv).
//
import { jsonResponse } from './http';
// Consolidates the EdgeCache/EdgeCacheStorage narrowing + the `edgeCache()` accessor that was
// copy-pasted across 11 proxy routes (a CLAUDE.md Anti-Pattern: cache-write duplication). This
// is a pure no-behavior-change extraction — every consumer's caching behavior, TTLs, CORS
// re-application and cache-key construction stay exactly as they were.
//
// The Cloudflare Cache API extends the standard CacheStorage with a `default` cache
// (caches.default). The DOM lib's CacheStorage (pulled in by SvelteKit's generated tsconfig)
// does NOT declare `default` and shadows @cloudflare/workers-types' global, so we narrow
// through a minimal local interface for the subset we use. Absent in the dev runtime
// (`vite dev`) — guarded with `typeof caches` before use.
export interface EdgeCache {
	match(request: Request): Promise<Response | undefined>;
	put(request: Request, response: Response): Promise<void>;
	/**
	 * 31-D-09: drop one entry. The bust is PoP-LOCAL — `cache.delete` purges only the data center
	 * this Worker instance ran in, so this is repair-on-encounter, never a global purge. A proper
	 * interface member (never a cast at the call site); do NOT reach for @cloudflare/workers-types'
	 * CacheStorage instead — the DOM lib shadows it, which is the whole reason this narrowing
	 * interface exists.
	 */
	delete(request: Request): Promise<boolean>;
}
interface EdgeCacheStorage {
	default?: EdgeCache;
}

/**
 * The Cloudflare `caches.default` edge cache, or `null` under a runtime without the Cache API
 * (`vite dev`) so local dev still hits live upstream. Every /api/* route reads through this so
 * there is exactly ONE `typeof caches` guard in the repo (quick-260713-mqv).
 */
export function edgeCache(): EdgeCache | null {
	if (typeof caches === 'undefined') return null;
	return (caches as unknown as EdgeCacheStorage).default ?? null;
}

/**
 * Build the OWN-ORIGIN cache key for a request. The cache key MUST be the own-origin URL, NEVER
 * the secret-bearing upstream URL (a LASTFM_KEY / JOOX-token upstream URL must never leak into a
 * cache key — T-09-05 / T-2os-02 / T-wv8-06). Centralizing this documents the invariant in one
 * place (quick-260713-mqv).
 */
export function ownOriginCacheKey(url: URL | string): Request {
	return new Request(url.toString());
}

/**
 * quick-261020-batch2: the shared edge-cache + upstream + passthrough flow, collapsing the
 * verbatim GET skeleton (~28 lines) copy-pasted across 7 search routes — and the 8-line
 * cache-read idiom shared by 33 routes. (kuwo, deezer and ytmusic search keep bespoke flows:
 * conditional cache-put / CORS-free entries / partial-merge rules — deliberately not collapsed.) Flow, unchanged from every call site:
 *   cache match (own-origin key, never the secret-bearing upstream URL) → hit ? passthrough
 *   : fetchUpstream() → cache put (`Cache-Control: public, max-age=<ttl>`) → passthrough.
 * An upstream error returns `empty` with NO cache write (so the next retry can succeed) and NO
 * Cache-Control header — byte-identical to every route's bare `jsonPassthrough(empty, origin)`.
 *
 * `fetchUpstream` is the route's own fetch — usually fetchWithRetry, but bilibili's WBI-signed
 * helper lives here too. Route-specific guards (empty-query early return, env checks, pagination
 * clamps) stay in the route; only the cache→upstream→put→passthrough spine moves here.
 */
export async function cachedUpstreamJson(opts: {
	origin: string | null;
	url: URL;
	ttl: number;
	empty: unknown;
	fetchUpstream: () => Promise<unknown>;
}): Promise<Response> {
	const { origin, url, ttl, empty, fetchUpstream } = opts;
	const cache = edgeCache();
	const cacheReq = ownOriginCacheKey(url);
	if (cache) {
		const hit = await cache.match(cacheReq);
		if (hit) return jsonResponse(await hit.json(), origin, { ttl });
	}
	try {
		const body = await fetchUpstream();
		if (cache) {
			await cache.put(
				cacheReq,
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` }
				})
			);
		}
		return jsonResponse(body, origin, { ttl });
	} catch {
		return jsonResponse(empty, origin);
	}
}

/**
 * An edge-cached JSON answer that keeps the upstream's failure visible: only a 200 is stored, any
 * other status goes out uncached. Use it where an outage must not look like "no results"
 * (cachedUpstreamJson above hides one behind `empty` on purpose).
 */
export async function cachedStatusJson(opts: {
	origin: string | null;
	url: URL;
	ttl: number;
	fetchUpstream: () => Promise<{ status: number; body: unknown }>;
}): Promise<Response> {
	const { origin, url, ttl, fetchUpstream } = opts;
	const cache = edgeCache();
	const cacheReq = ownOriginCacheKey(url);
	const hit = await cache?.match(cacheReq);
	if (hit) return jsonResponse(await hit.json(), origin, { ttl });
	const { status, body } = await fetchUpstream();
	if (status !== 200) return jsonResponse(body, origin, { status, cacheControl: 'no-store' });
	await cache?.put(
		cacheReq,
		new Response(JSON.stringify(body), {
			headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` }
		})
	);
	return jsonResponse(body, origin, { ttl });
}
