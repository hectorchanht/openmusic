// cover-first-paint — the cover heal runs BEFORE a cover's first paint (conv-670).
//
// Two covers used to paint first and be swapped a moment later: a Netease picture (often a
// placeholder, so iTunes and the rest of the chain are always tried first) and the seed of a
// restored song. A tile now holds its gradient while that search runs, then paints ONE cover: the
// healed one, or its own when nothing better exists. Dead urls need no hold (they never paint);
// cover-heal.ts / player.healCover repair them.
//
//   firstPaintCover(id, url)  what a tile may paint now. A reactive READ, never a fetch.
//   healBeforePaint(id, url)  THE search for a better cover: one per song at a time, CAP songs at
//                             once, newest first (= what is on screen now). A tile waits HOLD_MS at
//                             most, queueing included, then paints its own cover and keeps it for
//                             the session. A later answer is only saved for the next open, so it
//                             never swaps a cover already on screen.
//   warmCovers(songs)         the same search, run while idle for the user's own songs.
//
// CoverArt calls both for every surface; lazyCover and the player call healBeforePaint and share the
// same run. A cover the user or the crowd chose is never held or searched for.
import { resolveCoverForTrack } from '$lib/services/cover-backfill';
import { coverCacheKey, getCachedCover } from '$lib/services/cover-cache';
import { probeCoverImage } from '$lib/services/cover-probe';
import { isCoverUrlDead, markCoverUrlDead } from '$lib/services/dead-cover-urls';
import { DISPLAY_ARTWORK_SIZE, itunesSongCover } from '$lib/services/itunes-cover';
import { hasHttpsScheme } from '$lib/services/url-safety';
import type { CoverIdentity } from '$lib/services/cover-heal';
import {
	bumpCoverVersion,
	coverVersion,
	readChosenCover,
	readCoverByUidOrName,
	removeCoverBoth,
	writeCoverBoth
} from '$lib/stores/cover-version.svelte';
import type { Track } from '$lib/sources/types';

// The search hands out the CDN picture; older saved songs and gdnetease carry the Meting redirect to it.
const NETEASE_PIC_RE = /api\.qijieya\.cn\/meting\/\?server=netease&type=pic|^https?:\/\/p\d+\.music\.126\.net\//;
/** A Netease picture is a last resort (Hector 2026-10-20): it never wins while a better one exists. */
export function isNeteaseCover(url: string | null | undefined): boolean {
	return !!url && NETEASE_PIC_RE.test(url);
}

/** Longest a tile holds its gradient. Measured on 40 real songs (2026-12-26): an iTunes answer takes
 *  about 0.6 s and the whole chain 1 to 2 s; what takes longer is a stalled source. */
export const HOLD_MS = 3000;
/** A search still running after this is given up. */
export const SEARCH_MS = 8000;
const CAP = 6;

// ── what the search settled on, per song ────────────────────────────────────────────────────────
// Saved, so a reopen paints the settled cover at once. `better: null` = searched, nothing better;
// with `stopped`, the search ran out of time: tiles do not wait for it again, warmCovers retries it.
const MEMO_KEY = 'openmusic:cover-settled:v1';
const MEMO_MAX = 500;
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // the cover cache's own lifetime
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
interface Settled {
	better: string | null;
	at: number;
	stopped?: boolean;
}
let memo: Map<string, Settled> | null = null;

function settledMap(): Map<string, Settled> {
	if (memo) return memo;
	try {
		memo = new Map(Object.entries(JSON.parse(localStorage.getItem(MEMO_KEY) ?? '{}') as Record<string, Settled>));
	} catch {
		memo = new Map();
	}
	return memo;
}
function settledFor(key: string): Settled | null {
	const s = settledMap().get(key);
	if (!s || !(Date.now() - s.at < (s.better ? HIT_TTL_MS : MISS_TTL_MS))) return null;
	return s.better && isCoverUrlDead(s.better) ? null : s;
}
function settle(key: string, better: string | null, stopped = false): void {
	const m = settledMap();
	m.delete(key); // re-insert = newest
	m.set(key, stopped ? { better, at: Date.now(), stopped } : { better, at: Date.now() });
	while (m.size > MEMO_MAX) m.delete(m.keys().next().value as string);
	try {
		localStorage.setItem(MEMO_KEY, JSON.stringify(Object.fromEntries(m)));
	} catch {
		// storage full or absent: the in-memory copy still serves this session
	}
}

// ── the read ────────────────────────────────────────────────────────────────────────────────────
const running = new Map<string, Promise<string | null>>();
const keepsOwn = new Set<string>(); // released before an answer came: keep that cover this session
const keyOf = (id: CoverIdentity) => coverCacheKey(id.artist ?? '', id.title ?? '');
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export interface FirstPaint {
	url: string | null;
	/** True = keep the gradient; the caller starts healBeforePaint when the tile is near the screen. */
	hold: boolean;
}

