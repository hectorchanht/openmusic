// quick-261130-heal — pins for the APP-WIDE cover heal + retry (Hector 2026-11-21: "will those broken
// cover retry and self heal?" + the 07:05 scope correction "你全個檔都需要做依啲嘢").
//
// The heal lives in the shared cover layer (services/cover-heal.ts), reached through CoverArt's
// `heal` prop. These tests fail if:
//   • a dead row cover stops triggering exactly ONE verified, capped resubmission;
//   • an unverified / already-dead winner is ever committed;
//   • a still-coverless row is not retried after the miss TTL — or is retried BEFORE it;
//   • a second pool / per-tile chain appears (call-count pins ≤ HEAL_PASS_MAX per pass);
//   • a surface (queue, search/library SongRow, CompactRow, Related, home, carousel) stops routing
//     its covers through the shared heal, or grows its own heal logic again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	reportCoverFailure,
	watchCoverMiss,
	HEAL_PASS_MAX,
	__setCoverHealDeps,
	__resetCoverHeal,
	__flushCoverHeal
} from './cover-heal';
import { backfillCovers, COVER_MISS_TTL_MS, __resetCoverMissCache, type CoverNeed, type BackfillOpts } from './cover-backfill';
import * as catalog from './catalog';
import * as deezer from './deezer';
import * as itunes from './itunes-cover';
import { getCachedCover, setCachedCover, getCachedCoverByUid } from './cover-cache';
import { isCoverUrlDead, __resetDeadCoverUrls, markCoverUrlDead } from './dead-cover-urls';
import { sizedCover, ROW_COVER_PX, TILE_COVER_PX } from './cover-size';
import * as probe from './cover-probe';
import { coverVersion } from '$lib/stores/cover-version.svelte';
import { pickRowCover } from './row-cover';

class MemStorage {
	private m = new Map<string, string>();
	getItem(k: string) {
		return this.m.has(k) ? (this.m.get(k) as string) : null;
	}
	setItem(k: string, v: string) {
		this.m.set(k, String(v));
	}
	removeItem(k: string) {
		this.m.delete(k);
	}
	clear() {
		this.m.clear();
	}
}

const SONG = { uid: 'netease:1', artist: 'Gareth.T', title: '玻璃' };
const DEAD = 'https://p1.music.126.net/dead/glass.jpg';
const LIVE = 'https://is1-ssl.mzstatic.com/image/thumb/live/600x600bb.jpg';

let restoreDeps: () => void;
let passes: CoverNeed[][];
let chainResult: string | null;

/** The real backfillCovers, with its network tiers stubbed to return `chainResult` from iTunes. */
function stubChain() {
	vi.spyOn(itunes, 'itunesSongCover').mockImplementation(async () => chainResult);
	vi.spyOn(deezer, 'deezerSongCover').mockResolvedValue(null);
	vi.spyOn(catalog, 'searchAll').mockResolvedValue({ interleaved: [], bySource: {} } as never);
	vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
}

beforeEach(() => {
	vi.stubGlobal('localStorage', new MemStorage());
	__resetCoverHeal();
	__resetCoverMissCache();
	__resetDeadCoverUrls();
	passes = [];
	chainResult = null;
	stubChain();
	restoreDeps = __setCoverHealDeps({
		// call-count spy around the REAL shared pool
		backfill: async (items: CoverNeed[], opts?: BackfillOpts) => {
			passes.push(items.map((i) => ({ ...i })));
			return backfillCovers(items, opts);
		},
		verify: async (u: string) => u === LIVE
	});
});

