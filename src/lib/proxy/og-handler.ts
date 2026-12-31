// og-handler — the ONE request-handling core behind BOTH /api/og spellings (OG-EP-01/02).
//
// quick-261120-mediacard: /api/og used to be a single query-form route
// (`/api/og?type=&artist=&title=`). Hector's keyword-only ruling made og:image a PATH-form
// URL (`/api/og/song/{artist}/{title}` — keywords only, no query), so the handler core moved
// here and both +server.ts files are verb-only shells delegating to it: ONE handler, ONE
// resolver, two URL spellings. The legacy query form keeps working byte-identically for
// og:image URLs already rendered into pages and chats (live compat); it is simply no longer
// emitted (ogImageUrl in $lib/services/share builds the path form).
//
// RESOLUTION ORDER (both spellings): bytes cache → legacy `ci` carrier (query form only) → one
// priorityRace over three legs → the branded card. The legs, best first:
//   memo  the cover this song resolved to before (edge cache, then the global KV copy)
//   seam  resolveCoverViaSeam in $lib/proxy/og-cover — the system's single song-resolver seam,
//         driven edge-side; song cards only
//   text  the tier chain, for album/artist cards and for songs the seam cannot place
// media-card-flagship (2026-12-31): a leg only counts once it holds the IMAGE BYTES. Before, the
// first leg to name a URL won, and one slow cover CDN then turned a resolved song into the branded
// card. A stalled leg is hedged by the next one (RFC 8305 / "The Tail at Scale").
//
// A social crawler is what fetches this, which sets every constraint below:
//
//  - NEVER 500, never 30x. Every fault — a tier miss, malformed upstream JSON, a CDN error
//    page, a broken Cache API — degrades to a 200 + the branded 1200×630 card. A crawler
//    that gets a non-200 shows no card at all.
//  - NO REDIRECT: serve the bytes from our own origin — WhatsApp and iMessage are the fussy
//    ones and do not reliably follow an og:image redirect. The body is read whole (≤ 3 MB)
//    first, so a cover CDN that dies mid-transfer costs a hedge, never a truncated card.
//  - BOUNDED: the seam gets SEAM_MS, the tier chain one OG_RESOLVE_MS deadline, the whole
//    race CARD_MS, retries=0.
//
// This core is the deezer/search SHELL (own-origin CORS, OPTIONS 204, caches.default keyed
// own-origin, cache-write on SUCCESS only) wrapped around the ytmusic/stream BODY (a FRESH
// header object with an explicit allow-list — never a blind copy of upstream headers, which
// is what makes a `Set-Cookie` in the cached copy structurally impossible; cache.put throws
// on one).
//
// TWO CACHE LAYERS, both keyed via ownOriginCacheKey (NEVER an upstream URL — T-wv8-06):
//  1. RESOLVE (artist+title+type → cover URL), keyed on the matchKey-NORMALIZED synthetic
//     /api/og/_resolve URL so param order and the hyphen-for-space share loss collapse to
//     ONE entry, shared by both spellings. Survives bytes-layer eviction: an evicted image
//     then costs 1 subrequest, not a fan-out.
//  2. BYTES (the image itself), keyed on the request URL as-is (each spelling has its own).
//
// SECURITY: no URL parameter is accepted at all — input is TEXT (T-24-08, strictly tighter
// than the old `?c=` carrier), length-capped, and only ever encodeURIComponent'd into fixed
// upstream templates (T-wv8-01). The cover URL is fetched only after passing its own tier's
// host allow-list (T-wv8-05), its Content-Type is VALIDATED (T-30-04) and the
// cache-buffering clone is size-capped (T-og-02).
//
// LEGACY COMPAT — the `ci` cover-id carrier (quick-260809-3uo): ONE optional parameter on
// the QUERY form only, and it is NOT a URL. It is a short cover ID from a CLOSED tag set
// (`d`/`l`/`k`/`i`), reconstructed into an image URL by coverUrlFromToken in
// $lib/proxy/og-cover from a template whose scheme, host and path shape are LITERALS in that
// file. Emission stopped at quick-261120-mediacard (keyword-only ruling; the client half,
// coverToken, is deleted) — this reception stays because links already in chats carry it.
// The carrier path NEVER reads or writes the resolve layer (T-3uo-03 anti-poisoning: the
// resolve entry is keyed on normalized TEXT and shared by every requester, so
// request-supplied input must not write it). The retired `?u=` identity carrier is NOT read
// here any more: it only ever selected a per-source detail call, and the keyword seam below
// supersedes it — an old og:image URL carrying `&u=` simply resolves by its keywords.
import type { Env } from '$lib/proxy/proxy-types';
import { corsHeaders, fetchWithRetry, corsPreflight } from '$lib/proxy/http';
import { edgeCache, ownOriginCacheKey } from '$lib/proxy/edge-cache';
import type { EdgeCache } from '$lib/proxy/edge-cache';
import {
	OG_RESOLVE_MS,
	cardSizeUrl,
	coverUrlFromToken,
	isOgType,
	resolveCoverTiered,
	resolveCoverViaSeam
} from '$lib/proxy/og-cover';
import type { OgType } from '$lib/proxy/og-cover';
import { OG_FALLBACK_BYTES, OG_FALLBACK_TYPE } from '$lib/proxy/og-fallback';
import { matchKey } from '$lib/services/dedupe';
import { ensureFoldReady } from '$lib/services/zh-convert';
import { combinedSignal } from '$lib/services/abort-signal';
import { priorityRace } from '$lib/services/priority-race';

