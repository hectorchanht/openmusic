// YouTube Music search edge route (Plan 27-02, YT-SEARCH-01).
//
// Thin forwarder mirroring /api/audius/search: the InnerTube WEB_REMIX search POSTs happen EDGE-side
// (public key + client context + Songs/Videos filters kept off the client bundle) and the raw JSON is
// passed through for the client adapter (src/lib/sources/ytmusic.ts) to parse. The route issues the
// Songs AND Videos filters in parallel and returns a merged `{ ytmusicMerged: [songsJson, videosJson] }`
// envelope so video-only uploads surface too (quick-260715-jdj). Own-origin, CORS via corsHeaders +
// the hooks.server.ts seam, OPTIONS 204 preflight, edge-cacheable.
//
// WHEN YOUTUBE REFUSES US (openmusic-edge-search-empty, 2027-01-01): Google answers the Cloudflare egress
// IP with a 403 "Sorry..." page in bursts, after stalling 5-9 s. This route used to turn that into an empty
// 200, which users read as "no results". Now:
//   1. InnerTube gets HEDGE_MS alone (a healthy answer takes 0.3-0.9 s); then, or as soon as it fails, the
//      same request goes over a TCP socket (innertube-socket.ts: another egress prefix) and the first
//      answer wins;
//   2. after a refusal the isolate asks the socket first for REFUSED_S seconds, instead of stalling every
//      search on an IP that was just refused;
//   3. when nobody answers, the client gets the marked 429 (upstream-throttle.ts), uncached: an outage is
//      never an empty result.
// `x-ytmusic-search` names the road that answered, or each road's own reason.
//
// SECURITY (threats T-27-02-01/02/04): `q` is placed ONLY into the FIXED SEARCH_URL request body, on
// both roads — never used to build an arbitrary upstream host/path (no open relay). No API key is sent. CORS is allowlisted (never '*').
import type { RequestHandler } from './$types';
import { jsonResponse, corsPreflight } from '$lib/proxy/http';
import { edgeCache, ownOriginCacheKey } from '$lib/proxy/edge-cache';
import { innerTubeLocale, searchInnerTube, SONGS_FILTER, VIDEOS_FILTER } from '$lib/proxy/ytmusic';
import { innerTubeSocketPost } from '$lib/proxy/innertube-socket';
import { throttledResponse, upstreamThrottle } from '$lib/proxy/upstream-throttle';

const TTL = 600; // 10min — search ranking is stable enough to avoid hammering upstream on repeats.
const HEDGE_MS = 1500;
const REFUSED_S = 30;
const THROTTLE_KEY = 'ytmusic-search';
const ANSWERED_BY = 'x-ytmusic-search';

// An empty-but-VALID InnerTube search envelope (a shelf with zero rows), for an empty query only.
const EMPTY_SEARCH_ENVELOPE = {
	contents: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: [] } }] } }
};

interface Answer {
	merged: unknown[];
	by: string;
	/** 0 = do not cache (a partial answer, so a retry can fetch the missing shelf). */
	ttl: number;
}

type Road = 'fetch' | 'socket';

/** A failure's reason for the header: the upstream's status or the error name, never a URL or the query. */
const reason = (e: unknown): string => {
	const err = e instanceof Error ? e : new Error(String(e));
	return /HTTP \d{3}|timeout|cut short/.exec(err.message)?.[0] ?? err.name;
};

/** InnerTube Songs + Videos in PARALLEL (quick-260715-jdj), SONGS FIRST so the official-catalog variant
 *  ranks above, and wins the client's dedupe against, its video variant. One failing filter never sinks
 *  the other shelf; both failing throws. */
async function askInnerTube(road: Road, q: string, locale: { hl: string; gl: string }): Promise<Answer> {
	const post = road === 'socket' ? (url: string, body: unknown) => innerTubeSocketPost(url, body) : undefined;
	const [songs, videos] = await Promise.allSettled([
		searchInnerTube(q, SONGS_FILTER, undefined, locale, post),
		searchInnerTube(q, VIDEOS_FILTER, undefined, locale, post)
	]);
	const merged: unknown[] = [];
	if (songs.status === 'fulfilled') merged.push(songs.value);
	if (videos.status === 'fulfilled') merged.push(videos.value);
	if (songs.status === 'rejected' && videos.status === 'rejected') {
		throw new Error(`${road} songs=${reason(songs.reason)} videos=${reason(videos.reason)}`);
	}
	return merged.length === 2 ? { merged, by: road, ttl: TTL } : { merged, by: `${road}-partial`, ttl: 0 };
}

/** First real answer of `first` and, after `ms` or as soon as `first` fails, `second`. Throws an
 *  AggregateError with both reasons when neither answers. */
async function hedged(first: () => Promise<Answer>, second: () => Promise<Answer>, ms: number): Promise<Answer> {
	const lead = first();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const wait = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, ms);
		lead.then(() => clearTimeout(timer), () => resolve());
	});
	return Promise.any([lead, wait.then(second)]).finally(() => clearTimeout(timer));
}

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const q = (url.searchParams.get('q') ?? '').trim();
	// Empty query → empty (shelf-shaped) body, NO upstream call.
	if (!q) return jsonResponse(EMPTY_SEARCH_ENVELOPE, origin);
	// quick-260925-wa7: allowlisted locale (en/US default, zh-TW/TW) — the raw `hl` never reaches upstream.
	const locale = innerTubeLocale(url.searchParams.get('hl'));

	// Edge cache key = own-origin Request (NEVER the key-bearing upstream URL). Null under vite dev.
	// It is the FULL URL incl. the query string, so `?q=X&hl=zh-TW` and `?q=X` are distinct entries
	// (quick-260925-wa7) — do not "simplify" the key to `q` alone.
	const cache = edgeCache();
	const cacheReq = ownOriginCacheKey(url);
	if (cache) {
		const hit = await cache.match(cacheReq);
		if (hit) return jsonResponse(await hit.json(), origin, { ttl: TTL });
	}

	try {
		const refused = upstreamThrottle.remaining(THROTTLE_KEY) > 0;
		const [first, second]: [Road, Road] = refused ? ['socket', 'fetch'] : ['fetch', 'socket'];
		const answer = await hedged(() => askInnerTube(first, q, locale), () => askInnerTube(second, q, locale), HEDGE_MS);
		// The refusal may still be stalling when the socket wins; its silence is the signal. Not while already
		// backed off: that would push fetch's next chance away with every search.
		if (answer.by.startsWith('socket') && !refused) upstreamThrottle.trip(THROTTLE_KEY, REFUSED_S);

		const body = { ytmusicMerged: answer.merged };
		if (cache && answer.ttl) {
			await cache.put(
				cacheReq,
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${answer.ttl}` }
				})
			);
		}
		const res = jsonResponse(body, origin, answer.ttl ? { ttl: answer.ttl } : { cacheControl: 'no-store' });
		res.headers.set(ANSWERED_BY, answer.by);
		return res;
	} catch (e) {
		const reasons = e instanceof AggregateError ? e.errors : [e];
		const res = throttledResponse(origin, REFUSED_S);
		res.headers.set(ANSWERED_BY, reasons.map((r) => (r instanceof Error ? r.message : 'error')).join(' ').slice(0, 200));
		return res;
	}
};

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);