afterEach(() => {
	restoreDeps();
	__resetCoverHeal();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('COVER-HEAL-GATE: dead cover → shared verified heal (a)', () => {
	it('an erroring row cover triggers exactly ONE capped resubmission and repaints on a verified hit', async () => {
		setCachedCover(SONG.artist, SONG.title, DEAD);
		chainResult = LIVE;
		const rowUrl = sizedCover(DEAD, ROW_COVER_PX) as string;
		reportCoverFailure(SONG, rowUrl);
		reportCoverFailure(SONG, rowUrl); // the ambient + fit layers both erroring — still ONE heal
		await __flushCoverHeal();
		expect(passes).toHaveLength(1);
		expect(passes[0]).toEqual([{ artist: SONG.artist, title: SONG.title, uid: SONG.uid }]);
		expect(isCoverUrlDead(rowUrl)).toBe(true);
		// The verified winner is now in the shared cache — the row ladder paints it.
		expect(getCachedCover(SONG.artist, SONG.title)).toBe(LIVE);
		expect(pickRowCover(null, undefined, undefined, DEAD, getCachedCover(SONG.artist, SONG.title))).toBe(LIVE);
	});

	it('never commits an UNVERIFIED winner — the row honestly keeps its gradient (c)', async () => {
		setCachedCover(SONG.artist, SONG.title, DEAD);
		chainResult = 'https://cdn.example/unverified.jpg'; // verify() rejects it
		reportCoverFailure(SONG, DEAD);
		await __flushCoverHeal();
		expect(passes).toHaveLength(1);
		expect(getCachedCover(SONG.artist, SONG.title)).toBeNull();
		expect(isCoverUrlDead('https://cdn.example/unverified.jpg')).toBe(true);
	});

	it('never RE-commits the dead url the chain echoes back (c)', async () => {
		chainResult = DEAD;
		restoreDeps();
		restoreDeps = __setCoverHealDeps({
			backfill: async (items, opts) => {
				passes.push(items);
				return backfillCovers(items, opts);
			},
			verify: async () => true // even a probe that "passes" must not resurrect a dead url
		});
		reportCoverFailure(SONG, DEAD);
		await __flushCoverHeal();
		expect(getCachedCover(SONG.artist, SONG.title)).toBeNull();
		expect(getCachedCoverByUid(SONG.uid)).toBeNull();
	});

	it('a burst of failures coalesces — every pass ≤ HEAL_PASS_MAX, no second pool', async () => {
		chainResult = null;
		for (let i = 0; i < HEAL_PASS_MAX * 2 + 3; i++) reportCoverFailure({ artist: 'A' + i, title: 'T' + i }, `https://x/${i}.jpg`);
		await __flushCoverHeal();
		expect(passes.length).toBe(3);
		for (const p of passes) expect(p.length).toBeLessThanOrEqual(HEAL_PASS_MAX);
		expect(passes.flat()).toHaveLength(HEAL_PASS_MAX * 2 + 3);
	});
});

describe('COVER-HEAL-GATE: miss retry after the negative-miss TTL (b)', () => {
	it('a still-coverless watched row is retried after TTL expiry without a queue change — and NOT before', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		chainResult = null;
		const unwatch = watchCoverMiss(SONG);
		// The surface's own ONE pass (e.g. NpUpNext's open-pass) misses.
		await backfillCovers([SONG as CoverNeed]);
		expect(passes).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(COVER_MISS_TTL_MS - 1000);
		expect(passes).toHaveLength(0); // inside the TTL: no retry
		chainResult = LIVE;
		await vi.advanceTimersByTimeAsync(2000);
		await vi.runOnlyPendingTimersAsync();
		expect(passes).toHaveLength(1); // exactly one retry pass, for the still-coverless row only
		expect(passes[0]).toEqual([{ artist: SONG.artist, title: SONG.title, uid: SONG.uid }]);
		expect(getCachedCover(SONG.artist, SONG.title)).toBe(LIVE);
		unwatch();
	});

	it('a row that left the screen (unmount / queue change) is NOT retried', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const unwatch = watchCoverMiss(SONG);
		await backfillCovers([SONG as CoverNeed]);
		unwatch();
		await vi.advanceTimersByTimeAsync(COVER_MISS_TTL_MS + 5000);
		expect(passes).toHaveLength(0);
	});

	it('one miss memo app-wide: the same song on a SECOND surface inside the TTL fetches nothing', async () => {
		const itunesSpy = vi.mocked(itunes.itunesSongCover);
		await backfillCovers([SONG as CoverNeed]); // surface 1 (e.g. search results) misses
		const calls = itunesSpy.mock.calls.length;
		const unwatch = watchCoverMiss(SONG); // surface 2 (e.g. library) renders the same song
		await backfillCovers([SONG as CoverNeed]); // its own pass
		await __flushCoverHeal();
		expect(itunesSpy.mock.calls.length).toBe(calls);
		expect(passes).toHaveLength(0);
		unwatch();
	});
});

