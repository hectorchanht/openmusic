// TubeHaus resolver tier (openmusic-tubehaus-resolver, Hector 2026-12-01: "Open music should get
// music using it"). THE ONE place OpenMusic talks to TubeHaus — singleton, shared, one path (GOLD).
// No player / source / route may call TubeHaus by itself; the ytmusic stream route goes through
// `resolveViaTubehaus` + `fetchTubehausMedia` here.
//
// SHAPE (fixed by the brief):
//  - API ONLY. TubeHaus (biolend83/tubehaus, AGPL-3.0) is a separate self-hosted service reached
//    over HTTP; no TubeHaus code is copied, linked or embedded here, so the AGPL stays over there.
//  - Edge-only. TUBEHAUS_BASE_URL + TUBEHAUS_AUTH live in edge env (Cloudflare secrets), never in
//    the client bundle or the repo. The browser never learns TubeHaus exists: it only ever sees
//    proxied bytes on /api/ytmusic/stream/:id.
//  - `?local=true`: TubeHaus proxies the googlevideo bytes itself (its egress signed the URL — the
//    IP-signed constraint), and the edge proxies TubeHaus' /companion/* answer onward through the
//    existing full-audio edge cache.
//  - A TIER, never a new single point of failure: unconfigured / health-down / timeout / non-AAC
//    answer → `{ ok: false, reason }` at once and the caller falls to the VISIONOS edge resolve.
//    Resolve budget ≤ 3 s (config table) so a sick TubeHaus never drags first play.
//  - Health gate (NO SILENT BREAKAGE): the edge probes `/api/p/health` at most once per healthTtlS
//    per isolate (in waitUntil — never on the play's critical path). A failed probe or a timeout /
//    5xx / network failure on a real resolve marks the tier DOWN for downTtlS (per isolate + per
//    PoP via the edge cache): every play in that window bypasses straight to VISIONOS. When the
//    window ends the next request probes again and the tier comes back by itself.
import type { EdgeCache } from './edge-cache';

export interface TubehausEnv {
	TUBEHAUS_BASE_URL?: string;
	TUBEHAUS_AUTH?: string;
}

/** Why the tier did not serve a play — the metric label that says which tier saved the song. */
export type TubehausSkip =
	| 'unconfigured'
	| 'health-down'
	| 'timeout'
	| 'network'
	| `http-${number}`
	| 'bad-json'
	| 'not-playable'
	| 'no-aac'
	| 'bad-url'
	| `media-http-${number}`
	| 'media-timeout'
	| 'media-network';

export type TubehausResolve =
	| { ok: true; url: string; itag: number; bitrate: number }
	| { ok: false; reason: TubehausSkip };

/** The Invidious `adaptiveFormats[]` row TubeHaus answers with (every field untrusted / optional). */
export interface InvidiousFormat {
	itag?: string | number;
	type?: string;
	bitrate?: string | number;
	url?: string;
	clen?: string | number;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

// Budgets live HERE (edge-only module), not in the client-importable yt-clients.json: the browser
// bundle must not even learn that a TubeHaus tier exists.
const CFG = { resolveBudgetMs: 3000, mediaHeadBudgetMs: 5000, healthTtlS: 60, downTtlS: 60 } as const;
const DOWN_KEY = new Request('https://openmusic.lol/__tubehaus__/down');

/** Per-isolate health memory. Exported only for tests (`_resetTubehausHealth`). */
const health = { downUntil: 0, checkedAt: 0 };
export function _resetTubehausHealth(): void {
	health.downUntil = 0;
	health.checkedAt = 0;
}

/** The configured TubeHaus origin, or null (unset / not http(s) → the tier is simply absent). */
export function tubehausBase(env: TubehausEnv | undefined): string | null {
	const raw = env?.TUBEHAUS_BASE_URL?.trim();
	if (!raw) return null;
	try {
		const u = new URL(raw);
		if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
		return u.origin;
	} catch {
		return null;
	}
}

function authHeaders(env: TubehausEnv | undefined): Record<string, string> {
	const a = env?.TUBEHAUS_AUTH?.trim();
	return a ? { authorization: `Bearer ${a}` } : {};
}

/**
 * Pick the audio format with the SAME rule as the VISIONOS tier (selectAudioFormat): itag 140
 * (AAC-LC/mp4 — the codec iOS Safari <audio> plays), else the highest-bitrate audio/mp4. Opus/webm
 * is NEVER chosen (Safari cannot play it, and the edge audio cache is typed audio/mp4); a video
 * format is never chosen. null → the tier failed ('no-aac') and the chain falls through.
 */
export function pickTubehausAudio(formats: unknown): InvidiousFormat | null {
	if (!Array.isArray(formats)) return null;
	const usable = (formats as InvidiousFormat[]).filter(
		(f) =>
			typeof f?.url === 'string' &&
			f.url.length > 0 &&
			typeof f?.type === 'string' &&
			f.type.startsWith('audio/mp4')
	);
	const i140 = usable.find((f) => Number(f.itag) === 140);
	if (i140) return i140;
	return usable.sort((a, b) => Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0))[0] ?? null;
}

