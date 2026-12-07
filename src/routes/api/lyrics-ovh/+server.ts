// Lyrics.ovh edge proxy (quick-261206-lovh). GET /api/lyrics-ovh?artist=…&title=… →
//   200 {lyrics: string}  hit   — edge-cached 24h (a song's words do not change)
//   200 {lyrics: null}    miss  — edge-cached 6h  (Lyrics.ovh may add it later; a miss costs ~5.6s upstream)
//   502 {lyrics: null}    transient upstream failure — NOT cached, so the client's ttl-cache also
//                         drops it (services/lyrics-ovh.ts rejects inside cached() on !res.ok).
// Plain text out; the client does the estimated-LRC shaping (it knows the track duration).
import type { RequestHandler } from './$types';
import { jsonResponse, corsPreflight } from '$lib/proxy/http';
import { edgeCache, ownOriginCacheKey } from '$lib/proxy/edge-cache';
import { fetchLyricsOvh } from '$lib/proxy/lyrics-ovh';

const TTL_HIT = 86400;
const TTL_MISS = 21600;

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const artist = (url.searchParams.get('artist') ?? '').trim();
	const title = (url.searchParams.get('title') ?? '').trim();
	if (!artist || !title) return jsonResponse({ lyrics: null }, origin);

	const cache = edgeCache();
	const cacheReq = ownOriginCacheKey(url);
	if (cache) {
		const hit = await cache.match(cacheReq);
		if (hit) {
			const body = (await hit.json()) as { lyrics: string | null };
			return jsonResponse(body, origin, { ttl: body.lyrics ? TTL_HIT : TTL_MISS });
		}
	}

	const r = await fetchLyricsOvh(artist, title);
	if (r.kind === 'error') return jsonResponse({ lyrics: null }, origin, { status: 502 });

	const body = { lyrics: r.kind === 'hit' ? r.lyrics : null };
	const ttl = r.kind === 'hit' ? TTL_HIT : TTL_MISS;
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
};