describe('COVER-HEAL-GATE: the heal lives in the tunnel — surfaces only pass identity (scope correction 07:05)', () => {
	const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

	it('CoverArt reports failures and watches gradients through the shared heal', () => {
		const s = src('src/lib/components/CoverArt.svelte');
		expect(s).toMatch(/reportCoverFailure\(/);
		expect(s).toMatch(/watchCoverMiss\(/);
	});

	it.each([
		['search + library rows (SongRow)', 'src/lib/components/SongRow.svelte', /<CoverArt src=\{art\} heal=\{track\}/],
		['shelf/library compact rows', 'src/lib/components/CompactRow.svelte', /<CoverArt src=\{effectiveCover\} heal=\{track\}/],
		['queue / Up Next', 'src/lib/components/NpUpNext.svelte', /<CoverArt src=\{qArt\} heal=\{track\}/],
		['related', 'src/lib/components/NpRelated.svelte', /<CoverArt src=\{rArt\} heal=\{track\}/],
		['now-playing carousel neighbours', 'src/lib/components/NowPlaying.svelte', /heal=\{prevCover\}[\s\S]*heal=\{nextCover\}/],
		['home tiles', 'src/routes/(app)/+page.svelte', /heal=\{track\}/]
	])('%s route covers through the shared heal', (_n, file, re) => {
		expect(src(file)).toMatch(re);
	});

	it('no surface owns heal logic again (no markCoverUrlDead / removeCoverBoth in NpUpNext)', () => {
		const s = src('src/lib/components/NpUpNext.svelte');
		expect(s).not.toMatch(/markCoverUrlDead|removeCoverBoth|onRowCoverFail|healTick/);
	});

	it('NpUpNext keeps exactly ONE capped backfill pass per open (closed → open re-runs it)', () => {
		const s = src('src/lib/components/NpUpNext.svelte');
		expect(s.match(/backfillCovers\(/g) ?? []).toHaveLength(1);
		// openmusic-upnext-open-lag-2026-11-23: still open-gated on the queue rows, but the pick runs
		// after the first paint (`list` is the tracked `rows` snapshot).
		expect(s).toMatch(/if \(!open\) return;\s*const list = rows;/);
		expect(s).toMatch(/const needs = upNextCoverNeeds\(list\)/);
		expect(s).toMatch(/max: UPNEXT_COVER_MAX/);
	});
});

// Each test below kills a mutation of cover-heal.ts that the pins above let through (2026-12-29).
describe('COVER-HEAL-GATE: parts of the ruling that could be dropped with the pins above still green', () => {
	const BIG = 'https://is1-ssl.mzstatic.com/image/thumb/glass/1000x1000bb.jpg';
	const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	const nextWindow = () => vi.advanceTimersByTimeAsync(COVER_MISS_TTL_MS + 100);

	it.each([
		['row', ROW_COVER_PX],
		['tile', TILE_COVER_PX]
	])('a dead %s-size rendering evicts the cached original and marks it dead too', (_n, px) => {
		const shown = sizedCover(BIG, px) as string;
		expect(shown).not.toBe(BIG);
		setCachedCover(SONG.artist, SONG.title, BIG);
		reportCoverFailure(SONG, shown);
		expect(getCachedCover(SONG.artist, SONG.title)).toBeNull();
		expect(isCoverUrlDead(BIG)).toBe(true);
	});

	it('the same dead url is submitted once per song, also after its pass has finished', async () => {
		reportCoverFailure(SONG, DEAD);
		await __flushCoverHeal();
		__resetCoverMissCache();
		reportCoverFailure(SONG, DEAD);
		await __flushCoverHeal();
		expect(passes).toHaveLength(1);
	});

	it('a dead url repaints the rows at once, and the healed cover repaints them again', async () => {
		const start = coverVersion();
		reportCoverFailure(SONG, DEAD); // not in the shared cache: only the dead mark changes the row
		const marked = coverVersion();
		expect(marked).toBeGreaterThan(start);
		chainResult = LIVE;
		await __flushCoverHeal();
		expect(getCachedCover(SONG.artist, SONG.title)).toBe(LIVE);
		expect(coverVersion()).toBeGreaterThan(marked);
	});

	it('the verifier it ships with is the real image probe', async () => {
		restoreDeps(); // back to the production deps
		const spy = vi.spyOn(probe, 'probeCoverImage').mockResolvedValue(false);
		chainResult = LIVE;
		reportCoverFailure(SONG, DEAD);
		await __flushCoverHeal();
		expect(spy).toHaveBeenCalledWith(LIVE);
		expect(getCachedCover(SONG.artist, SONG.title)).toBeNull();
	});

	it('the retry window is 5 minutes', () => {
		expect(COVER_MISS_TTL_MS).toBe(5 * 60 * 1000);
	});

	it('a tile that mounts after the miss is retried too, once in every window', async () => {
		fakeTimers();
		await backfillCovers([SONG as CoverNeed]); // missed before anything watched it
		const unwatch = watchCoverMiss(SONG);
		await nextWindow();
		expect(passes).toHaveLength(1);
		await nextWindow(); // the retry missed as well: the next window tries again
		expect(passes).toHaveLength(2);
		unwatch();
	});

	it('one of two tiles leaving does not cancel the retry for the other', async () => {
		fakeTimers();
		const first = watchCoverMiss(SONG);
		const second = watchCoverMiss(SONG);
		await backfillCovers([SONG as CoverNeed]);
		first();
		await nextWindow();
		expect(passes).toHaveLength(1);
		second();
	});

	it('a running retry is aborted when its last tile leaves the screen', async () => {
		fakeTimers();
		let signal: AbortSignal | undefined;
		let finish = () => {};
		const restore = __setCoverHealDeps({
			backfill: (_items, opts) => {
				signal = opts?.signal;
				return new Promise<void>((r) => (finish = r));
			}
		});
		const unwatch = watchCoverMiss(SONG);
		await backfillCovers([SONG as CoverNeed]);
		await nextWindow();
		expect(signal?.aborted).toBe(false);
		unwatch();
		expect(signal?.aborted).toBe(true);
		finish();
		await vi.advanceTimersByTimeAsync(0);
		restore();
	});
});

// keep the unused helper import honest for the type-checker
void markCoverUrlDead;