export function firstPaintCover(id: CoverIdentity, url: string | null | undefined): FirstPaint {
	coverVersion(); // re-read when any cover lands or a search settles
	if (!url) return { url: null, hold: false };
	const netease = isNeteaseCover(url);
	if (!netease && !running.size) return { url, hold: false }; // the common case: no key to build
	const key = keyOf(id);
	const searching = running.has(key);
	if (!netease && !searching) return { url, hold: false };
	if (!hasHttpsScheme(url) || readChosenCover(id.uid ?? '', id.artist, id.title) === url) return { url, hold: false };
	if (keepsOwn.has(key)) return { url, hold: false };
	const done = settledFor(key);
	if (done) {
		if (!netease || !done.better) return { url, hold: false };
		const shared = readCoverByUidOrName(id.uid ?? '', id.artist, id.title); // the latest one wins
		return { url: shared && !isNeteaseCover(shared) ? shared : done.better, hold: false };
	}
	return searching || !offline() ? { url: null, hold: true } : { url, hold: false };
}

// ── the search ──────────────────────────────────────────────────────────────────────────────────
let active = 0;
const waiting: Array<{ go: () => void; s: Search }> = [];

/** A YouTube video frame: fine for a song with no picture at all, worse than any cover it has. */
const isVideoStill = (u: string) => /^https:\/\/i\d*\.ytimg\.com\//.test(u);

/** How long after a miss iTunes is asked once more. */
export const ITUNES_AGAIN_MS = 900;

/** The first real answer, or null once all have missed. */
function firstAnswer(asks: Array<Promise<string | null>>): Promise<string | null> {
	return new Promise((resolve) => {
		let left = asks.length;
		const miss = () => void (--left || resolve(null));
		for (const a of asks) a.then((u) => (u ? resolve(u) : miss()), miss);
	});
}

async function search(id: CoverIdentity, own: string | null, signal: AbortSignal, late: () => boolean): Promise<string | null> {
	const uid = id.uid ?? '';
	const before = getCachedCover(id.artist, id.title);
	const usable = (u: string | null | undefined): u is string =>
		hasHttpsScheme(u) && !isNeteaseCover(u) && !(own && isVideoStill(u)) && u !== own && !isCoverUrlDead(u);
	// Verify before commit (the 2026-10-20 healCover lesson). No Image() = nothing to verify with.
	const loads = async (u: string) => {
		if (typeof Image === 'undefined' || (await probeCoverImage(u, SEARCH_MS))) return !signal.aborted;
		if (!signal.aborted) markCoverUrlDead(u);
		return false;
	};
	const askItunes = async () => {
		const u = await itunesSongCover(id.artist, id.title, signal, DISPLAY_ARTWORK_SIZE).catch(() => null);
		return !signal.aborted && usable(u) && (await loads(u)) ? u : null;
	};
	const askChain = async (stop: AbortSignal) => {
		const found = await resolveCoverForTrack({ uid, artist: id.artist, title: id.title } as Track, stop);
		// The chain caches its answer unchecked. Put back what was there in the same turn, so no surface
		// can paint an answer that turns out dead or comes too late.
		if (found && found !== own && getCachedCover(id.artist, id.title) === found) {
			removeCoverBoth(uid, id.artist, id.title);
			if (before && before !== found && !isCoverUrlDead(before)) writeCoverBoth(uid, id.artist, id.title, before);
		}
		return usable(found) && (await loads(found)) ? found : null;
	};

	const itunesFirst = isNeteaseCover(own);
	let better = itunesFirst ? await askItunes() : null;
	if (!better && !signal.aborted) {
		const chain = new AbortController();
		const stop = () => chain.abort();
		signal.addEventListener('abort', stop, { once: true });
		// iTunes turns away part of a burst (403) and mostly answers a moment later, long before the
		// chain's slow sources. A song it really lacks is answered from the browser's HTTP cache.
		const again = async () => {
			await new Promise((r) => setTimeout(r, ITUNES_AGAIN_MS));
			return signal.aborted || chain.signal.aborted ? null : askItunes();
		};
		better = await firstAnswer([askChain(chain.signal), ...(itunesFirst ? [again()] : [])]);
		stop(); // a chain still running must not write its answer to the cache
		signal.removeEventListener('abort', stop);
	}
	if (!better || signal.aborted) return null;
	if (late()) return better; // saved for the next open, shown nowhere now
	// A cover another surface wrote meanwhile is newer than ours: latest wins.
	const now = getCachedCover(id.artist, id.title);
	if (now !== before && usable(now)) return now;
	writeCoverBoth(uid, id.artist, id.title, better);
	return better;
}

interface Search {
	answer: Promise<string | null>;
	/** A tile already gave up waiting and painted its own cover. */
	released: boolean;
	/** Gives the slot back (once). */
	free: () => void;
}
const searches = new Map<string, Search>();

