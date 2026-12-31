// GET /api/netease/search?id=<words>&limit=<n> → [{ id, name, artist, album, pic, duration }]
// 503 when every upstream failed, so an outage never reads as "no results". Logic: $lib/proxy/netease.
import type { RequestHandler } from './$types';
import { corsPreflight } from '$lib/proxy/http';
import { cachedStatusJson } from '$lib/proxy/edge-cache';
import { searchNetease } from '$lib/proxy/netease';

export const GET: RequestHandler = ({ url, request }) =>
	cachedStatusJson({
		origin: request.headers.get('origin'),
		url,
		ttl: 300,
		fetchUpstream: async () => {
			const rows = await searchNetease(url.searchParams.get('id') ?? '', Number(url.searchParams.get('limit')) || 10);
			return rows ? { status: 200, body: rows } : { status: 503, body: { error: 'netease search upstreams failed' } };
		}
	});

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