/**
 * A TubeHaus media URL is only ever one TubeHaus itself proxies: a /companion/* path on the
 * configured origin (relative or absolute). Anything else is refused — never an open relay to an
 * arbitrary URL an upstream answer names.
 */
export function tubehausMediaUrl(base: string, url: string): string | null {
	try {
		const u = new URL(url, base);
		if (u.origin !== base) return null;
		if (!u.pathname.startsWith('/companion/')) return null;
		return u.toString();
	} catch {
		return null;
	}
}

async function readDown(cache: EdgeCache | null): Promise<boolean> {
	if (Date.now() < health.downUntil) return true;
	if (!cache) return false;
	try {
		const hit = await cache.match(DOWN_KEY);
		if (!hit) return false;
		const until = Number(await hit.text());
		if (Number.isFinite(until) && Date.now() < until) {
			health.downUntil = until;
			return true;
		}
		return false;
	} catch {
		return false;
	}
}

/** Mark the tier DOWN for downTtlS (this isolate + this PoP). */
export async function markTubehausDown(cache: EdgeCache | null): Promise<void> {
	const until = Date.now() + CFG.downTtlS * 1000;
	health.downUntil = until;
	if (!cache) return;
	try {
		await cache.put(
			DOWN_KEY,
			new Response(String(until), { headers: { 'Cache-Control': `public, max-age=${CFG.downTtlS}` } })
		);
	} catch {
		// a cache write failure only shortens the bypass to this isolate
	}
}

/** One `/api/p/health` probe: ok:true + 2xx → true; anything else marks the tier DOWN. A good
 *  probe never CLEARS a down mark: a resolve that just timed out beats a health page that says ok
 *  (the service can answer /health and still fail real work). Recovery is the window ending —
 *  the next play then tries TubeHaus again (half-open) and re-trips the breaker if it is still sick. */
export async function probeTubehausHealth(
	env: TubehausEnv | undefined,
	cache: EdgeCache | null,
	fetchImpl: FetchLike = fetch
): Promise<boolean> {
	const base = tubehausBase(env);
	if (!base) return false;
	health.checkedAt = Date.now();
	try {
		const res = await fetchImpl(`${base}/api/p/health`, {
			headers: authHeaders(env),
			signal: AbortSignal.timeout(CFG.resolveBudgetMs)
		});
		const body = res.ok ? ((await res.json().catch(() => null)) as { ok?: unknown } | null) : null;
		if (res.ok && body?.ok === true) return true;
	} catch {
		// falls through to down
	}
	await markTubehausDown(cache);
	return false;
}

/**
 * Is the tier usable for THIS play? false while DOWN. When the last probe is older than
 * healthTtlS a fresh probe is scheduled under waitUntil (never awaited on the play path).
 */
export async function tubehausAvailable(
	env: TubehausEnv | undefined,
	cache: EdgeCache | null,
	ctx: { waitUntil(p: Promise<unknown>): void } | undefined,
	fetchImpl: FetchLike = fetch
): Promise<boolean> {
	if (!tubehausBase(env)) return false;
	if (await readDown(cache)) return false;
	if (ctx && Date.now() - health.checkedAt > CFG.healthTtlS * 1000) {
		health.checkedAt = Date.now();
		ctx.waitUntil(probeTubehausHealth(env, cache, fetchImpl).catch(() => false));
	}
	return true;
}

