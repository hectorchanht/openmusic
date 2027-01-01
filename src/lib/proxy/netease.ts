// Netease edge code: the search chain behind /api/netease/search, the second audio resolver behind
// /api/stream-url, and the catch-all adapter for /api/netease/url and /api/netease/lrc.
//
// WHY the search moved (2026-12-31): the Meting host (api.qijieya.cn) answers 200 `[]` to every
// search, while its url, lrc and pic types still work. So only the search left it.
//
// SEARCH UPSTREAMS: music.163.com cloudsearch (official, keyless, with album, cover and length),
// then JBSou's netease rows (names only) when that one fails or is refused.
import { combinedSignal } from '$lib/services/abort-signal';
import { fetchWithRetry } from './http';
import { isClip } from './clip';
import { normalizeJbsouLocation, searchJbsouRows } from './jbsou';
import type { ProxyAdapter, Env } from './proxy-types';
import { NETEASE_IMAGE_HOSTS, safeImageUrl } from './safe-image-url';

export interface NeteaseRow {
	id: string;
	name: string;
	artist: string;
	album: string;
	pic: string | null;
	/** Seconds; absent when the upstream reports none. */
	duration?: number;
}

const CLOUDSEARCH = 'https://music.163.com/api/cloudsearch/pc';
const OFFICIAL_MS = 3000;
const JBSOU_MS = 4000;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

async function officialRows(query: string, limit: number, signal: AbortSignal): Promise<NeteaseRow[] | null> {
	try {
		const q = new URLSearchParams({ s: query, type: '1', offset: '0', limit: String(limit) });
		const res = await fetchWithRetry(`${CLOUDSEARCH}?${q}`, { headers: { Referer: 'https://music.163.com/' }, signal }, 0);
		const body = (await res.json()) as {
			code?: number;
			result?: { songs?: unknown; songCount?: number };
		} | null;
		// A refused IP answers 200 with another code, or an encrypted string for `result`.
		if (!res.ok || body?.code !== 200 || !body.result || typeof body.result !== 'object') return null;
		if (!Array.isArray(body.result.songs)) return body.result.songCount === 0 ? [] : null;
		return (
			body.result.songs as {
				id?: unknown;
				name?: unknown;
				dt?: unknown;
				ar?: { name?: unknown }[];
				al?: { name?: unknown; picUrl?: unknown };
			}[]
		).map((r) => {
			const pic = safeImageUrl(str(r?.al?.picUrl).replace(/^http:/i, 'https:'), NETEASE_IMAGE_HOSTS);
			const seconds = Number(r?.dt) / 1000;
			return {
				id: String(r?.id ?? ''),
				name: str(r?.name),
				artist: (r?.ar ?? []).map((a) => str(a?.name)).filter(Boolean).join('/'),
				album: str(r?.al?.name),
				pic: pic && `${pic}?param=300y300`,
				...(seconds > 0 ? { duration: seconds } : {})
			};
		});
	} catch {
		return null;
	}
}

/** Search Netease. [] = answered with nothing; null = every upstream failed. Never throws. */
export async function searchNetease(query: string, limit = 10, signal?: AbortSignal): Promise<NeteaseRow[] | null> {
	const q = query.trim();
	if (!q) return [];
	const n = Math.min(100, Math.max(1, Math.floor(limit) || 10));
	const official = await officialRows(q, n, combinedSignal(OFFICIAL_MS, signal));
	const rows =
		official ??
		(await searchJbsouRows('netease', q, 1, combinedSignal(JBSOU_MS, signal)))?.map((r) => ({
			id: r.songid,
			name: r.name,
			artist: r.artist,
			album: '',
			pic: null
		})) ??
		null;
	return rows && rows.filter((r) => /^\d+$/.test(r.id)).slice(0, n);
}

/**
 * The second audio resolver: api.byfuns.top answers a song id with the Netease CDN link as plain text.
 * It has the whole file for paid songs, where the Meting host gives no link (measured 2027-01-01: 7 of 7,
 * 320 kbit/s). null = no link, a link to somewhere else, or a clip. Never throws.
 */
export async function resolveNeteaseSecond(id: string, seconds?: number): Promise<string | null> {
	if (!/^\d+$/.test(id)) return null;
	try {
		const res = await fetchWithRetry(
			`https://api.byfuns.top/1/?id=${id}&level=exhigh`,
			{ redirect: 'manual', signal: AbortSignal.timeout(6000) },
			0
		);
		const url = res.ok ? normalizeJbsouLocation((await res.text()).trim()) : null;
		if (!url || !new URL(url).hostname.endsWith('.music.126.net')) return null;
		return (await isClip(url, seconds)) ? null : url;
	} catch {
		return null;
	}
}

const METING_BASE = 'https://api.qijieya.cn/meting/';

// The Meting `type` values the catch-all forwards. `path` is the [...path] segment after
// /api/netease/ ("url" or "lrc"); search has its own route.
const ALLOWED_TYPES = new Set(['url', 'lrc']);

export const neteaseProxy: ProxyAdapter = {
	id: 'netease',
	streamsAudio: (type) => type === 'url',
	buildUrl(path: string, searchParams: URLSearchParams, _env: Env | undefined): string {
		const type = path.replace(/^\/+|\/+$/g, '');
		if (!ALLOWED_TYPES.has(type)) {
			throw new Error(`netease: unsupported path "${type}"`);
		}

		const upstream = new URL(METING_BASE);
		upstream.searchParams.set('server', 'netease');
		upstream.searchParams.set('type', type);
		const id = searchParams.get('id');
		if (id !== null) upstream.searchParams.set('id', id);
		return upstream.toString();
	}
};
