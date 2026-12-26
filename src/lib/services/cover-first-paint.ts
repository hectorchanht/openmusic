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
//                             once, each stopped after HOLD_MS. Being stopped means "keep your own
//                             cover", so a late answer can never swap a cover already on screen.
//
// CoverArt calls both for every surface; lazyCover and the player call healBeforePaint and share the
// same run. A cover the user or the crowd chose is never held or searched for.
import { resolveCoverForTrack } from '$lib/services/cover-backfill';
import { coverCacheKey, getCachedCover } from '$lib/services/cover-cache';
import { COVER_STALL_MS, probeCoverImage } from '$lib/services/cover-probe';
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

const NETEASE_PIC_RE = /api\.qijieya\.cn\/meting\/\?server=netease&type=pic/;
/** A Netease picture is a last resort (Hector 2026-10-20): it never wins while a better one exists. */
export function isNeteaseCover(url: string | null | undefined): boolean {
	return !!url && NETEASE_PIC_RE.test(url);
}

/** Longest a tile holds its gradient: the same budget after which an unloaded cover counts as dead. */
export const HOLD_MS = COVER_STALL_MS;
const CAP = 6;

// ── what the search settled on, per song ────────────────────────────────────────────────────────
// Saved, so a reopen paints the settled cover at once. `better: null` = searched, nothing better.
const MEMO_KEY = 'openmusic:cover-settled:v1';
const MEMO_MAX = 500;
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // the cover cache's own lifetime
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
interface Settled {
	better: string | null;
	at: number;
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
function settle(key: string, better: string | null): void {
	const m = settledMap();
	m.delete(key); // re-insert = newest
	m.set(key, { better, at: Date.now() });
	while (m.size > MEMO_MAX) m.delete(m.keys().next().value as string);
	try {
		localStorage.setItem(MEMO_KEY, JSON.stringify(Object.fromEntries(m)));
	} catch {
		// storage full or absent: the in-memory copy still serves this session
	}
}

// ── the read ────────────────────────────────────────────────────────────────────────────────────
const running = new Map<string, Promise<string | null>>();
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
const waiting: Array<() => void> = [];

async function search(id: CoverIdentity, own: string | null, signal: AbortSignal): Promise<string | null> {
	const uid = id.uid ?? '';
	const before = getCachedCover(id.artist, id.title);
	const usable = (u: string | null | undefined): u is string =>
		hasHttpsScheme(u) && !isNeteaseCover(u) && u !== own && !isCoverUrlDead(u);
	// Verify before commit (the 2026-10-20 healCover lesson). No Image() = nothing to verify with.
	const loads = async (u: string) => {
		if (typeof Image === 'undefined' || (await probeCoverImage(u, HOLD_MS))) return !signal.aborted;
		if (!signal.aborted) markCoverUrlDead(u);
		return false;
	};
	if (isNeteaseCover(own)) {
		const itunes = await itunesSongCover(id.artist, id.title, signal, DISPLAY_ARTWORK_SIZE).catch(() => null);
		if (signal.aborted) return null;
		if (usable(itunes) && (await loads(itunes))) {
			// A cover another surface wrote meanwhile is newer than ours: latest wins.
			const now = getCachedCover(id.artist, id.title);
			if (now !== before && usable(now)) return now;
			writeCoverBoth(uid, id.artist, id.title, itunes);
			return itunes;
		}
	}
	const found = await resolveCoverForTrack({ uid, artist: id.artist, title: id.title } as Track, signal);
	if (signal.aborted && !found) return null;
	if (usable(found) && (await loads(found))) return found; // the chain wrote both cache layers
	// The chain caches its answer before anyone checked it: put back what was there.
	if (found && found !== own) {
		removeCoverBoth(uid, id.artist, id.title);
		if (before && !isCoverUrlDead(before)) writeCoverBoth(uid, id.artist, id.title, before);
	}
	return null;
}

async function run(id: CoverIdentity, key: string, own: string | null): Promise<string | null> {
	if (active >= CAP) await new Promise<void>((r) => waiting.push(r));
	else active++;
	const ac = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const stopped = new Promise<null>((r) => {
			timer = setTimeout(() => {
				ac.abort();
				r(null);
			}, HOLD_MS);
		});
		const better = await Promise.race([search(id, own, ac.signal), stopped]);
		settle(key, better);
		return better;
	} catch {
		settle(key, null); // never leave a tile on its gradient
		return null;
	} finally {
		clearTimeout(timer);
		const next = waiting.shift();
		if (next) next(); // hands its slot over
		else active--;
		running.delete(key);
		bumpCoverVersion();
	}
}

/**
 * Find a better cover than `own` for this song. Resolves to it (verified, already in the shared
 * cache) or null = keep `own`. Never rejects. A song already settled answers without a search.
 */
export function healBeforePaint(id: CoverIdentity, own: string | null | undefined): Promise<string | null> {
	if (!id.artist && !id.title) return Promise.resolve(null);
	const key = keyOf(id);
	const inFlight = running.get(key);
	if (inFlight) return inFlight;
	const done = settledFor(key);
	if (done) return Promise.resolve(done.better === own ? null : done.better);
	if (offline() || readChosenCover(id.uid ?? '', id.artist, id.title)) return Promise.resolve(null);
	const p = run(id, key, own ?? null);
	running.set(key, p);
	bumpCoverVersion(); // surfaces already showing this song hold too
	return p;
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
}
