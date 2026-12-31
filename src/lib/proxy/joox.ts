// JOOX proxy adapter — real upstream URL build with server-side token injection
// (Task 2, plan 01-03). This is the ONLY proxy that reads `env`: it relocates the
// formerly-hardcoded client token (legacy/index.html:2165) into platform.env.JOOX_TOKEN
// and injects it into the upstream URL on the Cloudflare edge (success criterion #2 /
// DATA-02 / threat T-01-04). The token therefore never appears in the client bundle nor
// in any /api/* request the browser makes.
//
// Upstream (legacy/index.html:2170 search, 2426 detail):
//   search: apicx.asia/api/joox_music?msg={kw}&token={JOOX_TOKEN}&br={JOOX_BR}
//   detail: apicx.asia/api/joox_music?msg={kw}&n={n}&token={JOOX_TOKEN}&br={JOOX_BR}
//
// Security note (V7 / threat T-01-07): this module NEVER logs the token or the signed
// upstream URL. Do not add console.log of `env`, the token, or the built URL here.
//
// TWO UPSTREAMS (2026-12-31): apicx.asia accepts connections and then never answers, so
// /api/joox/search was a 500 after 9 s. searchJoox / fetchJooxDetail at the end of this file ask
// apicx first and GD音乐台 (the host of our gdnetease source, same JOOX catalog, no token) when it
// gives no answer. The bodies keep apicx's shape, so older app builds that call the routes work too.
import type { ProxyAdapter, Env } from './proxy-types';
import { fetchWithRetry } from './http';
import { edgeCache, ownOriginCacheKey } from './edge-cache';
import { retryAfterSeconds, upstreamThrottle } from './upstream-throttle';

const JOOX_BASE = 'https://apicx.asia/api/joox_music';

// JOOX_BR is a non-secret tuning constant (bitrate tier), kept server-side per
// PATTERNS lines 302-303. 4 maps to the Atmos/lossless-priority tier set the client's
// pickJooxPlayUrl expects (legacy/index.html:2166).
const JOOX_BR = 4;

// The /api/joox/<path> segments this proxy understands.
const ALLOWED_PATHS = new Set(['search', 'detail']);

export const jooxProxy: ProxyAdapter = {
	id: 'joox',
	buildUrl(path: string, searchParams: URLSearchParams, env: Env | undefined): string {
		// Relocated secret: the token comes ONLY from platform.env, never a constant.
		// A missing token is a typed config error — we refuse to emit `token=undefined`,
		// which would silently 401 upstream and could mask a misconfiguration.
		const token = env?.JOOX_TOKEN;
		if (!token) {
			throw new Error('joox: missing JOOX_TOKEN in platform.env (server config error)');
		}

		const type = (path || 'search').replace(/^\/+|\/+$/g, '');
		if (!ALLOWED_PATHS.has(type)) {
			throw new Error(`joox: unsupported path "${type}"`);
		}

		const upstream = new URL(JOOX_BASE);

		// Forward the client-supplied keyword. The client never sends token/br.
		const msg = searchParams.get('msg');
		if (msg !== null) upstream.searchParams.set('msg', msg);

		// Detail is keyed by the positional `n` upstream (the client re-validates the
		// returned identity — see src/lib/sources/joox.ts). Forward it when present.
		if (type === 'detail') {
			const n = searchParams.get('n');
			if (n !== null) upstream.searchParams.set('n', n);
		}

		// Inject the secret + non-secret bitrate tier server-side.
		upstream.searchParams.set('token', token);
		upstream.searchParams.set('br', String(JOOX_BR));

		return upstream.toString();
	}
};

/** 'unknown' = no such song, 'limited' = GD throttles our IPs for now, 'fail' = no upstream answered. */
export type JooxResult = { kind: 'ok'; body: unknown } | { kind: 'unknown' | 'limited' | 'fail' };

const GD_BASE = 'https://music-api.gdstudio.xyz/api.php';
/** gdnetease asks the same host, so one 429 parks both. */
const GD_KEY = 'gdnetease';
const APICX_KEY = 'joox-apicx';
/** After apicx fails to answer, this isolate leaves it alone for this long. */
const APICX_PARK_S = 300;
const LEG_MS = 5000;
const ROWS_TTL = 300;

