// cover-heal — THE app-wide cover self-heal + retry, living in the shared cover layer (the tunnel).
//
// quick-261130-heal (Hector 2026-11-21 07:05 scope correction: "你全個檔都需要做依啲嘢"): dead-cover
// healing and miss retry are properties of the SHARED cover layer, not of a surface. Every cover
// surface renders through CoverArt; a surface that knows which song a tile is passes that identity
// as CoverArt's `heal` prop and gets both behaviours for free — no surface owns heal logic, a retry
// loop, or a fetch pool of its own (ONE FUNCTION, ONE PATH).
//
//   reportCoverFailure(id, url) — a tile's <img> errored / stalled:
//     1. the url is marked dead in the session registry (every auto rung of pickRowCover skips it);
//     2. if the shared cache (either layer) holds that url (any rendered size of it), it is evicted
//        so the dead art stops winning rung 2 on EVERY surface;
//     3. the song is submitted ONCE per (song, url) to the ONE capped backfillCovers pass, with
//        `verify: probeCoverImage` — only a probe-verified winner is committed (never the dead url,
//        never an unverified one: the 2026-10-20 healCover lesson). A hit lands in the shared cache
//        + bumpCoverVersion, so it mirrors to every surface showing that song.
//
//   watchCoverMiss(id) — a tile is showing the gradient for a song (no cover, or its cover died):
//     when ANY surface's backfill pass misses that song, a retry is scheduled for the moment the
//     5-min negative-miss memo lapses. At that point, if the song is still on screen and still
//     uncached, it re-enters the ONE pass (at most one retry per TTL window per song — the retry's
//     own miss re-arms the next window). Unwatching (unmount / row leaves) cancels the retry and
//     aborts an in-flight retry pass whose songs all left the screen.
//
// Anti-flood (T-26-10-01): every network call still goes through backfillCovers (CAP 6 in flight,
// skip-cached, negative-miss memo, apiFetch governor below it), and each pass is capped at
// HEAL_PASS_MAX songs. A burst of failures in one frame coalesces into ONE pass.

import { backfillCovers, onCoverMiss, coverMissAt, COVER_MISS_TTL_MS, type CoverNeed } from '$lib/services/cover-backfill';
import { coverCacheKey, getCachedCover, getCachedCoverByUid } from '$lib/services/cover-cache';
import { markCoverUrlDead } from '$lib/services/dead-cover-urls';
import { probeCoverImage } from '$lib/services/cover-probe';
import { sizedCover, ROW_COVER_PX, TILE_COVER_PX } from '$lib/services/cover-size';
import { UPNEXT_COVER_MAX } from '$lib/services/upnext-covers';
import { removeCoverBoth, bumpCoverVersion } from '$lib/stores/cover-version.svelte';

/** The song a cover tile is showing. `uid` is optional (discovery stubs carry none). */
export interface CoverIdentity {
	uid?: string | null;
	artist: string;
	title: string;
}

/** Most songs one heal/retry pass submits — the same cap as the Up-Next pane's own pass. */
export const HEAL_PASS_MAX = UPNEXT_COVER_MAX;

type Deps = {
	backfill: typeof backfillCovers;
	verify: (url: string) => Promise<boolean>;
	now: () => number;
};
const deps: Deps = { backfill: backfillCovers, verify: (u) => probeCoverImage(u), now: () => Date.now() };

/** TEST-ONLY: swap the pool / probe / clock. Returns the restore. */
export function __setCoverHealDeps(d: Partial<Deps>): () => void {
	const prev = { ...deps };
	Object.assign(deps, d);
	return () => Object.assign(deps, prev);
}

function keyOf(id: CoverIdentity): string {
	return coverCacheKey(id.artist ?? '', id.title ?? '');
}
function needOf(id: CoverIdentity): CoverNeed {
	return id.uid ? { artist: id.artist, title: id.title, uid: id.uid } : { artist: id.artist, title: id.title };
}
function isCached(n: CoverNeed): boolean {
	return !!getCachedCover(n.artist, n.title) || (!!n.uid && !!getCachedCoverByUid(n.uid));
}
/** The failing url is the cached url, or a rendered size of it. */
function sameCover(cached: string | null, failed: string): boolean {
	if (!cached) return false;
	return cached === failed || sizedCover(cached, ROW_COVER_PX) === failed || sizedCover(cached, TILE_COVER_PX) === failed;
}

// ── pass queue: ONE pass at a time, a burst coalesces ──────────────────────────────────────────
const healedOnce = new Set<string>(); // `${key}|${url}` — one heal submission per (song, dead url)
const pending = new Map<string, { need: CoverNeed; retry: boolean }>();
let flushScheduled = false;
let running: Promise<void> | null = null;
let currentPass: { ac: AbortController; keys: string[]; retry: boolean } | null = null;

function schedule(): void {
	if (flushScheduled) return;
	flushScheduled = true;
	setTimeout(() => {
		flushScheduled = false;
		void drain();
	}, 0);
}