/** 24 h, `immutable` (a client hint, RFC 8246) — a cover for a given song does not change. */
const TTL = 86400;
const CACHE_CONTROL = `public, max-age=${TTL}, immutable`;

/**
 * The image fetch is the last hop and gets its own budget, outside the resolve deadline.
 * 4000 (raised from 2500 at quick-261120-mediacard's live fix): the seam's CN CDN covers
 * (music.126.net / kuwo / gtimg) transfer slowly to overseas PoPs on a cold hit — a
 * 600×600 netease cover is ~390 KB and measured multiple seconds from North America —
 * and 2500 killed resolved covers at the last hop. A hit is bytes-cached for the TTL,
 * so the cost is once per song per PoP.
 */
const IMAGE_MS = 4000;

/**
 * The seam leg's own budget: a 3.5 s source search plus the one qq detail hop, all inside the race.
 * A leg answers as soon as it can (og-cover.ts), so this is a ceiling, not a cost.
 */
const SEAM_MS = 6000;

/** Hard cap on the whole resolve + image race. Past this a crawler has left. */
const CARD_MS = 9000;

/** Head start each leg gets before the next one starts beside it. */
const HEDGE_MS = 500;

/**
 * How long a ready image waits for a better leg still in flight. Long enough for the seam's usual
 * 1.5–2.5 s, because the seam's cover is the right one (MEDIA CARD RESOLVING = SONG RESOLVING);
 * short enough that a hanging source cannot cost the card.
 */
const PREFER_MS = 2500;

/** Global memo lifetimes. A text-chain cover is kept shorter, so the seam gets another chance. */
const KV_TTL = { seam: 90 * TTL, text: 7 * TTL } as const;

/** T-og-02: the body is buffered, so never buffer an unbounded one. Bigger is not a card image. */
const IMAGE_BYTES_CAP = 3_000_000;

/** Pathological-input guard: a hostile query must not build a giant upstream URL. */
const MAX_TERM_CHARS = 200;

/** WhatsApp drops a preview image past ~300 KB, and the page declares a JPEG (share.ts ogImageMeta). */
const CARD_BYTES_MAX = 300_000;

/** Content types we will relay as a card image. Anything else → the branded fallback. */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * The branded 1200×630 card: 200, zero network, zero subrequests. Every fault lands here.
 *
 * quick-260807-vl1: a RASTER (og-fallback.ts), no longer an inlined SVG — no major platform renders
 * an SVG og:image, so the previous fallback was invisible in exactly the messengers this endpoint
 * exists for. The bytes are already decoded at module scope, so this is allocation-only.
 *
 * quick-260914-to2 — `x-og-fallback: 1` is a MACHINE marker, purely additive. A crawler is not the
 * only consumer any more: media-artwork.ts asks this endpoint for a cover to embed in a download and
 * to hand the OS media session, and a total miss and a real cover are BOTH 200 + image/jpeg, so
 * without a marker the app stamped the branded card in as FrontCover. Body, status, content-type,
 * Content-Length and Cache-Control stay byte-identical — crawlers ignore unknown headers.
 *
 * WHY IT IS EXPOSED: on the native build the app fetches https://openmusic.lol/api/og from
 * https://localhost, i.e. CROSS-origin, and a non-safelisted response header is invisible to
 * `headers.get()` without Access-Control-Expose-Headers. Without this line the guard would silently
 * never fire on the APK. Only THIS response carries the marker, so only this one exposes it —
 * corsHeaders() in $lib/proxy/http.ts is deliberately left alone.
 */