/** apicx's JSON, or null when it gave no usable answer. */
async function askApicx(path: string, params: URLSearchParams, env: Env | undefined): Promise<{ data?: unknown } | null> {
	if (upstreamThrottle.remaining(APICX_KEY) > 0) return null;
	let url: string;
	try {
		url = jooxProxy.buildUrl(path, params, env);
	} catch {
		return null; // no token: GD needs none
	}
	try {
		const res = await fetchWithRetry(url, { signal: AbortSignal.timeout(LEG_MS) }, 0);
		if (!res.ok) throw new Error(`apicx ${res.status}`);
		const json = (await res.json()) as { code?: unknown; data?: unknown } | null;
		return json?.code === 200 ? json : null;
	} catch {
		upstreamThrottle.trip(APICX_KEY, APICX_PARK_S);
		return null;
	}
}

class Limited extends Error {}

async function askGd(params: Record<string, string>): Promise<unknown> {
	if (upstreamThrottle.remaining(GD_KEY) > 0) throw new Limited();
	const url = `${GD_BASE}?${new URLSearchParams({ source: 'joox', ...params })}`;
	const res = await fetchWithRetry(url, { signal: AbortSignal.timeout(LEG_MS) }, 0);
	if (res.status === 429) {
		upstreamThrottle.trip(GD_KEY, retryAfterSeconds(res.headers.get('retry-after')));
		throw new Limited();
	}
	if (!res.ok) throw new Error(`gd ${res.status}`);
	return res.json();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One search row in apicx's field names. GD has one id, so both identity fields carry it. */
interface Row {
	songmid: string;
	'歌曲ID': string;
	'歌曲名称': string;
	'歌手': string;
	'专辑': string;
}

/** GD's rows for the words, edge-cached: a detail call counts its `n` in the same list. */
async function gdRows(msg: string): Promise<Row[]> {
	const cache = edgeCache();
	const key = ownOriginCacheKey(`https://openmusic.lol/api/joox/gd-rows?${new URLSearchParams({ msg })}`);
	const hit = await cache?.match(key);
	if (hit) return hit.json();
	const json = await askGd({ types: 'search', name: msg, count: '20', pages: '1' });
	if (!Array.isArray(json)) throw new Error('gd: not a list');
	const rows = (json as { id?: unknown; name?: unknown; artist?: unknown; album?: unknown }[])
		.map((r) => ({
			songmid: str(r?.id),
			'歌曲ID': str(r?.id),
			'歌曲名称': str(r?.name),
			'歌手': Array.isArray(r?.artist) ? r.artist.map(str).filter(Boolean).join('/') : str(r?.artist),
			'专辑': str(r?.album)
		}))
		.filter((r) => r.songmid && r['歌曲名称']);
	await cache?.put(key, new Response(JSON.stringify(rows), { headers: { 'Cache-Control': `public, max-age=${ROWS_TTL}` } }));
	return rows;
}

const failure = (e: unknown): JooxResult => ({ kind: e instanceof Limited ? 'limited' : 'fail' });

/** Search JOOX. Never throws. */
export async function searchJoox(params: URLSearchParams, env: Env | undefined): Promise<JooxResult> {
	const msg = params.get('msg')?.trim() ?? '';
	if (!msg) return { kind: 'ok', body: { code: 200, data: { songs: [] } } };
	const apicx = await askApicx('search', params, env);
	if (Array.isArray((apicx?.data as { songs?: unknown } | undefined)?.songs)) return { kind: 'ok', body: apicx };
	try {
		return { kind: 'ok', body: { code: 200, data: { songs: await gdRows(msg) } } };
	} catch (e) {
		return failure(e);
	}
}

/** The `n`th song of a search with its lyrics and play urls. Never throws. */
export async function fetchJooxDetail(params: URLSearchParams, env: Env | undefined): Promise<JooxResult> {
	const msg = params.get('msg')?.trim() ?? '';
	if (!msg) return { kind: 'unknown' };
	const apicx = await askApicx('detail', params, env);
	if (apicx?.data) return { kind: 'ok', body: apicx };
	try {
		const row = (await gdRows(msg))[(Number(params.get('n')) || 1) - 1];
		if (!row) return { kind: 'unknown' };
		const [play, lyric] = await Promise.all([
			askGd({ types: 'url', id: row.songmid, br: '320' }) as Promise<{ url?: unknown; br?: unknown } | null>,
			// the song still plays without them, and the player looks lyrics up elsewhere
			askGd({ types: 'lyric', id: row.songmid }).catch(() => null) as Promise<{ lyric?: unknown } | null>
		]);
		const url = str(play?.url).replace(/^http:/, 'https:');
		if (!url.startsWith('https://')) return { kind: 'fail' };
		const tier = Number(play?.br) >= 320 ? 'MP3 320' : 'MP3 128';
		return { kind: 'ok', body: { code: 200, data: { ...row, '歌词内容': str(lyric?.lyric), '播放链接': { [tier]: url } } } };
	} catch (e) {
		return failure(e);
	}
}
