// lyric-original — conv-524 (Dawn-App-Playbook §F "Lyric search: original artist, original song,
// rank one"): the external tie-break for a lyric search whose result pool is SPLIT on who the
// original artist is (search-rank lyricOriginalAsk). The metadata source is MusicBrainz's
// first-release-date per recording (/api/musicbrainz/original): the contender with the strictly
// earliest release year of the song is its original. Giants: MusicBrainz's recording model (one
// performer credit + first-release-date per recording); "original" = first released recording.
//
// Rules (no guess):
//  - only the contenders' own recordings of THIS title count (folded titleKey equality, so 當 does
//    not match 當天);
//  - the winner's earliest year must be STRICTLY earlier than every other contender's (a contender
//    MusicBrainz does not know has no date = later); a tie or no data answers null;
//  - the answer is a contender's raw credit, which computeSetContext accepts only if it is still
//    on the pool's contender list.
//
// Cost: one request per (title, contenders) per session (memo) and one MB call per day per edge
// (24h cache). The caller bounds its WAIT, not the request: a slow first answer still lands in the
// memo for the next search of the same line.
import { apiFetch } from '$lib/services/api-base';
import { normField, titleKey } from '$lib/services/dedupe';
import type { MbOriginalBody, MbOriginalRow } from '$lib/proxy/mb-original';

export interface LyricOriginalAsk {
	title: string;
	contenders: { key: string; artist: string }[];
}

const year = (d: string) => Number(d.slice(0, 4));

/** Split a credit phrase into its acts (`李宗盛 & 任賢齊`, `A feat. B`, `A、B`). */
function creditKeys(phrase: string): string[] {
	const parts = phrase.split(/\s*(?:&|＆|、|,|，|\/|;|；|\bfeat\.?|\bft\.?)\s*/i);
	return [normField(phrase), ...parts.map((p) => normField(p))].filter(Boolean);
}

/** PURE: the contender whose earliest dated recording of the title is strictly first, else null. */
export function pickEarliest(ask: LyricOriginalAsk, rows: readonly MbOriginalRow[]): string | null {
	const want = titleKey(ask.title);
	if (!want) return null;
	const best = new Map<string, number>();
	for (const r of rows) {
		if (titleKey(r.t) !== want) continue;
		const y = year(r.d);
		if (!Number.isFinite(y) || y < 1000) continue;
		const keys = creditKeys(r.a);
		for (const c of ask.contenders) {
			// A credit naming the contender only as a guest of a duet still counts — the duet IS
			// their recording; the earliest-year rule then decides.
			if (keys.includes(c.key) && (best.get(c.key) ?? Infinity) > y) best.set(c.key, y);
		}
	}
	let winner: string | null = null;
	let wy = Infinity;
	let runnerUp = Infinity;
	for (const c of ask.contenders) {
		const y = best.get(c.key) ?? Infinity;
		if (y < wy) {
			runnerUp = wy;
			wy = y;
			winner = c.artist;
		} else if (y < runnerUp) runnerUp = y;
	}
	return winner && wy < runnerUp ? winner : null;
}

const memo = new Map<string, Promise<string | null>>();

/** Test seam. */
export function __resetLyricOriginalMemo(): void {
	memo.clear();
}

async function fetchOriginal(ask: LyricOriginalAsk): Promise<string | null> {
	try {
		const qs = new URLSearchParams({ title: ask.title, artists: ask.contenders.map((c) => c.artist).join('|') });
		const res = await apiFetch(`/api/musicbrainz/original?${qs}`);
		if (!res.ok) return null;
		const body = (await res.json()) as MbOriginalBody;
		return pickEarliest(ask, Array.isArray(body?.recordings) ? body.recordings : []);
	} catch {
		return null;
	}
}

/**
 * The split pool's original by first release, or null. Waits at most `waitMs`; never rejects.
 * A null is not memoised (a failed fetch and a no-winner answer look alike; the retry is an
 * edge-cache hit); a winner is.
 */
export function resolveLyricOriginal(ask: LyricOriginalAsk | null, waitMs = 1500): Promise<string | null> {
	if (!ask || ask.contenders.length < 2) return Promise.resolve(null);
	const key = `${titleKey(ask.title)}|${ask.contenders.map((c) => c.key).join(',')}`;
	let p = memo.get(key);
	if (!p) {
		p = fetchOriginal(ask);
		memo.set(key, p);
		void p.then((v) => {
			if (v === null) memo.delete(key);
		});
	}
	return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), waitMs))]);
}