function ogFallback(origin: string | null): Response {
	return new Response(OG_FALLBACK_BYTES, {
		status: 200,
		headers: {
			...corsHeaders(origin),
			'content-type': OG_FALLBACK_TYPE,
			'Content-Length': String(OG_FALLBACK_BYTES.length),
			// NO-STORE, deliberately not the shared CACHE_CONTROL: the branded card is a
			// FAILURE placeholder, and a placeholder must never be cached anywhere — not
			// by the CDN (a globally cached fallback would outlive the transient upstream
			// slowness that caused it) and not by a crawler (WhatsApp caches the og:image
			// it fetched; an immutable fallback would pin the wrong card to the link).
			// Real covers keep the immutable TTL. (quick-261120-mediacard live fix.)
			'Cache-Control': 'no-store',
			'x-og-fallback': '1',
			'Access-Control-Expose-Headers': 'x-og-fallback'
		}
	});
}

/**
 * Validate the upstream Content-Type (T-30-04). Do NOT pass it through blindly: a CDN that answers
 * a 200 `text/html` error page would otherwise be emitted AS the card image. Parameters are
 * stripped (`image/jpeg; charset=binary` is real) and the result must be in the allow-list.
 */
function normalizeImageType(raw: string | null): string | null {
	const ct = (raw ?? '').split(';')[0].trim().toLowerCase();
	if (!ct.startsWith('image/')) return null;
	const norm = ct === 'image/jpg' ? 'image/jpeg' : ct;
	return IMAGE_TYPES.has(norm) ? norm : null;
}

/** Re-apply CORS for THIS request's origin on a bytes-layer hit (WR-01 — the stored copy is
 *  deliberately CORS-free, so a cross-origin hit never inherits a prior requester's ACAO). */
function withCors(hit: Response, origin: string | null): Response {
	const headers: Record<string, string> = {
		...corsHeaders(origin),
		'content-type': normalizeImageType(hit.headers.get('content-type')) ?? 'image/jpeg',
		'Cache-Control': CACHE_CONTROL
	};
	const len = hit.headers.get('content-length');
	if (len != null) headers['Content-Length'] = len;
	return new Response(hit.body, { status: 200, headers });
}

/**
 * Read the resolve layer. THREE-VALUED, mirroring resolveCoverTiered's contract:
 * `undefined` = cache miss (go resolve), a string = cached hit, `null` = cached KNOWN-NONE.
 * Cache reads are best-effort — a broken Cache API degrades to "miss", never to a 500.
 */
async function readResolveCache(
	cache: EdgeCache | null,
	key: Request
): Promise<string | null | undefined> {
	if (!cache) return undefined;
	try {
		const hit = await cache.match(key);
		if (!hit) return undefined;
		const body = (await hit.json()) as { cover?: string | null } | null;
		return body?.cover ?? null;
	} catch {
		return undefined;
	}
}

/**
 * Write the resolve layer. `null` IS written — a clean all-tier miss is a genuine "this cover does
 * not exist", so negative-caching it makes the repeat crawl cost ZERO subrequests. An `'ERROR'`
 * never reaches here: a fault must be retried next request, not pinned for the whole TTL (the same
 * discipline deezer/search/+server.ts's no-cache-write-on-error branch documents).
 */
