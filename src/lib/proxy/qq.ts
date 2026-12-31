// QQ edge chain: search and song detail behind /api/qq/search and /api/qq/detail.
//
// WHY (2026-12-31): the old single upstream, tang.api.s01s.cn, stopped accepting connections. It
// timed out from our edge, from a home line and from 8 countries, so every QQ search waited 8 s and
// then failed. The bodies keep tang's field names, so saved `qq:<mid>` ids and older app builds
// that call these routes still work.
//
// UPSTREAMS (all keyless):
//  - search  JBSou (10 rows, the pipe that already resolves QQ audio) beside c.y.qq.com smartbox
//            (QQ's own suggest box, 4 songs). They run together and the longer list wins, so one dead
//            host costs its deadline and never the search. QQ's full search API is NOT used: it
//            answers code 2001 with no rows from the second request of an IP on.
//  - detail  u.y.qq.com get_song_detail_yqq (names, album, length) with c.y.qq.com lyrics
//  - audio   none here. The detail carries no play url; $lib/proxy/jbsou.ts resolves it.
import { combinedSignal } from '$lib/services/abort-signal';
import { fetchWithRetry } from './http';
import { searchJbsouRows } from './jbsou';

/** The search row the client adapter and the edge resolver read. */
export interface QqRow {
	song_mid: string;
	song_title: string;
	singer_name: string;
}

/** The detail body, in tang's field names. */
export interface QqDetail {
	song_mid: string;
	song_title: string;
	singer_name: string;
	album_name: string;
	album_pic: string | null;
	song_play_time: number;
	song_h5_url: string;
	song_lyric: string | null;
}

export type QqDetailResult =
	| { kind: 'ok'; detail: QqDetail }
	| { kind: 'unknown' } // QQ has no such song
	| { kind: 'limited' } // QQ refuses this IP for now
	| { kind: 'fail' };

const SMARTBOX = 'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg';
const LYRIC = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg';
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const HEADERS = { Referer: 'https://y.qq.com/' };
/** One leg's deadline. The legs run together, so this is also the longest a search can take. */
const LEG_MS = 4000;
const RATE_LIMITED = 2001;

export const isQqMid = (mid: string): boolean => /^[0-9A-Za-z]{10,20}$/.test(mid);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
	const res = await fetchWithRetry(url, { headers: HEADERS, signal }, 0);
	if (!res.ok) throw new Error(`qq upstream ${res.status}`);
	return res.json();
}

async function smartboxRows(query: string, signal: AbortSignal): Promise<QqRow[] | null> {
	try {
		const body = (await getJson(`${SMARTBOX}?${new URLSearchParams({ format: 'json', key: query })}`, signal)) as {
			data?: { song?: { itemlist?: unknown } };
		} | null;
		const list = body?.data?.song?.itemlist;
		if (!Array.isArray(list)) return null;
		return (list as { mid?: unknown; name?: unknown; singer?: unknown }[]).map((r) => ({
			song_mid: str(r?.mid),
			song_title: str(r?.name),
			singer_name: str(r?.singer)
		}));
	} catch {
		return null;
	}
}

async function jbsouRows(query: string, page: number, signal: AbortSignal): Promise<QqRow[] | null> {
	const rows = await searchJbsouRows('qq', query, page, signal);
	return rows && rows.map((r) => ({ song_mid: r.songid, song_title: r.name, singer_name: r.artist }));
}

/**
 * Search QQ. [] = an upstream answered and has nothing; null = every upstream failed, so the caller
 * must not store it as "not on QQ". More than 10 rows costs one more JBSou page. Never throws.
 */
export async function searchQq(query: string, limit = 10, signal?: AbortSignal): Promise<QqRow[] | null> {
	const q = query.trim();
	if (!q) return [];
	const s = combinedSignal(LEG_MS, signal);
	const [first, second, box] = await Promise.all([
		jbsouRows(q, 1, s),
		limit > 10 ? jbsouRows(q, 2, s) : null,
		smartboxRows(q, s)
	]);
	const main = first && [...first, ...(second ?? [])];
	if (!main && !box) return null;
	const seen = new Set<string>();
	return (main?.length ? main : (box ?? []))
		.filter((r) => isQqMid(r.song_mid) && !seen.has(r.song_mid) && seen.add(r.song_mid))
		.slice(0, Math.max(1, limit));
}

async function fetchLyric(mid: string, signal: AbortSignal): Promise<string | null> {
	try {
		const q = new URLSearchParams({ songmid: mid, format: 'json', nobase64: '1' });
		return str(((await getJson(`${LYRIC}?${q}`, signal)) as { lyric?: unknown } | null)?.lyric) || null;
	} catch {
		return null; // the song still plays, and the player looks lyrics up elsewhere
	}
}

/** Names, album art, length and lyrics of one song. Never throws. */
export async function fetchQqDetail(mid: string, signal?: AbortSignal): Promise<QqDetailResult> {
	if (!isQqMid(mid)) return { kind: 'unknown' };
	const s = combinedSignal(LEG_MS, signal);
	const lyric = fetchLyric(mid, s);
	try {
		const data = JSON.stringify({
			comm: { ct: '19', cv: '1859' },
			req: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: mid } }
		});
		const body = (await getJson(`${MUSICU}?${new URLSearchParams({ data })}`, s)) as {
			req?: {
				code?: number;
				data?: {
					track_info?: {
						mid?: unknown;
						name?: unknown;
						interval?: unknown;
						album?: { mid?: unknown; name?: unknown };
						singer?: { name?: unknown }[];
					};
				};
			};
		} | null;
		if (body?.req?.code === RATE_LIMITED) return { kind: 'limited' };
		if (body?.req?.code === 404) return { kind: 'unknown' };
		const t = body?.req?.data?.track_info;
		if (!t || str(t.mid) !== mid) return { kind: 'fail' };
		const albumMid = str(t.album?.mid);
		return {
			kind: 'ok',
			detail: {
				song_mid: mid,
				song_title: str(t.name),
				singer_name: (t.singer ?? []).map((a) => str(a?.name)).filter(Boolean).join('/'),
				album_name: str(t.album?.name),
				album_pic: isQqMid(albumMid) ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` : null,
				song_play_time: Number(t.interval) || 0,
				song_h5_url: `https://y.qq.com/n/ryqq/songDetail/${mid}`,
				song_lyric: await lyric
			}
		};
	} catch {
		return { kind: 'fail' };
	}
}