const isAbort = (e: unknown) =>
	e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');

/**
 * Resolve a videoId to a TubeHaus-proxied AAC URL via `/api/v1/videos/:id?local=true`.
 * Timeout / network / 5xx also mark the tier DOWN (the whole service is sick, not this video);
 * a 4xx, an unplayable answer or a video-only answer fail just this play.
 */
export async function resolveViaTubehaus(
	videoId: string,
	env: TubehausEnv | undefined,
	cache: EdgeCache | null,
	ctx: { waitUntil(p: Promise<unknown>): void } | undefined,
	fetchImpl: FetchLike = fetch
): Promise<TubehausResolve> {
	const base = tubehausBase(env);
	if (!base) return { ok: false, reason: 'unconfigured' };
	if (!(await tubehausAvailable(env, cache, ctx, fetchImpl))) return { ok: false, reason: 'health-down' };
	let res: Response;
	try {
		res = await fetchImpl(`${base}/api/v1/videos/${encodeURIComponent(videoId)}?local=true`, {
			headers: { accept: 'application/json', ...authHeaders(env) },
			signal: AbortSignal.timeout(CFG.resolveBudgetMs)
		});
	} catch (e) {
		await markTubehausDown(cache);
		return { ok: false, reason: isAbort(e) ? 'timeout' : 'network' };
	}
	if (!res.ok) {
		await res.body?.cancel().catch(() => {});
		if (res.status >= 500) await markTubehausDown(cache);
		return { ok: false, reason: `http-${res.status}` };
	}
	let json: { adaptiveFormats?: unknown; error?: unknown } | null;
	try {
		json = (await res.json()) as { adaptiveFormats?: unknown; error?: unknown };
	} catch (e) {
		if (isAbort(e)) {
			await markTubehausDown(cache);
			return { ok: false, reason: 'timeout' };
		}
		return { ok: false, reason: 'bad-json' };
	}
	if (!json || json.error || !Array.isArray(json.adaptiveFormats)) return { ok: false, reason: 'not-playable' };
	const pick = pickTubehausAudio(json.adaptiveFormats);
	if (!pick?.url) return { ok: false, reason: 'no-aac' };
	const url = tubehausMediaUrl(base, pick.url);
	if (!url) return { ok: false, reason: 'bad-url' };
	return { ok: true, url, itag: Number(pick.itag), bitrate: Number(pick.bitrate ?? 0) };
}

/**
 * Fetch the proxied bytes with the client's Range, under a HEADERS-only deadline (a long song
 * keeps streaming after the headers land). Non-2xx / timeout / network → a skip reason and the
 * chain falls through to VISIONOS; the response body is cancelled, never relayed.
 */
export async function fetchTubehausMedia(
	url: string,
	env: TubehausEnv | undefined,
	headers: Record<string, string>,
	cache: EdgeCache | null,
	fetchImpl: FetchLike = fetch
): Promise<{ ok: true; res: Response } | { ok: false; reason: TubehausSkip }> {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), CFG.mediaHeadBudgetMs);
	let res: Response;
	try {
		res = await fetchImpl(url, { headers: { ...headers, ...authHeaders(env) }, signal: ctrl.signal });
	} catch (e) {
		await markTubehausDown(cache);
		return { ok: false, reason: isAbort(e) ? 'media-timeout' : 'media-network' };
	} finally {
		clearTimeout(timer);
	}
	if (!res.ok) {
		await res.body?.cancel().catch(() => {});
		if (res.status >= 500) await markTubehausDown(cache);
		return { ok: false, reason: `media-http-${res.status}` };
	}
	return { ok: true, res };
}

/** Which tier answered a ytmusic stream request — the `x-ytmusic-tier` header + log label. */
export type YtStreamTier = 'cache' | 'tubehaus' | 'visionos-urlcache' | 'visionos' | 'none';

/** One structured log line per stream request: which tier saved the song and why TubeHaus did
 *  not (Workers logs / `wrangler pages deployment tail` count them). No secret, no signed URL. */
export function logTier(videoId: string, tier: YtStreamTier, tubehaus: TubehausSkip | 'served' | null): void {
	console.log(JSON.stringify({ ev: 'ytmusic-tier', videoId, tier, tubehaus }));
}
