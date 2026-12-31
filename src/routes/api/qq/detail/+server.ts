// GET /api/qq/detail?mid=<song mid> → names, album art, length and lyrics; never a play url.
// 404 = QQ has no such song, a marked 429 = QQ refuses our IP for now, 503 = the upstream failed.
import type { RequestHandler } from './$types';
import { corsPreflight } from '$lib/proxy/http';
import { cachedStatusJson } from '$lib/proxy/edge-cache';
import { fetchQqDetail } from '$lib/proxy/qq';
import { throttledResponse } from '$lib/proxy/upstream-throttle';

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const res = await cachedStatusJson({
		origin,
		url,
		ttl: 600,
		fetchUpstream: async () => {
			const r = await fetchQqDetail(url.searchParams.get('mid') ?? '');
			if (r.kind === 'ok') return { status: 200, body: r.detail };
			return { status: { unknown: 404, limited: 429, fail: 503 }[r.kind], body: { error: r.kind } };
		}
	});
	return res.status === 429 ? throttledResponse(origin, 30) : res;
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
