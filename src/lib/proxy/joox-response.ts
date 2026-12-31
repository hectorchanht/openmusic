// The HTTP answer of both /api/joox routes: 200 cached at the edge, 404 = no such song, a marked 429 =
// the upstream throttles us, 503 = no upstream answered. Never a 500, never an outage shown as no results.
import { cachedStatusJson } from './edge-cache';
import type { JooxResult } from './joox';
import { DEFAULT_BACKOFF_S, throttledResponse } from './upstream-throttle';

export async function jooxResponse(url: URL, request: Request, ttl: number, ask: () => Promise<JooxResult>): Promise<Response> {
	const origin = request.headers.get('origin');
	const res = await cachedStatusJson({
		origin,
		url,
		ttl,
		fetchUpstream: async () => {
			const r = await ask();
			if (r.kind === 'ok') return { status: 200, body: r.body };
			return { status: { unknown: 404, limited: 429, fail: 503 }[r.kind], body: { error: r.kind } };
		}
	});
	return res.status === 429 ? throttledResponse(origin, DEFAULT_BACKOFF_S) : res;
}
