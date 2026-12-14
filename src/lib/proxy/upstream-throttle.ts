// Upstream rate-limit backoff for the /api/[source]/[...path] catch-all
// (openmusic-gdnetease-cf-edge-429, 2026-12-14).
//
// WHY: music-api.gdstudio.xyz sits behind its own Cloudflare zone, whose rate-limit rule answers
// 429 `error code: 1015` to Cloudflare Worker egress. Worker subrequests leave from SHARED
// Cloudflare IPs, so the bucket is always hot from other tenants' traffic — the same request from a
// home IP is 200 (probed 2026-12-14: Mac 6/6 200, via our worker 5/6 429; the 429 carried OUR CORS
// headers, so it was the upstream status mirrored by the passthrough, not a rule on openmusic.lol).
//
// What the edge does about it (none of it can make gdstudio stop throttling us):
//   1. never retry a 429 (fetchWithRetry used to retry it twice — 3 hits per request);
//   2. after one 429, answer that source's requests at the edge for `Retry-After` seconds
//      (isolate-local — each isolate learns once, then stops adding to the hot bucket);
//   3. mark the answer with THROTTLE_HEADER so the client treats it as "skip to the next source"
//      instead of feeding the apiFetch circuit breaker (it is a real answer, not an outage).
// Edge caching of 200 answers (fewer upstream hits at all) lives in the route via ProxyAdapter.cacheTtl.
//
// PURE (no runtime/Svelte deps): the client imports THROTTLE_HEADER from here (api-base.ts).
import { corsHeaders } from './http';

/** Response header set on a 429 that means "upstream throttles us — try another source". */
export const THROTTLE_HEADER = 'x-openmusic-throttled';

/** Backoff when the upstream sends no usable Retry-After. */
export const DEFAULT_BACKOFF_S = 30;
/** Cap so a hostile/garbled Retry-After can never park a source for long. */
export const MAX_BACKOFF_S = 300;

/** Parse Retry-After (delta-seconds only; an HTTP-date falls back to the default). */
export function retryAfterSeconds(raw: string | null): number {
	const n = raw && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
	if (!Number.isFinite(n) || n <= 0) return DEFAULT_BACKOFF_S;
	return Math.min(n, MAX_BACKOFF_S);
}

export interface ThrottleGate {
	/** Seconds left on `key`'s backoff, 0 when clear. */
	remaining(key: string): number;
	/** Start (or extend) `key`'s backoff for `seconds`. */
	trip(key: string, seconds: number): void;
	/** TEST-ONLY: clear every key. */
	reset(): void;
}

export function createThrottleGate(now: () => number = Date.now): ThrottleGate {
	const until = new Map<string, number>();
	return {
		remaining(key) {
			const t = until.get(key);
			if (t === undefined) return 0;
			const left = t - now();
			if (left <= 0) {
				until.delete(key);
				return 0;
			}
			return Math.ceil(left / 1000);
		},
		trip(key, seconds) {
			const t = now() + seconds * 1000;
			if ((until.get(key) ?? 0) < t) until.set(key, t);
		},
		reset() {
			until.clear();
		}
	};
}

/** Isolate-scoped gate the catch-all consults, keyed by source id. */
export const upstreamThrottle = createThrottleGate();

/** The documented skip answer: 429 + Retry-After + THROTTLE_HEADER, CORS-scoped, exposed to the WebView. */
export function throttledResponse(origin: string | null, retryAfter: number): Response {
	return new Response('upstream rate-limited', {
		status: 429,
		headers: {
			...corsHeaders(origin),
			'content-type': 'text/plain',
			'retry-after': String(retryAfter),
			[THROTTLE_HEADER]: '1',
			'cache-control': 'no-store',
			'access-control-expose-headers': `Retry-After, ${THROTTLE_HEADER}`
		}
	});
}