/** Resolves when a slot is free. The newest tile still waiting goes first. */
async function slot(s: Search): Promise<void> {
	if (active >= CAP) await new Promise<void>((go) => waiting.push({ go, s }));
	else active++;
	let held = true;
	s.free = () => {
		if (!held) return;
		held = false;
		const i = waiting.findLastIndex((w) => !w.s.released);
		const next = i >= 0 ? waiting.splice(i, 1)[0] : waiting.pop();
		if (next) next.go(); // hands its slot over
		else active--;
	};
}

function startSearch(id: CoverIdentity, key: string, own: string | null, released = false, limit = SEARCH_MS): Search {
	const s: Search = { released, answer: Promise.resolve(null), free: () => {} };
	s.answer = (async () => {
		await slot(s);
		const ac = new AbortController();
		const stop = setTimeout(() => ac.abort(), limit);
		try {
			// Raced with the stop, so a source that ignores the abort cannot keep its slot.
			const stopped = new Promise<null>((r) => ac.signal.addEventListener('abort', () => r(null)));
			const better = await Promise.race([search(id, own, ac.signal, () => s.released), stopped]);
			if (ac.signal.aborted && !better) keepsOwn.add(key);
			settle(key, better, ac.signal.aborted && !better);
			return better;
		} catch {
			keepsOwn.add(key); // never leave a tile on its gradient
			return null;
		} finally {
			clearTimeout(stop);
			searches.delete(key);
			s.free();
		}
	})();
	searches.set(key, s);
	return s;
}

/** A tile's wait for the song's search: the answer, or null once HOLD_MS is up. */
async function wait(key: string, s: Search): Promise<string | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<null>((r) => {
		timer = setTimeout(() => {
			s.released = true;
			keepsOwn.add(key);
			s.free(); // it finishes in the background; the tiles on screen now come first
			r(null);
		}, HOLD_MS);
	});
	const better = await Promise.race([s.answer, limit]);
	clearTimeout(timer);
	running.delete(key);
	bumpCoverVersion();
	return better;
}

/** True when there is nothing to search for: settled, given up, offline, or a chosen cover. */
const skip = (id: CoverIdentity, key: string) =>
	keepsOwn.has(key) || !!settledFor(key) || offline() || !!readChosenCover(id.uid ?? '', id.artist, id.title);

/**
 * Find a better cover than `own` for this song. Resolves to it (verified, already in the shared
 * cache) or null = keep `own`. Never rejects. A song already settled answers without a search.
 */
export function healBeforePaint(id: CoverIdentity, own: string | null | undefined): Promise<string | null> {
	if (!id.artist && !id.title) return Promise.resolve(null);
	const key = keyOf(id);
	const inFlight = running.get(key);
	if (inFlight) return inFlight;
	if (skip(id, key)) {
		const better = keepsOwn.has(key) ? null : settledCover(id);
		return Promise.resolve(better === own ? null : better);
	}
	const p = wait(key, searches.get(key) ?? startSearch(id, key, own ?? null));
	running.set(key, p);
	bumpCoverVersion(); // surfaces already showing this song hold too
	return p;
}

// ── ahead of time ───────────────────────────────────────────────────────────────────────────────
/** One background search per this long: iTunes allows about 20 a minute from one address. */
export const WARM_EVERY_MS = 3500;
/** Nobody waits for a background search, and its requests queue behind the app's own: give it time. */
export const WARM_SEARCH_MS = 25_000;
let warmRun = 0;

/**
 * Search for the songs the user already owns while the app idles, so a list that opens later paints
 * healed covers at once. One song at a time, never while a tile on screen is waiting. Answers are
 * saved, so each open goes on where the last one stopped. A new call replaces the previous list.
 */
export async function warmCovers(songs: ReadonlyArray<CoverIdentity & { cover?: string | null }>): Promise<void> {
	const mine = ++warmRun;
	for (const s of songs.slice(0, MEMO_MAX)) {
		if (!isNeteaseCover(s.cover) || (!s.artist && !s.title)) continue;
		const key = keyOf(s);
		while (active > 0 && mine === warmRun) await new Promise((r) => setTimeout(r, 250));
		if (mine !== warmRun) return;
		if (searches.has(key) || keepsOwn.has(key)) continue;
		// Its own cover may be on screen already, so a retry's answer is for the next open.
		const retry = !!settledFor(key)?.stopped && !offline();
		if (retry) keepsOwn.add(key);
		else if (skip(s, key)) continue;
		const next = new Promise((r) => setTimeout(r, WARM_EVERY_MS));
		await startSearch(s, key, s.cover ?? null, retry, WARM_SEARCH_MS).answer;
		bumpCoverVersion();
		await next;
	}
}

/** The search running for this song right now, if any. */
export function coverSearch(id: CoverIdentity): Promise<string | null> | null {
	return running.get(keyOf(id)) ?? null;
}

/** The settled better cover for a song, or null. */
export function settledCover(id: CoverIdentity): string | null {
	return settledFor(keyOf(id))?.better ?? null;
}

/** TEST-ONLY: forget every settled song (running searches finish on their own). */
export function __resetCoverFirstPaint(): void {
	memo = new Map();
	running.clear();
	searches.clear();
	warmRun++;
	keepsOwn.clear();
}
