// JBSou （煎餅搜， www.jbsou.cn) edge helpers — shared by /api/jbsou/resolve (quick-261101-jbs).
//
// JBSou is an aggregator over the SAME netease/qq catalogs we already hold: its search rows
// carry the upstream songid (netease id / qq mid) plus a per-row SIGNED resolve path
// (`api.php?get=url&type=wy&id=…&sign=…&t=…`) that 302s to the real CDN file. We use it for
// exactly one thing — a fallback RESOLVE pipe when a primary pipe yields no playable URL
// (the qijieya Meting type=url dry spell). It is NOT a catalog source: no search surface,
// no registry entry, and its rows never reach the client — this module answers with ONE
// final stream URL or nothing.
// 2026-12-31: the edge search of qq and netease also reads its rows (searchJbsouRows), because
// the hosts that used to answer those searches died. Its signed paths still never leave the edge.
//
// Protocol (facts from the musicdl spec, re-verified live from the VM 2026-11-01):
//   1. GET the homepage — an inline `document.cookie="mk_visit=…"` script sets the session
//      cookie the search POST demands. There is no secret of ours; the value is per-visit.
//   2. POST https://www.jbsou.cn/ form {input, filter=name, type=netease|qq, page=1} with
//      X-Requested-With: XMLHttpRequest + the cookie → JSON { data: [rows] }.
//   3. Follow the picked row's signed path (same cookie) with redirect:'manual' → Location
//      is the final CDN URL (music.126.net / qqmusic hosts).
//
// Matching (a wrong-song URL is worse than a failure):
//   1. songid identity — a row whose songid IS the wanted upstream id wins outright.
//   2. quick-261102-sy0: THE auto-play acceptance (song-variant rankAutoCandidates) — the same
//      gate + ranking every other automatic path uses. JBSou's netease rows are cover-heavy
//      (the live probe's first page for 晴天 was mostly covers): the artist gate refuses them,
//      while a duet credit containing the wanted artist is accepted as the original.
import { isClip } from './clip';
import { fetchWithRetry } from './http';
import { combinedSignal } from '$lib/services/abort-signal';
import { foldScriptReady } from '$lib/services/zh-convert';
import { rankAutoCandidates } from '$lib/services/song-variant';

export const JBSOU_BASE = 'https://www.jbsou.cn/';
const JBSOU_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

/** The JBSou search `type` values this pipe uses (its signed paths use wy/tx — not our input). */
export type JbsouType = 'netease' | 'qq';

export interface JbsouRow {
	songid: string;
	name: string;
	artist: string;
	/** The row's signed resolve path, relative to JBSOU_BASE (e.g. `api.php?get=url&…`). */
	urlPath: string;
}

export interface JbsouWant {
	/** The upstream songid (netease id / qq mid) when known — the identity key. */
	id?: string;
	title: string;
	artist: string;
	/** Accept only the row whose songid is `id`, never a same-named one. */
	idOnly?: boolean;
	/** The song's length when known: a Netease file too small for it is a preview clip, refused. */
	seconds?: number;
}

/**
 * Extract the `mk_visit` cookie pair from the homepage HTML. The inline script assigns
 * `document.cookie="mk_visit=<token>; expires=…; path=/"` — only the first `name=value`
 * pair is a cookie; the rest are attributes. Returns null when the challenge is absent
 * (shape drift — the caller treats it as an upstream failure, never a crash).
 */
export function extractMkVisitCookie(html: string): string | null {
	const m = /document\.cookie\s*=\s*"([^"]+)"/.exec(html ?? '');
	if (!m) return null;
	const pair = m[1].split(';')[0].trim();
	return pair.startsWith('mk_visit=') && pair.length > 'mk_visit='.length ? pair : null;
}

/** Parse the search response body into rows. Any shape drift → [] (a clean no-rows answer). */
export function parseJbsouRows(body: unknown): JbsouRow[] {
	if (!body || typeof body !== 'object') return [];
	const data = (body as { data?: unknown }).data;
	if (!Array.isArray(data)) return [];
	const rows: JbsouRow[] = [];
	for (const raw of data) {
		if (!raw || typeof raw !== 'object') continue;
		const r = raw as Record<string, unknown>;
		const songid = typeof r.songid === 'string' ? r.songid : typeof r.songid === 'number' ? String(r.songid) : '';
		const urlPath = typeof r.url === 'string' ? r.url : '';
		if (!songid || !urlPath) continue;
		rows.push({
			songid,
			name: typeof r.name === 'string' ? r.name : '',
			artist: typeof r.artist === 'string' ? r.artist : '',
			urlPath
		});
	}
	return rows;
}




/**
 * Pick the ONE row that is the wanted song, or null: songid identity first, then the first row
 * of THE auto-play acceptance ranking (quick-261102-sy0 — clean full versions before variants,
 * which play only when nothing clean exists, product call 2026-11-03).
 */
export function pickJbsouRow(rows: JbsouRow[], want: JbsouWant): JbsouRow | null {
	if (want.id) {
		const byId = rows.find((r) => r.songid === want.id);
		if (byId) return byId;
	}
	if (!want.title || want.idOnly) return null;
	const target = { artist: want.artist || '', title: want.title };
	const named = rows.map((row) => ({ artist: row.artist, title: row.name, row }));
	return rankAutoCandidates(named, target)[0]?.row ?? null;
}

/** Audio extensions a JBSou redirect may legitimately land on (the signed path's only job). */
const AUDIO_PATH_RE = /\.(mp3|m4a|aac|flac|ogg|opus)$/i;

/**
 * Validate + normalize a redirect Location into a playable URL: absolute http(s), https
 * after the mixed-content upgrade (the /api/stream-url idiom), pathname ending in an audio
 * extension. Anything else (an HTML error page, a login wall) → null.
 */