async function drain(): Promise<void> {
	if (running) return running;
	running = (async () => {
		while (pending.size) {
			const batch = [...pending.entries()].slice(0, HEAL_PASS_MAX);
			for (const [k] of batch) pending.delete(k);
			// A retry entry whose song left the screen (or got cached meanwhile) is dropped.
			const live = batch.filter(([k, v]) => (!v.retry || watchers.has(k)) && !isCached(v.need));
			if (!live.length) continue;
			const ac = new AbortController();
			currentPass = { ac, keys: live.map(([k]) => k), retry: live.every(([, v]) => v.retry) };
			try {
				await deps.backfill(
					live.map(([, v]) => v.need),
					{ max: HEAL_PASS_MAX, signal: ac.signal, verify: deps.verify, onResolved: () => bumpCoverVersion() }
				);
			} catch {
				// backfillCovers never rejects; stay defensive — a failed pass leaves the gradient.
			} finally {
				currentPass = null;
			}
		}
	})();
	try {
		await running;
	} finally {
		running = null;
	}
}

/**
 * A cover tile for `id` failed to load `url` (img error or the coverStall watchdog). Marks the url
 * dead, evicts it from the shared cache when that is where it came from, and submits the song ONCE
 * to the shared verified pass. Safe to call repeatedly — idempotent per (song, url).
 */
export function reportCoverFailure(id: CoverIdentity | null | undefined, url: string | null | undefined): void {
	if (!id || !url || (!id.artist && !id.title)) return;
	markCoverUrlDead(url);
	const name = getCachedCover(id.artist, id.title);
	const byUid = id.uid ? getCachedCoverByUid(id.uid) : null;
	if (sameCover(name, url) || sameCover(byUid, url)) {
		if (name) markCoverUrlDead(name);
		if (byUid) markCoverUrlDead(byUid);
		removeCoverBoth(id.uid ?? '', id.artist, id.title); // bumps
	} else {
		bumpCoverVersion(); // the dead mark alone changes what pickRowCover returns
	}
	const key = keyOf(id);
	const once = `${key}|${url}`;
	if (healedOnce.has(once)) return;
	healedOnce.add(once);
	pending.set(key, { need: needOf(id), retry: false });
	schedule();
}

// ── retry after the negative-miss TTL, for songs still on screen coverless ──────────────────────
const watchers = new Map<string, { need: CoverNeed; count: number }>();
const retryDue = new Map<string, number>();
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function armRetry(key: string, missedAt: number): void {
	retryDue.set(key, missedAt + COVER_MISS_TTL_MS);
	rearmTimer();
}
function rearmTimer(): void {
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = null;
	if (!retryDue.size) return;
	const next = Math.min(...retryDue.values());
	retryTimer = setTimeout(fireRetries, Math.max(0, next - deps.now()) + 50);
}
function fireRetries(): void {
	retryTimer = null;
	const now = deps.now();
	for (const [key, due] of [...retryDue]) {
		if (due > now) continue;
		retryDue.delete(key);
		const w = watchers.get(key);
		if (!w || isCached(w.need)) continue;
		if (!pending.has(key)) pending.set(key, { need: w.need, retry: true });
	}
	rearmTimer();
	if (pending.size) schedule();
}

onCoverMiss((key, _need, at) => {
	if (watchers.has(key)) armRetry(key, at);
});

/**
 * A tile is showing the gradient for `id`. While watched, a miss on any surface schedules ONE retry
 * pass at the memo's expiry. Returns the unwatch (call on unmount / when the tile gets a cover).
 */
export function watchCoverMiss(id: CoverIdentity | null | undefined): () => void {
	if (!id || (!id.artist && !id.title)) return () => {};
	const key = keyOf(id);
	const w = watchers.get(key);
	if (w) w.count++;
	else watchers.set(key, { need: needOf(id), count: 1 });
	// A pass may already have missed before this tile mounted — arm from that miss.
	const at = coverMissAt(key);
	if (at !== null && !retryDue.has(key)) armRetry(key, at);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const cur = watchers.get(key);
		if (!cur) return;
		if (--cur.count > 0) return;
		watchers.delete(key);
		retryDue.delete(key);
		rearmTimer();
		// Abort an in-flight RETRY pass once none of its songs are on screen (unmount / queue change).
		if (currentPass?.retry && currentPass.keys.every((k) => !watchers.has(k))) currentPass.ac.abort();
	};
}

/** TEST-ONLY: drop all heal / watch / retry state. */
export function __resetCoverHeal(): void {
	healedOnce.clear();
	pending.clear();
	watchers.clear();
	retryDue.clear();
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = null;
	currentPass?.ac.abort();
	currentPass = null;
}

/** TEST-ONLY: resolve once every queued pass has settled. */
export async function __flushCoverHeal(): Promise<void> {
	await new Promise((r) => setTimeout(r, 0));
	while (running || pending.size || flushScheduled) {
		if (running) await running;
		else await new Promise((r) => setTimeout(r, 0));
	}
}
