// PURE — no SW runtime, node-testable.
//
// This module is the node-Vitest-testable core of the service-worker fetch handler
// (OFFL-01). The service worker (src/service-worker.ts, Plan 03) merely WRAPS these
// helpers — exactly as the runes sleep-timer store wraps src/lib/services/sleep-timer.ts.
//
// The branchy, security-load-bearing bypass decision (what the SW must NEVER cache:
// live /api/* metadata, cross-origin audio CDN responses, 206 range streams, and any
// non-GET) lives HERE so it can be unit-tested in the node project with NO SW runtime.
// `shouldBypass` takes STRUCTURAL inputs (a plain `{ method, headers }`, not a real
// Request) and `selfOrigin` as an explicit string param — it does NOT read
// `location`/`self`, which are not node-testable; the SW wrapper passes `location.origin`.
//
// NO imports from `$app/environment`, `$service-worker`, or any runtime global.

/**
 * True when the SW must bypass its cache and let the request hit the network directly.
 * Order of the four bypass rules (T-24-01 mitigation — guarantees no stale-auth / cross-user
 * metadata leak / stale media is ever served from cache):
 *   1. non-GET method                       → never cache mutations
 *   2. cross-origin (`url.origin !== selfOrigin`) → covers ALL audio CDNs
 *   3. a `range` header is present          → 206 partial streams are never cacheable
 *   4. same-origin `/api/*` path            → live metadata is never cached
 * Otherwise (same-origin, GET, non-/api/, no range) → false (cacheable app-shell asset).
 */
export function shouldBypass(
	url: URL,
	request: { method: string; headers: Headers },
	selfOrigin: string
): boolean {
	if (request.method !== 'GET') return true;
	if (url.origin !== selfOrigin) return true;
	if (request.headers.has('range')) return true;
	if (url.pathname.startsWith('/api/')) return true;
	return false;
}

/**
 * The version-keyed cache name (T-24-02 mitigation). A new build ships a new `version`
 * hash → a new cache name → the activate handler (Plan 03) deletes every cache !== this
 * one, so a deploy rotates the cache and stale shells cannot poison the new build.
 */
export function cacheNameFor(version: string): string {
	return `cache-${version}`;
}

/**
 * quick-261213-offnav (Hector 2026-12-13, better offline usability): an offline
 * NAVIGATION (reload / deep link / PWA relaunch on /library, /search, a song page)
 * must land on the cached app shell, not the browser's offline error page. The SPA
 * router then renders the route from on-device data. Only document navigations —
 * never assets or API calls (those keep their bypass/cache rules above).
 */
export function isNavigationRequest(request: { mode?: string; destination?: string }): boolean {
	return request.mode === 'navigate' || request.destination === 'document';
}
export const SHELL_PATH = '/';

/**
 * quick-261213-cacheall (Hector 2026-12-13: "cache whatever possible, like every
 * action in menu"): menu actions land on artist/album/lyrics/related/comments pages
 * whose data comes from same-origin /api/* GETs. Those metadata responses are now
 * stale-while-revalidate cached in a RUNTIME cache that survives deploys, so every
 * page a menu can open reopens instantly and works offline with last-known data.
 * NEVER cached: auth/me (identity), diag/analytics (telemetry), resolve/stream-url
 * (signed, expiring stream URLs), voice, sponsored/boost (paid placement), and any
 * non-GET. Cover images (cross-origin, destination=image) are cache-first.
 */
const API_NEVER_CACHE = ['/api/auth', '/api/me', '/api/diag', '/api/analytics', '/api/resolve', '/api/stream-url', '/api/voice', '/api/sponsored', '/api/boost', '/api/cover-pick'];
export type ApiCachePolicy = 'swr' | 'bypass';
export function apiCachePolicy(url: URL, request: { method: string }, selfOrigin: string): ApiCachePolicy {
	if (request.method !== 'GET') return 'bypass';
	if (url.origin !== selfOrigin) return 'bypass';
	if (!url.pathname.startsWith('/api/')) return 'bypass';
	if (API_NEVER_CACHE.some((p) => url.pathname === p || url.pathname.startsWith(p + '/'))) return 'bypass';
	return 'swr';
}
export function isCoverImage(request: { method: string; destination?: string }): boolean {
	return request.method === 'GET' && request.destination === 'image';
}
export const RUNTIME_CACHE = 'openmusic-runtime-v1';
export const RUNTIME_CACHE_CAP = 400;