export function normalizeJbsouLocation(location: string | null): string | null {
	if (!location) return null;
	let u: URL;
	try {
		u = new URL(location, JBSOU_BASE);
	} catch {
		return null;
	}
	if (u.protocol === 'http:') u.protocol = 'https:';
	if (u.protocol !== 'https:') return null;
	if (!AUDIO_PATH_RE.test(u.pathname)) return null;
	return u.toString();
}

// --- Cookie session memo (per-isolate, the bilibili stream route's memo idiom) -------------
const COOKIE_TTL_MS = 5 * 60 * 1000;
let cookieMemo: { value: string; at: number } | null = null;

/** TEST-ONLY: clear the memoized cookie so cases cannot leak into each other. */
export function __resetJbsouSession(): void {
	cookieMemo = null;
}

async function fetchFreshCookie(signal?: AbortSignal): Promise<string | null> {
	try {
		const res = await fetchWithRetry(
			JBSOU_BASE,
			{ headers: { 'User-Agent': JBSOU_UA }, signal: combinedSignal(8000, signal) },
			1
		);
		if (!res.ok) return null;
		const cookie = extractMkVisitCookie(await res.text());
		if (cookie) cookieMemo = { value: cookie, at: Date.now() };
		return cookie;
	} catch {
		return null;
	}
}

async function getCookie(forceFresh: boolean, signal?: AbortSignal): Promise<string | null> {
	if (!forceFresh && cookieMemo && Date.now() - cookieMemo.at < COOKIE_TTL_MS) {
		return cookieMemo.value;
	}
	return fetchFreshCookie(signal);
}

async function searchJbsou(
	type: JbsouType,
	input: string,
	cookie: string,
	page: number,
	signal?: AbortSignal
): Promise<JbsouRow[] | null> {
	try {
		const res = await fetchWithRetry(
			JBSOU_BASE,
			{
				method: 'POST',
				headers: {
					'User-Agent': JBSOU_UA,
					'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
					'X-Requested-With': 'XMLHttpRequest',
					Referer: JBSOU_BASE,
					Origin: 'https://www.jbsou.cn',
					Cookie: cookie
				},
				body: new URLSearchParams({ input, filter: 'name', type, page: String(page) }),
				signal: combinedSignal(12000, signal)
			},
			1
		);
		if (!res.ok) return null;
		const body: unknown = await res.json().catch(() => null);
		if (body === null) return null;
		return parseJbsouRows(body);
	} catch {
		return null;
	}
}

/**
 * Search with a live session cookie. A dead search most often means the challenge cookie rotated,
 * so it gets ONE retry with a fresh one. null = the upstream failed; [] = it answered with no rows.
 */
async function searchWithSession(
	type: JbsouType,
	input: string,
	page = 1,
	signal?: AbortSignal
): Promise<{ rows: JbsouRow[]; cookie: string } | null> {
	for (const forceFresh of [false, true]) {
		if (signal?.aborted) return null;
		const cookie = await getCookie(forceFresh, signal);
		if (!cookie) return null;
		const rows = await searchJbsou(type, input, cookie, page, signal);
		if (rows) return { rows, cookie };
		cookieMemo = null;
	}
	return null;
}

/** One page of catalog rows (10 on page 1), or null when the upstream failed. Never throws. */
export async function searchJbsouRows(
	type: JbsouType,
	input: string,
	page = 1,
	signal?: AbortSignal
): Promise<JbsouRow[] | null> {
	return (await searchWithSession(type, input, page, signal))?.rows ?? null;
}

/** The pipe's three outcomes — the route maps them to 200 {url} / 200 {url:null} / 503 so
 *  the client health gate can tell a dead pipe from a live one with no match. */
export type JbsouResolveResult =
	| { kind: 'ok'; url: string }
	| { kind: 'nomatch' }
	| { kind: 'fail' };

/**
 * The full pipe: cookie → search by "title artist" → strict pick → follow the signed path →
 * final CDN URL. Never throws. Bounded: ≤2 homepage fetches, ≤2 search POSTs, 1 redirect fetch,
 * 1 size check (netease only: its paid songs come back as a 30 s clip, which counts as no match).
 */
export async function resolveViaJbsou(
	type: JbsouType,
	want: JbsouWant,
	signal?: AbortSignal
): Promise<JbsouResolveResult> {
	// quick-261102-sdm: search in Simplified (the one identity fold) and warm the fold BEFORE
	// pickJbsouRow keys rows — a cold edge isolate otherwise keyed 周杰倫 ≠ 周杰伦.
	const input = `${await foldScriptReady(want.title)} ${await foldScriptReady(want.artist)}`.trim();
	if (!input) return { kind: 'fail' };

	const found = await searchWithSession(type, input, 1, signal);
	if (!found) return { kind: 'fail' };
	const row = pickJbsouRow(found.rows, want);
	if (!row) return { kind: 'nomatch' };

	try {
		const signed = new URL(row.urlPath, JBSOU_BASE).toString();
		const res = await fetchWithRetry(
			signed,
			{
				redirect: 'manual', // we want the Location, never the bytes (stream-url idiom)
				headers: { 'User-Agent': JBSOU_UA, Cookie: found.cookie },
				signal: combinedSignal(8000, signal)
			},
			1
		);
		await res.body?.cancel().catch(() => {});
		const final = normalizeJbsouLocation(res.headers.get('location'));
		// A matched row whose signed path does not land on audio is an upstream failure
		// shape (dead sign / login wall), not a no-match.
		if (!final) return { kind: 'fail' };
		if (type === 'netease' && (await isClip(final, want.seconds))) return { kind: 'nomatch' };
		return { kind: 'ok', url: final };
	} catch {
		return { kind: 'fail' };
	}
}
