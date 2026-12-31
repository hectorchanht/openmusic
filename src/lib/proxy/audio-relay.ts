// Relays one song's bytes from its CDN through our edge, and keeps the whole file in the edge cache.
// For a listener whose own path to the CDN has already failed the song (player.svelte.ts holdForRebuffer);
// a healthy play never comes here. Knows nothing about a provider: the route gives it the cache key and
// the resolver, and no request can name an upstream url, so this is not an open relay.
import { edgeCache, type EdgeCache } from './edge-cache';

/** One key is one encode of one song, so the bytes never go stale; the edge drops what nobody plays. */
const EDGE_TTL_SEC = 30 * 24 * 3600;
const BROWSER_TTL_SEC = 7 * 24 * 3600;

export interface RelayDeps {
	/** Own-origin url naming this song at this quality. */
	cacheKey: string;
	/** The provider's resolver, null when it has no file. */
	resolveUrl: () => Promise<string | null>;
	headers?: Record<string, string>;
	/** Keeps the cache copy going after the listener has gone. */
	waitUntil?: (p: Promise<unknown>) => void;
	cache?: EdgeCache | null;
	fetchImpl?: typeof fetch;
}

function answer(from: Response, state: 'HIT' | 'MISS', extra: Record<string, string> = {}, body = from.body): Response {
	const headers = new Headers({ ...extra, 'accept-ranges': 'bytes', 'x-om-relay': state, 'cache-control': `public, max-age=${BROWSER_TTL_SEC}` });
	for (const h of ['content-type', 'content-length', 'content-range']) {
		const v = from.headers.get(h);
		if (v) headers.set(h, v);
	}
	return new Response(body, { status: from.status, headers });
}

/** Never throws. No file or no upstream is a 503 (Cloudflare replaces a 502's body): the player's error chain takes it. */
export async function relayAudio(request: Request, deps: RelayDeps): Promise<Response> {
	const { cacheKey, resolveUrl, headers, waitUntil, cache = edgeCache(), fetchImpl = fetch } = deps;
	const gone = () => new Response('unavailable', { status: 503, headers: { ...headers, 'cache-control': 'no-store' } });
	// `bytes=0-` is how a media element asks for the whole file.
	const asked = request.headers.get('range');
	const range = asked && asked.trim() !== 'bytes=0-' ? { range: asked } : undefined;

	// The Cache API cuts the range out of the stored file itself (206).
	const hit = await cache?.match(new Request(cacheKey, { headers: range })).catch(() => undefined);
	if (hit) return answer(hit, 'HIT', headers);

	const url = await resolveUrl().catch(() => null);
	const upstream = url ? await fetchImpl(url, { headers: range }).catch(() => null) : null;
	if (!upstream?.body || !(upstream.status === 200 || upstream.status === 206)) return gone();

	// Only a whole file of known length is stored: without the length the cache could not cut a range from it.
	if (!cache || upstream.status !== 200 || !upstream.headers.get('content-length')) return answer(upstream, 'MISS', headers);
	const [toListener, toCache] = upstream.body.tee();
	const stored = answer(upstream, 'MISS', {}, toCache);
	stored.headers.set('cache-control', `public, max-age=${EDGE_TTL_SEC}`);
	const put = cache.put(new Request(cacheKey), stored).catch(() => {}); // a failed copy is not the listener's problem
	waitUntil?.(put);
	return answer(upstream, 'MISS', headers, toListener);
}