async function writeResolveCache(
	cache: EdgeCache | null,
	key: Request,
	cover: string | null
): Promise<void> {
	if (!cache) return;
	try {
		await cache.put(
			key,
			new Response(JSON.stringify({ cover }), {
				status: 200,
				headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${TTL}` }
			})
		);
	} catch {
		// Caching is best-effort; a failed write only costs the next request a re-resolve.
	}
}

/** Read a body whole, or null once it passes `cap` (a missing Content-Length is no way around it). */
async function readCapped(
	body: ReadableStream<Uint8Array>,
	cap: number
): Promise<Uint8Array<ArrayBuffer> | null> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > cap) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out;
}

/** The branded card's own bytes, arriving as somebody's "cover" (quick-261120-mediacard). */
function isFallbackBytes(b: Uint8Array): boolean {
	return b.length === OG_FALLBACK_BYTES.length && b.every((x, i) => x === OG_FALLBACK_BYTES[i]);
}

/** A cover whose bytes are in hand — the only thing that may win the race. */
interface CardImage {
	cover: string;
	bytes: Uint8Array<ArrayBuffer>;
	contentType: string;
}

/**
 * Fetch a resolved cover's bytes, or null. `coverUrl` has already passed its own tier's host
 * allow-list, so this is never a client-supplied URL (no open relay, T-wv8-05). Never throws.
 */
async function fetchCardImage(
	coverUrl: string,
	ownOrigin: string,
	signal?: AbortSignal
): Promise<CardImage | null> {
	try {
		// SELF-REFERENCE GUARD (quick-261120-mediacard live fix): a cover URL on our OWN origin can
		// only be this endpoint itself — another card, possibly the branded fallback. Refuse it
		// WITHOUT fetching.
		if (new URL(coverUrl).origin === ownOrigin) return null;
		// RAW fetch (not apiFetch — fetch→apiFetch audit): SERVER-SIDE (Cloudflare edge) fetch of an
		// absolute upstream CDN URL. apiFetch is the CLIENT seam and must not run edge-side. retries=0
		// — a crawler is waiting, and the next leg is a better use of the time than a retry.
		const upstream = await fetchWithRetry(
			coverUrl,
			{ signal: combinedSignal(IMAGE_MS, signal) },
			0
		);
		if (!upstream.ok || !upstream.body) return null;
		// Not an image (a CDN html error page) → never relayed as the card image (T-30-04).
		const contentType = normalizeImageType(upstream.headers.get('content-type'));
		if (!contentType) {
			await upstream.body.cancel().catch(() => {});
			return null;
		}
		const bytes = await readCapped(upstream.body, IMAGE_BYTES_CAP);
		if (!bytes?.length || isFallbackBytes(bytes)) return null;
		return { cover: coverUrl, bytes, contentType };
	} catch {
		return null;
	}
}

/** Answer with the image and store it in the bytes layer. */
async function serveImage(
	image: CardImage,
	cache: EdgeCache | null,
	bytesKey: Request,
	origin: string | null
): Promise<Response> {
	// FRESH header object with an explicit allow-list (the ytmusic/stream posture) — never a copy of
	// upstream headers, so Set-Cookie cannot reach the client OR the cached copy.
	const headers = {
		'content-type': image.contentType,
		'Cache-Control': CACHE_CONTROL,
		'Content-Length': String(image.bytes.length)
	};
	if (cache) {
		try {
			// The cached copy is CORS-FREE (WR-01) — withCors() re-applies the requesting origin on a hit.
			await cache.put(bytesKey, new Response(image.bytes, { status: 200, headers }));
		} catch {
			// Best-effort: a failed cache write must not cost the crawler its card.
		}
	}
	return new Response(image.bytes, { status: 200, headers: { ...corsHeaders(origin), ...headers } });
}

type Kv = NonNullable<Env['TRANSLATE_CACHE']>;

/**
 * The GLOBAL memo (media-card-flagship): song → cover URL, positives only. caches.default is
 * per-PoP and evictable, so every new region resolved the same song from zero — and a crawler's
 * single fetch is usually exactly that first one. It shares the TRANSLATE_CACHE namespace under its
 * own prefix, as /api/voice/intent does. Absent binding or any KV fault = no memo.
 */
async function readKvCover(kv: Kv | undefined, key: string): Promise<string | null> {
	try {
		return (await kv?.get(key)) || null;
	} catch {
		return null;
	}
}

/** The inputs both spellings extract from their URL shape — nothing else differs. */
export interface OgImageInput {
	/** Raw card kind (`song` / `album` / `artist`); coerced against the closed set inside. */
	type: string;
	artist: string;
	title: string;
	/** LEGACY COMPAT: the query form's `ci` cover-id token ('' for the path form). */
	ci: string;
	/** The request URL (its origin keys both cache layers + the seam's crowd dispatch). */
	url: URL;
	request: Request;
	platform?: unknown;
}

/**
 * The shared GET core. Both /api/og +server.ts shells delegate here verbatim, so the two
 * spellings can never drift apart (quick-261120-mediacard).
 */
export async function handleOgImage(input: OgImageInput): Promise<Response> {
	const { url, request, platform } = input;
	const origin = request.headers.get('origin');
	try {
		// Closed-set `type`, COERCED rather than rejected — this route never fails (a 404 here means
		// no card at all).
		//
		// quick-260809-38i: ONE secret is read — LASTFM_KEY, for the song-card parity tier that makes
		// the card match the in-app hero. platform?.env is the verified Cloudflare-adapter accessor
		// (api/lastfm/info/+server.ts:265). The key is injected EDGE-SIDE ONLY: it is interpolated into
		// the upstream URL inside og-cover.ts and never reaches the client, a response header, or the
		// cached body (the cache stores only the resolved image URL / the image bytes — T-38i-01).
		// ABSENT KEY IS SUPPORTED (T-08-02 parity): the remaining tiers are keyless and the chain then
		// behaves exactly as it did before this change.
		const type: OgType = isOgType(input.type) ? input.type : 'song';
		const artist = (input.artist ?? '').trim().slice(0, MAX_TERM_CHARS);
		const title = (input.title ?? '').trim().slice(0, MAX_TERM_CHARS);
		// LEGACY COMPAT (quick-260809-3uo): the optional cover-id carrier, read as an OPAQUE
		// string. Deliberately NOT capped or sanitised here — the cap and the closed-tag grammar
		// both live inside coverUrlFromToken, so there is exactly ONE place that decides what a
		// token is.
		const ci = input.ci ?? '';

		// T-og-01: nothing to search for → branded card with ZERO subrequests. AHEAD of any token work
		// (quick-260809-3uo) — an empty card must still cost nothing, carrier or not.
		if (!artist && !title) return ogFallback(origin);

		const cache = edgeCache();

		// LAYER 2 (bytes) — keyed on this own-origin /api/og URL as-is, under a VERSIONED
		// synthetic path (v3, media-card-flagship: v2 entries are not the declared 500x500): v2 (quick-261120-mediacard) orphans every v1 entry, because v1
		// entries written before the fallback-bytes put guard can hold the branded card's
		// bytes AS a cover (live 2026-11-20) and the bytes layer sits AHEAD of the seam —
		// a poisoned entry would shadow resolution for its whole TTL. Orphaned entries
		// are simply never read again; they age out on their own TTL.
		const bytesKey = ownOriginCacheKey(
			`${url.origin}/api/og/_bytes/v3${url.pathname}${url.search}`
		);
		if (cache) {
			try {
				const hit = await cache.match(bytesKey);
				if (hit) return withCors(hit, origin);
			} catch {
				// A broken Cache API degrades to a cold resolve, never to an error.
			}
		}

		// LEGACY COMPAT — THE CARRIER PATH (query form only; the path form passes ci='').
		// Sits AFTER the bytes layer (a cached card must still cost zero subrequests) and
		// BEFORE the resolve key is even built.
		//
		// D2 / T-3uo-03 — the resolve layer is NEVER read or written here, and that is the whole
		// anti-poisoning property: the resolve entry is keyed on normalized TEXT and is SHARED by every
		// requester, so letting request-supplied input write it would let one crafted link change what
		// everyone else's carrier-free crawl resolves. The BYTES key is ownOriginCacheKey(url), which
		// already includes `ci`, so each distinct token gets its own entry and shares nothing.
		// ownOriginCacheKey stays the ONLY key builder on both paths.
		//
		// D1 — a token that rebuilt and passed its allow-list but whose IMAGE fetch then fails lands on
		// the branded card (streamImage's own failure path), it does NOT fall through to the tier chain.
		// The arithmetic: falling through would cost IMAGE_MS (4000) + OG_RESOLVE_MS (5000) + a second
		// image fetch (4000) ≈ 13 s, past the 3–10 s crawler budget 30-RESEARCH §D records — trading a
		// rare better card for a routinely-timed-out one.
		const carried = await coverUrlFromToken(ci);
		if (carried) {
			const image = await fetchCardImage(carried, url.origin);
			return image ? await serveImage(image, cache, bytesKey, origin) : ogFallback(origin);
		}

		// LAYER 1 (resolve) KEY — NORMALIZED synthetic own-origin key: matchKey() strips case, spaces
		// and punctuation, so query-order variants, both URL spellings AND the hyphen-for-space share
		// loss share one entry. v=2 orphans entries written before the image had to be in hand.
		await ensureFoldReady(); // quick-261102-sjg: matchKey folds script — never key cold
		const songKey = matchKey(artist, title);
		const resolveKey = ownOriginCacheKey(
			`${url.origin}/api/og/_resolve?v=2&k=${encodeURIComponent(songKey)}&t=${type}`
		);
		const { env, ctx } = (platform ?? {}) as { env?: Env; ctx?: ExecutionContext };
		const kv = env?.TRANSLATE_CACHE;
		const kvKey = `og-cover:v1:${type}:${songKey}`;
		const known = await readResolveCache(cache, resolveKey);

		type Leg = 'memo' | 'seam' | 'text';
		/** Each leg's cover URL. A negative memo never shadows the seam: only `text` reads it. */
		const resolve: Record<Leg, (signal: AbortSignal) => Promise<string | null>> = {
			memo: async () => known ?? (await readKvCover(kv, kvKey)),
			// quick-261120-mediacard — THE SEAM. Resolving a media card is resolving a song: crowd pick
			// → resolveStub-shaped fan-out → the cover chain's qq detail hop (see $lib/proxy/og-cover for
			// why the seam is driven, not imported). Album/artist cards have no song seam.
			seam: (signal) =>
				resolveCoverViaSeam(url.origin, artist, title, combinedSignal(SEAM_MS, signal)),
			text: async (signal) => {
				if (known === null) return null; // a cached clean miss costs zero subrequests
				const resolved = await resolveCoverTiered(
					type,
					artist,
					title,
					combinedSignal(OG_RESOLVE_MS, signal),
					env?.LASTFM_KEY
				);
				if (resolved === 'ERROR') return null; // write NOTHING — the next request retries
				if (resolved === null) await writeResolveCache(cache, resolveKey, null);
				return resolved;
			}
		};
		const { winner } = await priorityRace<Leg, CardImage>({
			order: type === 'song' ? ['memo', 'seam', 'text'] : ['memo', 'text'],
			staggerMs: HEDGE_MS,
			windowMs: PREFER_MS,
			boundMs: CARD_MS,
			run: async (leg, signal) => {
				const cover = await resolve[leg](signal);
				const image = cover && (await fetchCardImage(cardSizeUrl(cover), url.origin, signal));
				if (!image) return null;
				// Too heavy, or not the declared JPEG (a kuwo cover can be a 333 KB PNG): any clean cover
				// beats it, and it still beats the branded card.
				const degraded =
					image.contentType !== 'image/jpeg' || image.bytes.length > CARD_BYTES_MAX;
				return { value: image, degraded };
			}
		});
		if (!winner) return ogFallback(origin);

		const { key: leg, value: image } = winner;
		if (known !== image.cover) await writeResolveCache(cache, resolveKey, image.cover);
		if (kv && leg !== 'memo') {
			const put = kv.put(kvKey, image.cover, { expirationTtl: KV_TTL[leg] }).catch(() => {});
			if (ctx?.waitUntil) ctx.waitUntil(put);
			else await put;
		}
		return await serveImage(image, cache, bytesKey, origin);
	} catch {
		// Outermost never-500 guard: whatever happened, the crawler still gets a card.
		return ogFallback(origin);
	}
}

/** CORS preflight — scoped to the own origin via corsHeaders (never `*`, T-wv8-02). */
export function handleOgOptions(request: Request): Response {
	return corsPreflight(request);
}
