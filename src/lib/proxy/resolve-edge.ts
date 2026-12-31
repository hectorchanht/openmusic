// Server-side qq resolve for the /api/resolve edge cache (phase 31 31-D-06 / 31-D-10, retargeted
// kuwo → qq by 32-D-01 / 32-D-10).
//
// WHY THIS FILE EXISTS — the anti-poisoning property of the whole feature. The cached entry is
// keyed on normalized TEXT and is SHARED by every requester in the PoP (31-D-10), so the payload
// inside it MUST be derived server-side from the upstream source. If a client could POST a mid,
// one crafted request would change what everyone else in that data center plays — the same
// reasoning `/api/og` already records for its shared, text-keyed resolve entry (T-3uo-03).
// The cost of that guarantee is this small server-side mirror of the qq search contract.
// There is deliberately NO client write path anywhere in the route (T-31-03-03).
//
// WHY KUWO ONLY (Phase 31, superseded — kept because it records what changed and why): kuwo is
// auth-free (no `env`, so no secret is in scope on this route), it is the kuwo-first head of the
// resolve order the app already uses, and it is reachable from the edge.
//
// WHY QQ NOW (32-D-01) — a DELIBERATE supersession of `Skill("spike-findings-openmusic")`'s
// kuwo-first resolution rule, not an oversight:
//  - kuwo tops out at 320k mp3, so "kuwo-first" and "lossless-first" are mutually exclusive. This
//    phase exists to serve lossless, so the head of the resolve order has to be qq.
//  - qq is likewise auth-free (`searchQq` takes no `env`), so the no-secret-in-scope
//    property of this route is unchanged.
//  - the recorded qq flakiness is in SEARCH, not DETAIL: it intermittently returns 0 rows under
//    load with no throw. That is exactly the input this file turns into a NEGATIVE entry, and
//    32-D-10a caps a negative at RESOLVE_TTL_S (900s) with the POST bust retained — so the worst
//    case of the known flakiness is 15 minutes of lossy playback for one song in one PoP, never
//    permanent damage.
//  - the kuwo/netease/joox ladder survives untouched as the FAILURE path (32-D-01, second
//    sentence): a qq outage must degrade quality, never break playback.
//
// BOUNDS (T-31-03-06) — this is a background fill, not the user's hot path: under 32-D-10 it is ONE
// search and no detail call, because `song_mid` is on every qq search row. Since 2026-12-31 that
// search is $lib/proxy/qq.ts, which asks two upstreams at once under one 4 s deadline.
//
// Same `+server.ts`-may-only-export-verbs reason as resolve-cache.ts for living in $lib.
import { searchQq } from './qq';
import { resolveViaJbsou } from './jbsou';
import { rankAutoCandidates } from '$lib/services/song-variant';
import { ensureFoldReady } from '$lib/services/zh-convert';
import { RESOLVE_URL_TTL_S, type ResolveEntry } from './resolve-cache';

/**
 * The clean "qq searched and this song is not there" negative — D-06(c). The caller CACHES this,
 * at the SHORT TTL (32-D-10a): a flaky 0-row qq search is byte-indistinguishable from a genuine
 * miss here, so the protection lives in the write's max-age, never in a reclassification.
 */
const DRY: ResolveEntry = {
	source: null,
	songid: null,
	avail: { qq: 'dry' },
	// 32-D-20: the SEARCH fill never produces a url — resolveUrlOnEdge does, on the route's
	// refresh-on-read. That is what keeps this fill at one search.
	url: null,
	urlExp: null,
	urlQuality: null
};

/**
 * Resolve `artist`/`title` into a cacheable entry using qq alone.
 *
 * Returns an `ok` entry carrying the PERMANENT `song_mid` on a hit, the `dry` entry on a CLEAN
 * no-match (the caller caches it), and `null` on any FAULT — network error, non-ok response,
 * contract drift, malformed JSON, or an abort. A fault must be retried on the next request, NOT
 * pinned (T-31-03-08), so the caller writes nothing when this returns null.
 *
 * NEVER-THROWS at the exported boundary (the house never-throw-service posture).
 */
export async function resolveOnEdge(
	artist: string,
	title: string,
	signal: AbortSignal
): Promise<ResolveEntry | null> {
	try {
		const query = `${artist} ${title}`.trim();
		if (!query || signal.aborted) return null;

		const rows = await searchQq(query, 10, signal);
		if (signal.aborted) return null; // supersedence re-check after every await
		if (rows === null) return null; // every upstream failed: a fault, never "not on QQ"

		// quick-261102-sy0 (DECISIONS.md §3): THE auto-play acceptance — the same gate + ranking the
		// client's fallback / name-stub walk / discovery use. The old first-matchKey-equal pick took
		// `X（鈴聲版）` for `X` (matchKey drops brackets) and refused duet credits.
		await ensureFoldReady(); // quick-261102-sjg: identity keys fold script — never key cold
		const named = rows.map((r) => ({ artist: r.singer_name, title: r.song_title, row: r }));
		const mid = rankAutoCandidates(named, { artist, title })[0]?.row.song_mid;
		// A clean "not here" — genuinely negative, so the caller caches it and the repeat costs zero.
		if (!mid) return DRY;

		// 32-D-10: the mid IS the payload of THIS call. No detail call here — that is what keeps the
		// fill at one search, and the mid is what lets the entry be written permanent.
		// 32-D-20: the url fields are filled LATER and SEPARATELY by resolveUrlOnEdge, scheduled by
		// the route when it serves a hit whose url is absent or stale. Adding a detail call here
		// instead would double the cost of every miss to warm a url nobody has asked for yet.
		return {
			source: 'qq',
			songid: mid,
			avail: { qq: 'ok' },
			url: null,
			urlExp: null,
			urlQuality: null
		};
	} catch {
		// Any throw (network, abort, malformed JSON, an unsupported buildUrl path) is a FAULT.
		return null;
	}
}


/**
 * 32-D-20 — the ONE server-side producer of the entry's `url`: the mid already in hand becomes a
 * playable https url plus the time it stops being trusted. JBSou resolves it (2026-12-31), the same
 * pipe the client's qq adapter ends on, so a cached url and a fresh resolve play the same file.
 *
 * This lives edge-side for the same anti-poisoning reason as `resolveOnEdge` (T-31-03-03): the
 * entry is shared, text-keyed PoP data, so a client-supplied url would change what everyone else
 * plays. There is still deliberately NO client write path anywhere in the route.
 *
 * Only a row with this exact mid may lend its url: the entry's songid says which song it is.
 *
 * NEVER-THROWS: every failure returns null, and the caller then writes NOTHING — a fault is retried
 * on the next read rather than pinned (the fill's FAULT rule).
 */
export async function resolveUrlOnEdge(
	mid: string,
	artist: string,
	title: string,
	signal: AbortSignal
): Promise<Pick<ResolveEntry, 'url' | 'urlExp' | 'urlQuality'> | null> {
	const id = (mid ?? '').trim();
	if (!id || signal.aborted) return null;
	try {
		const found = await resolveViaJbsou('qq', { id, title, artist, idOnly: true }, signal);
		if (found.kind !== 'ok' || signal.aborted) return null;
		return {
			url: found.url,
			urlExp: Date.now() + RESOLVE_URL_TTL_S * 1000,
			// What the lossless preference resolves to on qq today, as on the client: the best file
			// JBSou has. The tag lets a caller on a smaller tier refuse it.
			urlQuality: 'lossless'
		};
	} catch {
		return null;
	}
}
