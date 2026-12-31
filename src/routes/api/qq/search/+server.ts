// GET /api/qq/search?msg=<words>&limit=<n> → [{ song_mid, song_title, singer_name }]
// 503 when every upstream failed, so an outage never reads as "no results". Logic: $lib/proxy/qq.
import type { RequestHandler } from './$types';
import { corsPreflight } from '$lib/proxy/http';
import { cachedStatusJson } from '$lib/proxy/edge-cache';
import { searchQq } from '$lib/proxy/qq';

export const GET: RequestHandler = ({ url, request }) =>
	cachedStatusJson({
		origin: request.headers.get('origin'),
		url,
		ttl: 300,
		fetchUpstream: async () => {
			const rows = await searchQq(url.searchParams.get('msg') ?? '', Number(url.searchParams.get('limit')) || 10);
			return rows ? { status: 200, body: rows } : { status: 503, body: { error: 'qq search upstreams failed' } };
		}
	});

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
