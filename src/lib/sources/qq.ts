// QQ Music client adapter — real port (plan 01-02) of searchQQ (legacy:2041-2120) +
// fetchQQDetails incl. pickBestPlayUrl (legacy:2311-2396). The registry already
// enumerates this entry, so 01-02 touches NO shared code (DATA-04).
//
// Differences from the monolith (intentional, mirroring netease.ts):
//   - search and detail call our own /api/qq routes ($lib/proxy/qq.ts). The detail carries names,
//     cover, length and lyrics; the play url comes from the JBSou pipe (see resolve below)
//   - emits the canonical COLON-form uid `qq:<song_mid>` (D-10), not the hyphen form
//   - on contract drift (body that is neither a bare array nor {data:[]}) it THROWS so
//     catalog's Promise.allSettled records a typed per-source error, instead of the
//     monolith's swallow-and-return-0 (legacy:2056)
//   - on a failed detail resolve it leaves detailsLoaded=false so the next play retries
//     (legacy:2392-2395 — preserved verbatim in intent)
import type { SourceAdapter, Track } from './types';
import { makeUid } from './types';
import { inferQualityFromUrl } from '../services/lrc';
import { apiFetch } from '../services/api-base';
import { fetchJbsouStreamUrl } from '../services/jbsou-fallback';
import { effectiveQuality } from './quality';
import { settings, type DefaultQuality } from '$lib/stores/settings.svelte';

// QQ search row shape from /api/qq/search (fields we read).
interface QQSearchItem {
	song_mid?: string;
	song_title?: string;
	singer_name?: string;
	pay?: string | null;
}

// QQ detail object shape from /api/qq/detail (fields we read).
interface QQDetailItem {
	song_mid?: string;
	song_title?: string;
	song_name?: string;
	singer_name?: string;
	album_name?: string;
	album_title?: string;
	album_pic?: string;
	singer_pic?: string;
	song_h5_url?: string;
	/** Track length in SECONDS (detail body). The search list carries no length, so
	 *  this is the only QQ surface that reports duration — mapped onto Track.duration. */
	song_play_time?: number;
	song_lyric?: string;
	lyric?: string;
	vip?: string | number;
	song_play_url_sq?: string;
	song_play_url_pq?: string;
	song_play_url_accom?: string;
	song_play_url_hq?: string;
	song_play_url_standard?: string;
	song_play_url_fq?: string;
	song_play_url?: string;
	kbps_sq?: string;
	kbps_pq?: string;
	kbps_accom?: string;
	kbps_hq?: string;
	kbps_standard?: string;
	kbps_fq?: string;
}

interface BestPlayUrl {
	url: string | null;
	tag: string | null;
	label: string | null;
	text: string | null;
}

/**
 * quick-260629-nyl Task 3: tolerant QQ lyric read. Primary path is the verbatim
 * `song_lyric || lyric` string read (legacy:2369 — confirmed live as the timestamped LRC for popular
 * tracks). Widened defensively so a future nesting under those keys (`{lyric}`/`{lrc}` objects) is also
 * picked up WITHOUT dropping the old keys. Never throws; returns null on a true miss.
 */
function pickQqLyric(d: QQDetailItem): string | null {
	const view = d as unknown as Record<string, unknown>;
	const fromKey = (raw: unknown): string | null => {
		if (typeof raw === 'string') return raw.trim() ? raw : null;
		if (raw && typeof raw === 'object') {
			const o = raw as Record<string, unknown>;
			const nested =
				(typeof o.lyric === 'string' ? o.lyric : null) ||
				(typeof o.lrc === 'string' ? o.lrc : null);
			return nested && nested.trim() ? nested : null;
		}
		return null;
	};
	return fromKey(view.song_lyric) || fromKey(view.lyric) || null;
}

/** 32-D-05: an http picture or audio url is mixed-content-BLOCKED on our https origin, and these
 *  hosts serve https too. An already-https url passes through byte-identical. */
function https(url: string | null): string | null {
	return url ? url.replace(/^http:\/\//i, 'https://') : url;
}

/**
 * Choose the best-quality play URL.
 *
 * Order: sq > pq > hq > standard > fq > accom > bare fallback. 32-D-18 moved `accom` from its
 * inherited position ABOVE `hq` (legacy:2330-2345 / upstream index.html:2373 — a copy-forward,
 * never a considered choice) down to last among the named tiers. `accom` is 伴奏 — the
 * accompaniment/instrumental mix — so a lossless-first fallthrough could hand the user a karaoke
 * version of the song; and it serves `.ogg`, which iOS Safari's `<audio>` does not decode, which
 * is a guaranteed load failure on the platform CLAUDE.md names first. The `.ogg` half is confirmed
 * and sufficient on its own; the 伴奏 reading is a strong inference, flagged for a listening check
 * in plan 32-08. It keeps an honest `ACCOM` text rather than being presented as an `HQ` tier.
 *
 * Pref promotions (QQ has no request-side bitrate param — a detail body that carries play urls
 * carries every tier, so the ladder ORDER is the only lever; since 2026-12-31 none does):
 *   - `'128'` promotes `song_play_url_standard`. 32-D-04: that tier is MEASURED at 97-98 kbps m4a,
 *     not the "~128kbps / 128–160k band" the superseded D-03 comment claimed.
 *   - `'320'` promotes `song_play_url_hq`. 32-D-04: MEASURED at 193 kbps m4a (AAC) on 3/3 probed
 *     tracks, not "~320k". The rung name is upstream's, the bitrate claim was ours and was wrong.
 *   - `'auto'` never reaches this function: 32-D-02 resolves it to a concrete tier first (below).
 */
function pickBestPlayUrl(d: QQDetailItem, quality?: DefaultQuality): BestPlayUrl {
	// 32-D-05: ONE return boundary, so every rung is https-upgraded and no future rung can be
	// added past the guard (same "one guard where every branch routes through" placement as
	// blob-store's MIN_BLOB_BYTES floor).
	const best = pickTier(d, quality);
	return { ...best, url: https(best.url) };
}

/** The tier ladder itself — returns the RAW upstream url; `pickBestPlayUrl` https-upgrades it. */
function pickTier(d: QQDetailItem, quality?: DefaultQuality): BestPlayUrl {
	// D-03: absent an explicit per-call tier, read the user's streaming pref. WR-07: the
	// download path now passes settings.downloadQuality explicitly instead of temporarily
	// mutating settings.defaultQuality (which raced concurrent playback resolves).
	// 32-D-02: resolve `'auto'` to a concrete tier BEFORE any branch runs — the shipped default is
	// now `'auto'`, and without this qq would fall straight through to the lossless-first ladder on
	// a metered connection. `effectiveQuality` returns `Exclude<DefaultQuality,'auto'>`, so the
	// compiler proves the branches below never see `'auto'`. The cellular case then reuses the
	// EXISTING WR-03 `'320'`→hq promotion verbatim — zero new branches in this function.
	const pref = effectiveQuality(quality ?? settings.defaultQuality);
	if (pref === '128' && d.song_play_url_standard) {
		return {
			url: d.song_play_url_standard,
			tag: 'standard',
			label: 'STD',
			text: `STD ${d.kbps_standard || ''}`.trim()
		};
	}
	// WR-03: '320' pref → promote HQ ahead of the lossless-first ladder, mirroring the '128'→STD
	// promotion above and JOOX's pickByQualityPref 320 handling. 32-D-04: the tier is measured at
	// 193 kbps m4a (AAC), NOT the "~320k" this comment used to claim.
	if (pref === '320' && d.song_play_url_hq) {
		return {
			url: d.song_play_url_hq,
			tag: 'hq',
			label: 'HQ',
			text: `HQ ${d.kbps_hq || ''}`.trim()
		};
	}

	// lossless
	if (d.song_play_url_sq)
		return { url: d.song_play_url_sq, tag: 'lossless', label: 'LOSSLESS', text: `SQ ${d.kbps_sq || ''}`.trim() };
	if (d.song_play_url_pq)
		return { url: d.song_play_url_pq, tag: 'lossless', label: 'LOSSLESS', text: `PQ ${d.kbps_pq || ''}`.trim() };

	// other variants
	if (d.song_play_url_hq)
		return { url: d.song_play_url_hq, tag: 'hq', label: 'HQ', text: `HQ ${d.kbps_hq || ''}`.trim() };

	if (d.song_play_url_standard)
		return { url: d.song_play_url_standard, tag: 'standard', label: 'STD', text: `STD ${d.kbps_standard || ''}`.trim() };
	if (d.song_play_url_fq)
		return { url: d.song_play_url_fq, tag: 'low', label: 'LOW', text: `FQ ${d.kbps_fq || ''}`.trim() };

	// 32-D-18: accom LAST among the named tiers (was above hq, legacy:2330-2345 verbatim). It is a
	// different MIX (伴奏) in a container iOS Safari cannot decode — a last resort ahead of the bare
	// url, never a quality tier. Label reads LOW/ACCOM so the pill never claims HQ for an instrumental.
	if (d.song_play_url_accom)
		return { url: d.song_play_url_accom, tag: 'low', label: 'ACCOM', text: `ACCOM ${d.kbps_accom || ''}`.trim() };

	// fallback
	if (d.song_play_url) return { url: d.song_play_url, tag: null, label: null, text: null };

	return { url: null, tag: null, label: null, text: null };
}

/**
 * QQ refuses our edge for now (/api/qq/detail answers 429). Typed so the album download can
 * back off on it; every other caller (play, prefetch, fallback) sees an ordinary rejection and its
 * existing cross-source path runs unchanged. Deliberately NO sleep-and-retry in the adapter: on the
 * click-to-play path a wait is strictly worse than the player's runFallback.
 */
export class QqRateLimitedError extends Error {
	override name = 'QqRateLimitedError';
}

/** instanceof OR name, so a cross-realm / mocked instance still matches. */
export function isQqRateLimited(e: unknown): boolean {
	return e instanceof QqRateLimitedError || (e instanceof Error && e.name === 'QqRateLimitedError');
}

/** The detail body for `mid`. NEVER throws: an abort, a failure or an unknown song is null. */
async function fetchQqDetail(mid: string, signal: AbortSignal): Promise<QQDetailItem | null | 'rate-limited'> {
	try {
		const res = await apiFetch(`/api/qq/detail?mid=${encodeURIComponent(mid)}`, { signal });
		if (res.status === 429) return 'rate-limited';
		return res.ok ? ((await res.json()) as QQDetailItem | null) : null;
	} catch {
		return null;
	}
}

/** Only the picture of `mid`, for the cover search: a full resolve would also fetch an audio url.
 *  Throws when the detail call failed, so the caller's health gate can count it. */
export async function qqCover(mid: string, signal: AbortSignal): Promise<string | null> {
	const d = await fetchQqDetail(mid, signal);
	if (!d || d === 'rate-limited') throw new Error('qq detail error (no cover)');
	return https(d.album_pic || d.singer_pic || null);
}

export const qq: SourceAdapter = {
	id: 'qq',
	// quick-261122-wsp: page = limit multiplier (rows 1…10×page) — see SourceAdapter.pagination.
	pagination: 'superset',
	label: 'QQ 音乐',
	enabledByDefault: true,

	async search(keyword: string, page: number, signal: AbortSignal): Promise<Track[]> {
		// Pagination by limit-multiplication, mirroring netease (page→limit cap).
		const requestLimit = Math.max(1, page || 1) * Math.max(1, 10);
		const path = `/api/qq/search?msg=${encodeURIComponent(keyword)}&limit=${requestLimit}`;

		const res = await apiFetch(path, { signal });
		const json: unknown = await res.json();

		// 兼容：既支持直接数组，也支持 { data: [...] } 这种包装 — PORTED VERBATIM (legacy:2055).
		const data = Array.isArray(json)
			? json
			: Array.isArray((json as { data?: unknown })?.data)
				? (json as { data: unknown[] }).data
				: null;
		// Contract-drift guard: a body that is neither a bare array nor {data:[]} (e.g. an
		// HTML error page) must THROW so the fan-out records a typed per-source error
		// rather than silently returning 0 (the monolith swallowed; we surface — Pitfall 5).
		if (data === null) {
			throw new Error('qq: contract-drift (expected array or {data:[]} search body)');
		}

		const list = (data as QQSearchItem[]).slice(0, requestLimit);
		const tracks: Track[] = [];
		list.forEach((it, idx) => {
			// 新接口里唯一标识是 song_mid (legacy:2062-2064).
			const mid = it.song_mid;
			if (!mid) return;

			const indexInList = idx + 1; // 1-based: qqIndex / displayIndex (ORDERING ONLY).
			tracks.push({
				uid: makeUid('qq', mid),
				source: 'qq',
				songid: mid,
				title: it.song_title || '',
				artist: it.singer_name || '',
				album: '',
				cover: null, // 新接口没给封面 — search returns no cover.
				audioUrl: null, // 搜索阶段没有 url 和 lrc — no audio/lrc at search time.
				lrc: null,
				lrcUrl: null,
				detailsLoaded: false,
				quality: null,
				qualityLabel: null,
				keyword,
				displayIndex: indexInList,
				// source-specific extras (legacy:2080-2088, 2107-2108):
				qqSearchKey: keyword, // detail re-sends the same msg
				qqIndex: indexInList, // ordering fallback only, NEVER identity (Pitfall 4)
				qqId: mid,
				songMid: mid,
				qqQualityText: it.pay || null,
				pay: it.pay || null
			});
		});
		return tracks;
	},

	async resolve(track: Track, signal: AbortSignal, quality?: DefaultQuality): Promise<Track> {
		// 32-D-09: the `msg` keyword is NO LONGER computed or sent on the detail call. It reverses
		// the legacy:2312-2315 port ("优先用搜索时用过的关键词，保证和原始排序一致"), which is
		// recorded here rather than silently dropped. VERIFIED live: `mid` alone returns the full
		// ladder plus every metadata field, and a deliberately WRONG `msg` with the right `mid`
		// still returns the correct song — the endpoint ignores it. The SEARCH path above still
		// sends `msg` (there it IS the query), and `track.qqSearchKey` is still written at search
		// time; only this usage is gone.

		// 新接口用 mid：优先 qqId/songMid/songid (legacy:2317-2319).
		const mid = (track.qqId || track.songMid || track.songid || '').toString().trim();

		try {
			if (!mid) {
				throw new Error('qq detail error (missing mid)');
			}

			const d = await fetchQqDetail(mid, signal);

			// A superseded resolve must keep rejecting as an ABORT, not as a dead source — otherwise
			// the never-stop ladder would burn a cross-source fallback cycle on a healthy cancel.
			if (!d && signal.aborted) throw new DOMException('Aborted', 'AbortError');

			// 基本校验：必须是对象且有 song_mid (legacy:2352-2355). On a poisoned/empty body we
			// throw — and crucially we do NOT reach the detailsLoaded=true line below. The upstream
			// answers 200 with an ALL-NULL body for an unknown mid (and `vip` is populated even
			// then), so `song_mid` is the only reliable liveness discriminator — never res.ok.
			if (d === 'rate-limited') throw new QqRateLimitedError('qq detail rate-limited');
			if (!d || typeof d !== 'object' || !d.song_mid) {
				throw new Error('qq detail error (invalid response)');
			}

			// 更新基础信息 (legacy:2357-2362).
			// quick-260712-4xg: prefer the existing (picked/search) title so a VersionPicker
			// selection keeps the version's name in now-playing; fall back to detail names only for
			// a title-less stub. Matches netease.resolve (no title overwrite).
			track.title = track.title || d.song_title || d.song_name || '';
			track.artist = d.singer_name || track.artist;
			track.album = d.album_name || d.album_title || track.album || '';
			// media-card-shows-app-icon: older detail bodies hold `http://y.gtimg.cn/...` for album_pic/singer_pic.
			// Left raw, that url reaches player.resolvedCover where it is TRUTHY (so resolveCoverAsync /
			// upgradeCoverAsync / healCover all skip) but NOT https (so buildArtwork emits /favicon.svg) —
			// the OS media card sat on the app icon while the hero painted the same url via Chrome's
			// mixed-content autoupgrade. y.gtimg.cn serves https byte-identical (200 image/jpeg, no
			// referer needed — measured 2026-09-14), so upgrade it here, at the same 32-D-05 boundary
			// the stream url already crosses. Idempotent on an already-https url.
			track.cover = https(d.album_pic || d.singer_pic || null) || track.cover;
			track.pageUrl = d.song_h5_url || track.pageUrl;

			// 播放链接（按优先级挑一个）(legacy:2364-2366). WR-07: per-call quality wins.
			const best = pickBestPlayUrl(d, quality);
			// quick-261006-kiri: a VIP/region-locked detail body can carry full metadata with
			// ZERO playable tiers (every song_play_url_* empty). Returning "success" here used to
			// stamp detailsLoaded=true on a track with no audioUrl, which made player.play() hit
			// its silent `else { return; }` — the user tapped and nothing happened, no fallback, no
			// notice. Throw instead: the catch below keeps detailsLoaded=false (retryable) and the
			// caller routes into the cross-source fallback like any other resolve failure.
			//
			// The play url comes from the JBSou pipe (/api/jbsou/resolve): since 2026-12-31 no detail
			// body carries one, so what was the last resort (quick-261101-jbs) is the normal path. This seam
			// is clean precisely because the detail body is VALID here: metadata is already
			// assigned above, so a rescued URL lands on a fully-formed track, and the throw
			// contract below is untouched on a JBSou miss. The other failure branches stay
			// un-wired on purpose: 'rate-limited' must keep its typed throw (the album
			// download backs off on it) and a null detail body has no verified title/artist
			// to match a JBSou row against.
			let playUrl = best.url;
			if (!playUrl) {
				playUrl = await fetchJbsouStreamUrl('qq', track, signal);
				// A superseded resolve must keep rejecting as an ABORT (the fetchQqDetail idiom).
				if (!playUrl && signal.aborted) throw new DOMException('Aborted', 'AbortError');
				if (!playUrl) {
					throw new Error('qq detail error (no playable url)');
				}
			}
			track.audioUrl = playUrl;

			// 歌词 — inline from the detail body (legacy:2369). quick-260629-nyl Task 3: the
			// detail carries `song_lyric` (timestamped LRC) + `lyric` (plain) for popular tracks,
			// so the existing string reads remain the primary path. Widen DEFENSIVELY (never-throw,
			// optional chaining) so a future nesting (`song_lyric.lyric` / `lyric.lyric` / `lyric.lrc`)
			// is also tolerated WITHOUT dropping the old keys; null only on a true miss.
			track.lrc = pickQqLyric(d) || track.lrc;

			// SRCH-01: track length in seconds from `song_play_time`. T-21-01 tampering guard —
			// coerce to a finite positive number or `undefined`; a non-numeric/negative/zero
			// upstream value never becomes a duration (D-03: 0/unknown is NEVER penalized).
			track.duration =
				typeof d.song_play_time === 'number' && d.song_play_time > 0
					? d.song_play_time
					: undefined;

			// 文本信息 (legacy:2371-2375).
			track.qqQualityText = best.text || (d.vip ? `VIP:${d.vip}` : null) || track.qqQualityText;

			// quality / label：先用我们自己的选择，再用 inferQualityFromUrl 兜底 (legacy:2377-2389).
			// 32-D-19: the url sniff is now a FALLBACK ONLY (`else`), no longer an overwrite. It
			// classifies purely on file extension and labels every non-FLAC url `320K`, so it was
			// relabelling the measured 97 kbps standard tier and the 48 kbps fq tier as 320K — the
			// quality pill reported a tier the user was not receiving. The ladder knows the TRUE tier
			// from which rung it picked, so that value wins. The shared helper itself is deliberately
			// untouched (other sources depend on its guess) — only the CALL is gated.
			if (best.tag && best.label) {
				track.quality = best.tag;
				track.qualityLabel = best.label;
			} else if (track.audioUrl) {
				const q = inferQualityFromUrl(track.audioUrl);
				if (q && q.label) {
					track.quality = q.tag;
					track.qualityLabel = q.label;
				}
			}

			track.detailsLoaded = true;
			return track;
		} catch (e) {
			// 失败的话不要把 detailsLoaded 置 true，下次还有机会重试 (legacy:2392-2395).
			// Re-throw so the caller (playTrack catch / allSettled) records the error, but
			// detailsLoaded stays false so a later play retries.
			throw e instanceof Error ? e : new Error('qq detail error');
		}
	}
};
