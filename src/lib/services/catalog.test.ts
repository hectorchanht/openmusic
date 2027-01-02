import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
	searchAll,
	ensureTrackDetails,
	resolveNameStub,
	lyricByName,
	collectLyricCandidates,
	__clearLyricCandidatesCache,
	__clearSearchCache,
	evictSearch,
	SEARCH_STAGGER_MS,
	type PartialSearchResult
} from './catalog';
import { sleep } from '$lib/proxy/http';
import { __resetSourceRank } from '$lib/sources/source-rank';
import { SOURCES } from '$lib/sources/registry';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';
import { RESOLVE_URL_TTL_S, type ResolveEntry } from '$lib/proxy/resolve-cache';
import { deviceUid } from '$lib/services/device-track';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// Retry backoff / stagger / schedule timers run on setTimeout; run them virtually so full-run load
// cannot push a test past the 5 s budget. Tests that drive the clock by hand still do so themselves.
useAutoAdvancingTimers();

// 31-D-08: ensureTrackDetails now reads the edge resolve cache before resolving. Mocked here for
// the WHOLE file and defaulted to a MISS (null), so every pre-existing suite keeps asserting the
// unchanged resolve path — the cache is advisory, so a miss must be byte-identical to before.
// 32-D-10a: registerServedResolve is mocked too — the hit branch must register the qq-RESOLVED url
// so reportDeadUrl -> POST bust stays the repair path for a wrong/permanent mid.
const { readResolveCache, registerServedResolve } = vi.hoisted(() => ({
	readResolveCache: vi.fn(async (): Promise<ResolveEntry | null> => null),
	registerServedResolve: vi.fn()
}));
vi.mock('$lib/services/resolve-cache-client', () => ({
	readResolveCache,
	registerServedResolve,
	reportDeadUrl: vi.fn()
}));

// 32-D-10 / research Open Question #2: the mid-less branch logs ONCE so its real frequency becomes
// Activity-log data instead of a guess. Mocked to keep this pure-service test store-free.
const { logAction } = vi.hoisted(() => ({ logAction: vi.fn() }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction }));

// quick-261206-lovh: Lyrics.ovh is lyricWalk's LAST rung. Mocked for the whole file and defaulted
// to a MISS (null) so every pre-existing walk suite stays byte-identical; the seam suite below
// drives it explicitly.
const { lyricsOvhLrc } = vi.hoisted(() => ({
	lyricsOvhLrc: vi.fn(async (..._a: unknown[]): Promise<string | null> => null)
}));
vi.mock('$lib/services/lyrics-ovh', () => ({ lyricsOvhLrc }));

// These fan-out tests assert against exactly the original four sources
// (netease/qq/kuwo/joox) — their settle set, interleave order, and stagger index
// windows all assume that registry. `getEnabledAdapters` is OPT-OUT (a source absent
// from prefs falls through to its enabledByDefault), so any later-added source would
// silently join the fan-out and break these tests (extra settle entries; stagger
// timers at indices the tests never advance → fake-timer hangs). Pin the fan-out to
// the four by explicitly DISABLING every other registered source, derived from SOURCES
// so future additions stay disabled here without another edit.
const TESTED_SOURCES: SourceId[] = ['netease', 'qq', 'kuwo', 'joox'];
const ALL: Partial<Record<SourceId, boolean>> = Object.fromEntries(
	(Object.keys(SOURCES) as SourceId[]).map((id) => [id, TESTED_SOURCES.includes(id)])
) as Partial<Record<SourceId, boolean>>;

function mk(source: SourceId, songid: string, displayIndex = 1, extra: Partial<Track> = {}): Track {
	return {
		uid: makeUid(source, songid),
		source,
		songid,
		title: `${source}-${songid}`,
		artist: 'a',
		album: '',
		cover: null,
		audioUrl: null,
		lrc: null,
		lrcUrl: null,
		detailsLoaded: false,
		quality: null,
		qualityLabel: null,
		keyword: 'x',
		displayIndex,
		...extra
	};
}

afterEach(() => {
	// Clear the D-04 TTL cache so the fan-out spy tests never observe a stale
	// cached SearchResult from a prior case (they all reuse the keyword 'x', page 1).
	__clearSearchCache();
	__resetSourceRank(); // measured order must not leak between cases
	// quick-261021-cache1: collectLyricCandidates memoizes by artist|title across calls —
	// reset it too, or one case's candidates leak into every later case reusing a fixture name.
	__clearLyricCandidatesCache();
	vi.restoreAllMocks();
	// 31-D-08: back to a cache MISS for the next case (restoreAllMocks does not reset a vi.fn).
	readResolveCache.mockReset();
	readResolveCache.mockResolvedValue(null);
	registerServedResolve.mockReset();
	logAction.mockReset();
});

describe('searchAll (DATA-03 fan-out)', () => {
	it('allSettled — one rejecting source leaves the other three intact', async () => {
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockRejectedValue(new Error('qq upstream 500'));
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);

		const { perSource, interleaved } = await searchAll('x', 1, ALL);

		const qq = perSource.find((p) => p.source === 'qq');
		expect(qq?.status).toBe('error');
		expect(qq?.error).toContain('qq upstream 500');
		expect(qq?.tracks).toEqual([]);

		// the other three survived
		const okSources = perSource.filter((p) => p.status === 'ok').map((p) => p.source);
		expect(okSources).toEqual(expect.arrayContaining(['netease', 'kuwo', 'joox']));
		const uids = interleaved.map((t) => t.uid);
		expect(uids).toContain('netease:n1');
		expect(uids).toContain('kuwo:k1');
		expect(uids).toContain('joox:j1');
		expect(uids).not.toContain('qq:'); // dead source contributes nothing
	});

	it('27-04 isolation — a THROWING ytmusic search leaves every other source intact (YT-RESILIENCE-01)', async () => {
		// Enable the four mainstream sources + ytmusic; ytmusic throws contract-drift, the rest return
		// tracks. Promise.allSettled must record ytmusic as a typed per-source error without poisoning
		// the aggregate — a YTMusic failure NEVER breaks search.
		const withYt: Partial<Record<SourceId, boolean>> = Object.fromEntries(
			(Object.keys(SOURCES) as SourceId[]).map((id) => [
				id,
				['netease', 'qq', 'kuwo', 'joox', 'ytmusic'].includes(id)
			])
		) as Partial<Record<SourceId, boolean>>;

		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);
		vi.spyOn(SOURCES.ytmusic, 'search').mockRejectedValue(
			new Error('ytmusic: contract-drift (expected search shelf)')
		);

		const { perSource, interleaved } = await searchAll('ytiso', 1, withYt);

		// ytmusic recorded as a typed per-source error (no exception escaped searchAll).
		const yt = perSource.find((p) => p.source === 'ytmusic');
		expect(yt?.status).toBe('error');
		expect(yt?.error).toContain('contract-drift');
		expect(yt?.tracks).toEqual([]);
		// the four mainstream sources survived intact.
		const okSources = perSource
			.filter((p) => p.status === 'ok')
			.map((p) => p.source)
			.sort();
		expect(okSources).toEqual(['joox', 'kuwo', 'netease', 'qq']);
		const uids = interleaved.map((t) => t.uid);
		expect(uids).toEqual(expect.arrayContaining(['kuwo:k1', 'qq:q1', 'netease:n1', 'joox:j1']));
		expect(uids.some((u) => u.startsWith('ytmusic:'))).toBe(false); // dead source contributes nothing
	});

	it('dedupes by colon uid — duplicate uid yields one entry', async () => {
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([
			mk('netease', 'dup'),
			mk('netease', 'dup'), // same uid → should collapse to one
			mk('netease', 'other')
		]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const { interleaved } = await searchAll('x', 1, ALL);
		const dupCount = interleaved.filter((t) => t.uid === 'netease:dup').length;
		expect(dupCount).toBe(1);
		expect(interleaved.map((t) => t.uid)).toEqual(['netease:dup', 'netease:other']);
	});

	it('interleaves round-robin in PLAYBACK_ORDER (joox→kuwo→qq→netease)', async () => {
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1'), mk('netease', 'n2')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);

		// interleave inherits Object.keys(SOURCES) = PLAYBACK_ORDER (quick-261102-sqn).
		const { interleaved } = await searchAll('x', 1, ALL);
		expect(interleaved.map((t) => t.uid)).toEqual([
			'joox:j1',
			'kuwo:k1',
			'qq:q1',
			'netease:n1',
			'netease:n2'
		]);
	});
});

describe('searchAll (D-04 TTL cache)', () => {
	it('does NOT re-fan-out on a second call with the same (keyword, page, sources)', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		const q = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const first = await searchAll('cachekw', 1, ALL);
		const second = await searchAll('cachekw', 1, ALL);

		// adapters fanned out exactly once — the second call is a cache HIT
		expect(n).toHaveBeenCalledOnce();
		expect(q).toHaveBeenCalledOnce();
		// same resolved shape (registry order → qq before netease)
		expect(second.interleaved.map((t) => t.uid)).toEqual(first.interleaved.map((t) => t.uid));
		expect(second.interleaved.map((t) => t.uid)).toEqual(['qq:q1', 'netease:n1']);
	});

	it('keys the cache by PAGE — page 1 and page 2 are distinct entries', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		await searchAll('pagekw', 1, ALL);
		await searchAll('pagekw', 2, ALL);

		// page 1 and page 2 are separate cache keys → two distinct fan-outs
		expect(n).toHaveBeenCalledTimes(2);
		expect(n.mock.calls[0][1]).toBe(1);
		expect(n.mock.calls[1][1]).toBe(2);
	});

	it('normalizes the cache key (trim + lowercase) so "Jay" and " jay " share an entry', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		await searchAll('Jay', 1, ALL);
		await searchAll('  jay  ', 1, ALL);

		// same normalized key → only one fan-out
		expect(n).toHaveBeenCalledOnce();
	});

	// quick-260926-l69 R1: a poisoned fan-out (a source errored, or the caller aborted mid-stagger)
	// must never be pinned for SEARCH_TTL_MS — the next identical call fans out again.
	it('does NOT cache a result where a source settled status:error', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockRejectedValueOnce(new Error('qq 500')).mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const first = await searchAll('errkw', 1, ALL);
		expect(first.perSource.some((p) => p.status === 'error')).toBe(true);
		await searchAll('errkw', 1, ALL);

		expect(n).toHaveBeenCalledTimes(2);
	});

	it('does NOT cache a result whose caller signal was aborted before it settled', async () => {
		const ac = new AbortController();
		const q = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);
		// netease is last in the stagger (PLAYBACK_ORDER joox → kuwo → qq → netease), so every
		// other adapter has already run when it aborts.
		vi.spyOn(SOURCES.netease, 'search')
			.mockImplementationOnce(async () => {
				ac.abort();
				return [];
			})
			.mockResolvedValue([]);

		await searchAll('abortkw', 1, ALL, ac.signal);
		await searchAll('abortkw', 1, ALL);

		expect(q).toHaveBeenCalledTimes(2);
	});

	it('still caches an all-ok result even when every source is empty', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([]);
		const q = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		await searchAll('drykw', 1, ALL);
		await searchAll('drykw', 1, ALL);

		expect(n).toHaveBeenCalledOnce();
		expect(q).toHaveBeenCalledOnce();
	});

	it('evictSearch(keyword) drops only that query\'s entries (normalized)', async () => {
		const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		await searchAll('cachekw', 1, ALL);
		await searchAll('otherkw', 1, ALL);
		expect(n).toHaveBeenCalledTimes(2);

		evictSearch('  CacheKW ');
		await searchAll('cachekw', 1, ALL); // evicted → fans out again
		await searchAll('otherkw', 1, ALL); // untouched → HIT

		expect(n).toHaveBeenCalledTimes(3);
		expect(n.mock.calls[2][0]).toBe('cachekw');
	});
});

describe('searchAll (D-06 progressive onPartial)', () => {
	// Deferred-promise recipe — control settle order/timing deterministically.
	const defer = () => {
		let resolve!: (v: Track[]) => void;
		const promise = new Promise<Track[]>((r) => {
			resolve = r;
		});
		return { promise, resolve };
	};

	it('emits monotonically-growing deduped sets as staggered sources settle (final pending===0)', async () => {
		const n = defer();
		const q = defer();
		vi.spyOn(SOURCES.netease, 'search').mockReturnValue(n.promise);
		vi.spyOn(SOURCES.qq, 'search').mockReturnValue(q.promise);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const partials: PartialSearchResult[] = [];
		const done = searchAll('stream', 1, ALL, undefined, (pt) => partials.push(pt));

		// kuwo + joox resolve immediately (empty); netease then qq land later.
		n.resolve([mk('netease', 'n1')]);
		await Promise.resolve();
		q.resolve([mk('qq', 'q1')]);
		const final = await done;

		// at least one partial was emitted, and the interleaved set never shrank
		expect(partials.length).toBeGreaterThan(0);
		for (let i = 1; i < partials.length; i++) {
			expect(partials[i].interleaved.length).toBeGreaterThanOrEqual(
				partials[i - 1].interleaved.length
			);
		}
		// the LAST emit is the final state: pending 0, both uids present
		const last = partials.at(-1)!;
		expect(last.pending).toBe(0);
		const lastUids = last.interleaved.map((t) => t.uid);
		expect(lastUids).toContain('netease:n1');
		expect(lastUids).toContain('qq:q1');
		// returned final value matches the streamed final set
		const finalUids = final.interleaved.map((t) => t.uid);
		expect(finalUids).toEqual(expect.arrayContaining(['netease:n1', 'qq:q1']));
	});

	it('suppresses onPartial after the signal is aborted mid-stream', async () => {
		const n = defer();
		const q = defer();
		vi.spyOn(SOURCES.netease, 'search').mockReturnValue(n.promise);
		vi.spyOn(SOURCES.qq, 'search').mockReturnValue(q.promise);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const ac = new AbortController();
		const partials: PartialSearchResult[] = [];
		const done = searchAll('abort', 1, ALL, ac.signal, (pt) => partials.push(pt));

		// first source lands (emits), then we abort, then the second lands.
		n.resolve([mk('netease', 'n1')]);
		await Promise.resolve();
		const countBeforeAbort = partials.length;

		ac.abort();
		q.resolve([mk('qq', 'q1')]);
		await done;

		// no onPartial fired AFTER the abort
		expect(partials.length).toBe(countBeforeAbort);
	});

	it('omitting onPartial leaves the final SearchResult shape unchanged', async () => {
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);

		const { perSource, interleaved } = await searchAll('noop', 1, ALL);

		expect(perSource.map((p) => p.source).sort()).toEqual(['joox', 'kuwo', 'netease', 'qq']);
		// interleave stays PLAYBACK_ORDER (joox → kuwo → qq → netease among the tested four)
		// regardless of settle order
		expect(interleaved.map((t) => t.uid)).toEqual([
			'joox:j1',
			'kuwo:k1',
			'qq:q1',
			'netease:n1'
		]);
	});

	it('fires onPartial ONCE with pending:0 on a cache HIT', async () => {
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		// warm the cache (cold fetch)
		await searchAll('hitkw', 1, ALL);

		// second call is a HIT — onPartial must fire exactly once, pending 0, full set
		const partials: PartialSearchResult[] = [];
		await searchAll('hitkw', 1, ALL, undefined, (pt) => partials.push(pt));

		expect(partials.length).toBe(1);
		expect(partials[0].pending).toBe(0);
		expect(partials[0].interleaved.map((t) => t.uid)).toContain('netease:n1');
	});
});

describe('searchAllUncached inter-source stagger (GAPLESS-PREFETCH)', () => {
	it('sleep(ms) resolves after ~ms (native setTimeout pattern)', async () => {
		vi.useFakeTimers();
		try {
			let settled = false;
			const p = sleep(50).then(() => {
				settled = true;
			});
			expect(settled).toBe(false);
			await vi.advanceTimersByTimeAsync(50);
			await p;
			expect(settled).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('exports a small stagger constant in the 150-300ms band', () => {
		expect(SEARCH_STAGGER_MS).toBeGreaterThanOrEqual(150);
		expect(SEARCH_STAGGER_MS).toBeLessThanOrEqual(300);
	});

	it('staggers adapter launches — adapter[1] is not invoked until the timer advances', async () => {
		vi.useFakeTimers();
		try {
			const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
			const q = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
			const k = vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
			const j = vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);

			const done = searchAll('staggerkw', 1, ALL);
			// Let the synchronous fan-out launch + adapter[0]'s 0ms sleep flush.
			// PLAYBACK_ORDER among the tested four is joox → kuwo → qq → netease, so
			// adapter[0]=joox, [1]=kuwo, [2]=qq, [3]=netease (quick-261102-sqn).
			await vi.advanceTimersByTimeAsync(0);
			expect(j).toHaveBeenCalledTimes(1);
			// adapter[1] (kuwo) must still be waiting on its SEARCH_STAGGER_MS sleep.
			expect(k).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(SEARCH_STAGGER_MS);
			expect(k).toHaveBeenCalledTimes(1);
			// qq at 2x, netease at 3x — still pending until their windows pass.
			expect(q).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(SEARCH_STAGGER_MS * 2);
			expect(q).toHaveBeenCalledTimes(1);
			expect(n).toHaveBeenCalledTimes(1);

			const { perSource, interleaved } = await done;
			expect(perSource.map((p) => p.source).sort()).toEqual([
				'joox',
				'kuwo',
				'netease',
				'qq'
			]);
			// final membership matches the un-staggered PLAYBACK_ORDER interleave
			expect(interleaved.map((t) => t.uid)).toEqual([
				'joox:j1',
				'kuwo:k1',
				'qq:q1',
				'netease:n1'
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('aborting during the stagger window stops later adapters from being invoked', async () => {
		vi.useFakeTimers();
		try {
			const n = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([mk('netease', 'n1')]);
			const q = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([mk('qq', 'q1')]);
			const k = vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([mk('kuwo', 'k1')]);
			const j = vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([mk('joox', 'j1')]);

			const ac = new AbortController();
			const done = searchAll('abortstagger', 1, ALL, ac.signal);
			// adapter[0] (joox, PLAYBACK_ORDER) fires immediately; the rest are still in their
			// sleep windows.
			await vi.advanceTimersByTimeAsync(0);
			expect(j).toHaveBeenCalledTimes(1);
			expect(n).not.toHaveBeenCalled();

			// Abort BEFORE the later windows elapse — they must be skipped.
			ac.abort();
			await vi.advanceTimersByTimeAsync(SEARCH_STAGGER_MS * 4);
			await done;

			expect(n).not.toHaveBeenCalled();
			expect(k).not.toHaveBeenCalled();
			expect(q).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('ensureTrackDetails (registry dispatch + readiness guard)', () => {
	// quick-260629-nyl Task 3: a netease (lyric-capable) track that resolves WITHOUT an lrc now arms
	// the bounded cross-source lyric fallback (a searchAll). Stub every source's search to [] so the
	// fallback finds no candidate and returns instantly (no real network) — these readiness/dispatch
	// tests are about the PRIMARY resolve, not the fallback (which has its own describe block below).
	function stubEmptySearches() {
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		}
	}

	it('dispatches to SOURCES[track.source].resolve when not yet loaded', async () => {
		stubEmptySearches();
		const t = mk('netease', 'n1');
		const resolved = { ...t, detailsLoaded: true, audioUrl: 'https://cdn/x.mp3' };
		const spy = vi.spyOn(SOURCES.netease, 'resolve').mockResolvedValue(resolved);

		const out = await ensureTrackDetails(t);
		expect(spy).toHaveBeenCalledOnce();
		expect(out.audioUrl).toBe('https://cdn/x.mp3');
	});

	it('re-resolves a Netease track whose lrcUrl is set but lrc not yet fetched', async () => {
		// readiness guard: detailsLoaded && audioUrl && (lrc || !lrcUrl)
		// here lrc=null and lrcUrl set → (null || !set) = false → NOT ready → re-resolve
		const t = mk('netease', 'n1', 1, {
			detailsLoaded: true,
			audioUrl: 'https://cdn/x.mp3',
			lrc: null,
			lrcUrl: 'https://cdn/x.lrc'
		});
		const spy = vi.spyOn(SOURCES.netease, 'resolve').mockResolvedValue({ ...t, lrc: '[00:01]hi' });

		const out = await ensureTrackDetails(t);
		expect(spy).toHaveBeenCalledOnce();
		expect(out.lrc).toBe('[00:01]hi');
	});

	it('returns early (no resolve) when fully loaded AND the url is fresh', async () => {
		const t = mk('netease', 'n1', 1, {
			detailsLoaded: true,
			audioUrl: 'https://cdn/x.mp3',
			lrc: '[00:01]hi',
			lrcUrl: 'https://cdn/x.lrc',
			resolvedAt: Date.now()
		});
		const spy = vi.spyOn(SOURCES.netease, 'resolve');

		const out = await ensureTrackDetails(t);
		expect(spy).not.toHaveBeenCalled();
		expect(out).toBe(t);
	});

	// debug slow-cold-start-first-playing: the guard used to trust `detailsLoaded && audioUrl` with
	// no age check, so a url `prefetchNext` filled minutes earlier was handed back as-is. CN audio
	// urls are signed and short-lived, so that "38ms resolve" served an already-dead url and the
	// player then burned ~8.4s per strike discovering it. Re-resolving costs ~100ms — always cheaper.
	it('RE-RESOLVES a fully-loaded track whose url has aged past the trust window', async () => {
		stubEmptySearches();
		const stale = Date.now() - (RESOLVE_URL_TTL_S * 1000 + 1);
		const t = mk('netease', 'n1', 1, {
			detailsLoaded: true,
			audioUrl: 'https://cdn/stale.mp3',
			lrc: '[00:01]hi',
			lrcUrl: 'https://cdn/x.lrc',
			resolvedAt: stale
		});
		const spy = vi
			.spyOn(SOURCES.netease, 'resolve')
			.mockResolvedValue({ ...t, audioUrl: 'https://cdn/fresh.mp3', resolvedAt: undefined });

		const out = await ensureTrackDetails(t);

		expect(spy).toHaveBeenCalledOnce();
		expect(out.audioUrl).toBe('https://cdn/fresh.mp3');
		// …and the fresh result is stamped, so the NEXT call short-circuits instead of looping.
		expect(out.resolvedAt).toBeGreaterThan(stale);
	});

	// An UNSTAMPED track is stale by construction — the safe default. Anything that acquired a url
	// outside this seam has never been age-validated, so it must re-resolve rather than be trusted.
	it('treats a missing resolvedAt as STALE and re-resolves', async () => {
		stubEmptySearches();
		const t = mk('netease', 'n1', 1, {
			detailsLoaded: true,
			audioUrl: 'https://cdn/x.mp3',
			lrc: '[00:01]hi',
			lrcUrl: 'https://cdn/x.lrc'
		});
		const spy = vi
			.spyOn(SOURCES.netease, 'resolve')
			.mockResolvedValue({ ...t, audioUrl: 'https://cdn/fresh.mp3' });

		await ensureTrackDetails(t);
		expect(spy).toHaveBeenCalledOnce();
	});

	// A fall-through (every source missed / aborted) returns the INPUT track untouched. Stamping it
	// would mark a url this call never validated as freshly-verified — the exact bug, re-introduced.
	it('does NOT stamp resolvedAt when the resolve falls through unresolved', async () => {
		stubEmptySearches();
		const t = mk('netease', 'n1', 1, { detailsLoaded: false, audioUrl: null });
		vi.spyOn(SOURCES.netease, 'resolve').mockResolvedValue({ ...t, audioUrl: null });

		const out = await ensureTrackDetails(t);
		expect(out.resolvedAt).toBeUndefined();
	});

	it('forwards an explicit per-call quality to the adapter resolve (WR-07 download path)', async () => {
		stubEmptySearches();
		const t = mk('qq', 'q1');
		const resolved = { ...t, detailsLoaded: true, audioUrl: 'https://cdn/x.flac' };
		const spy = vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue(resolved);

		await ensureTrackDetails(t, undefined, 'lossless');
		expect(spy).toHaveBeenCalledOnce();
		// (track, signal, quality) — the download tier reaches the adapter WITHOUT touching
		// the global settings.defaultQuality (the old temporary-swap shared-state race).
		expect(spy.mock.calls[0][2]).toBe('lossless');
	});
});

// quick-260629-nyl Task 3: bounded cross-source lyric fallback. When the primary source resolves a
// playable track with NO lrc, ensureTrackDetails does ONE cross-source lookup (searchAll + matchKey/
// scoreMatch) and copies a matched DIFFERENT source's lrc across — without touching the primary
// audioUrl. It is bounded (one fallback resolve), never-throws, and never fires for lyric-less sources.
// quick-261201-ytfp — a PLAYBACK resolve (deferLyrics) whose adapter deferred its lyrics must not run
// the serial crossSourceLyric (searchAll + a candidate resolve) on the critical path; the player's
// backfill re-resolve (marker in, no opts) still runs it. Failing-if-broken: dropping the
// adapterDeferredLyrics guard fails the first test; over-widening it (skip whenever deferLyrics, or
// whenever the marker is set) fails the second or third.
describe('ensureTrackDetails — deferLyrics keeps crossSourceLyric off the critical path (quick-261201-ytfp)', () => {
	function stubSearches() {
		const ne = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);
		return ne;
	}

	it('skips crossSourceLyric when the adapter deferred its lyrics on this call, and threads opts to the adapter', async () => {
		const t = mk('ytmusic', 'dUlAfTZkjpE', 1, { artist: '摩四青年', title: '港耆' });
		const res = vi
			.spyOn(SOURCES.ytmusic, 'resolve')
			.mockImplementation(async (tr) => ({ ...tr, detailsLoaded: true, audioUrl: '/api/ytmusic/stream/x', lrc: null, lrcUnresolved: true }));
		const ne = stubSearches();
		const out = await ensureTrackDetails(t, undefined, undefined, { deferLyrics: true });
		expect(out.audioUrl).toBe('/api/ytmusic/stream/x');
		expect(out.lrcUnresolved).toBe(true);
		expect(res.mock.calls[0][3]).toEqual({ deferLyrics: true });
		expect(ne).not.toHaveBeenCalled();
	});

	it('still runs crossSourceLyric for a deferLyrics caller whose adapter did NOT defer (other sources unchanged)', async () => {
		const t = mk('qq', 'q1', 1, { artist: 'Jay', title: 'Sunny' });
		vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue({ ...t, detailsLoaded: true, audioUrl: 'https://cdn/qq.flac', lrc: null });
		const ne = stubSearches();
		await ensureTrackDetails(t, undefined, undefined, { deferLyrics: true });
		expect(ne).toHaveBeenCalled();
	});

	it('the backfill re-resolve (marker in, no opts) still runs crossSourceLyric', async () => {
		const t = mk('ytmusic', 'v9', 1, { artist: 'A', title: 'B', lrcUnresolved: true, detailsLoaded: false });
		vi.spyOn(SOURCES.ytmusic, 'resolve').mockImplementation(async (tr) => ({ ...tr, detailsLoaded: true, audioUrl: '/api/ytmusic/stream/v9', lrc: null }));
		const ne = stubSearches();
		await ensureTrackDetails(t);
		expect(ne).toHaveBeenCalled();
	});
});

describe('ensureTrackDetails — cross-source lyric fallback (quick-260629-nyl)', () => {
	it('fills lrc from a DIFFERENT source when the primary resolves a playable track with no lrc', async () => {
		// Primary qq track resolves playable but lyric-less. A matching netease candidate (same
		// artist+title via matchKey) HAS the lyric. The returned track keeps qq's audioUrl + gains the lrc.
		const primary = mk('qq', 'q1', 1, { artist: 'Jay', title: 'Sunny' });
		const qqResolved = { ...primary, detailsLoaded: true, audioUrl: 'https://cdn/qq.flac', lrc: null };
		const qqResolve = vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue(qqResolved);

		// searchAll fan-out: netease yields a same-song candidate; the others are empty.
		const neCand = mk('netease', 'n9', 1, { artist: 'Jay', title: 'Sunny' });
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([neCand]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);
		// The netease candidate resolves WITH a lyric.
		const neResolve = vi
			.spyOn(SOURCES.netease, 'resolve')
			.mockResolvedValue({ ...neCand, detailsLoaded: true, audioUrl: 'https://cdn/ne.mp3', lrc: '[00:01]cross' });

		const out = await ensureTrackDetails(primary);

		expect(qqResolve).toHaveBeenCalledOnce();
		expect(out.audioUrl).toBe('https://cdn/qq.flac'); // primary audio preserved
		expect(out.lrc).toBe('[00:01]cross'); // cross-source lyric copied across
		// Bounded: at most ONE fallback candidate resolved.
		expect(neResolve).toHaveBeenCalledOnce();
	});

	it('does NOT fire the fallback when the primary already produced lyrics', async () => {
		const primary = mk('qq', 'q1', 1, { artist: 'Jay', title: 'Sunny' });
		vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue({
			...primary,
			detailsLoaded: true,
			audioUrl: 'https://cdn/qq.flac',
			lrc: '[00:00]already'
		});
		const neSearch = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]);

		const out = await ensureTrackDetails(primary);
		expect(out.lrc).toBe('[00:00]already');
		expect(neSearch).not.toHaveBeenCalled(); // no fallback searchAll
	});

	it('does NOT fire the fallback for a genuinely lyric-less source (jamendo)', async () => {
		const primary = mk('jamendo', 'j1', 1, { artist: 'Free', title: 'Track' });
		vi.spyOn(SOURCES.jamendo, 'resolve').mockResolvedValue({
			...primary,
			detailsLoaded: true,
			audioUrl: 'https://cdn/jam.mp3',
			lrc: null
		});
		const neSearch = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([]);

		const out = await ensureTrackDetails(primary);
		expect(out.lrc).toBeNull();
		expect(neSearch).not.toHaveBeenCalled(); // lyric-less source never triggers the fallback
	});

	it('never throws and returns the primary track unchanged when the fallback search fails', async () => {
		const primary = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Sunny' });
		const resolved = { ...primary, detailsLoaded: true, audioUrl: 'https://cdn/kw.mp3', lrc: null };
		vi.spyOn(SOURCES.kuwo, 'resolve').mockResolvedValue(resolved);
		// Every source search rejects → searchAll still resolves (allSettled) with no candidates;
		// the fallback finds nothing and returns the primary track lyric-less, never throwing.
		vi.spyOn(SOURCES.netease, 'search').mockRejectedValue(new Error('boom'));
		vi.spyOn(SOURCES.qq, 'search').mockRejectedValue(new Error('boom'));
		vi.spyOn(SOURCES.kuwo, 'search').mockRejectedValue(new Error('boom'));
		vi.spyOn(SOURCES.joox, 'search').mockRejectedValue(new Error('boom'));

		const out = await ensureTrackDetails(primary);
		expect(out.audioUrl).toBe('https://cdn/kw.mp3');
		expect(out.lrc).toBeNull();
	});
});

// Phase 26 (RESOLVE-02, POLICY.md / spikes 001+002+004): a sourceless name-only stub (Plan 26-03's
// Last.fm track.getSimilar Up-Next shape) resolves kuwo-FIRST through a SINGLE source at a time —
// never a 7-source searchAll fan-out. It stops at the first source yielding a playable name-matching
// candidate, never-throws, and honors AbortSignal.
describe('resolveNameStub — registry-first single-source name resolution (RESOLVE-02)', () => {
	// Stub EVERY registered source's search so an unexpected walk step never hits the network.
	function stubAllEmpty() {
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		}
	}

	// debug/upnext-diverse-fallback-kuwo-dead (2026-08-31): the floor head moved kuwo → qq
	// (kuwo's upstream cert expired, every /api/kuwo/* 526s). The CONTRACT under test is unchanged:
	// search the FIRST enabled source only, stop at the first hit, never fan out.
	// quick-261102-sqn: the walk is PLAYBACK_ORDER — joox first, then kuwo, kugou, qq, netease…
	it('happy path: searches the FIRST source (joox) ONLY and returns a real playable Track', async () => {
		stubAllEmpty();
		const jxCand = mk('joox', 'j1', 1, { artist: 'Jay', title: 'Blue' });
		const jxSearch = vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([jxCand]);
		// joox resolves playable WITH an lrc so the cross-source lyric fallback never fires (which
		// would otherwise search other sources and defeat the "first source only" assertion).
		vi.spyOn(SOURCES.joox, 'resolve').mockResolvedValue({
			...jxCand,
			detailsLoaded: true,
			audioUrl: 'https://cdn/joox.flac',
			duration: 231, // proven, so the walk stops here (canon P20)
			lrc: '[00:01]x'
		});

		const out = await resolveNameStub('Jay', 'Blue');

		expect(out?.uid).toBe('joox:j1');
		expect(out?.source).toBe('joox');
		expect(out?.audioUrl).toBe('https://cdn/joox.flac');
		// SINGLE-SOURCE + stop-at-first-hit: joox searched exactly once; nothing later touched.
		expect(jxSearch).toHaveBeenCalledOnce();
		expect(SOURCES.kuwo.search).not.toHaveBeenCalled();
		expect(SOURCES.qq.search).not.toHaveBeenCalled();
	});

	it('advances to kuwo (single-source) when joox misses', async () => {
		stubAllEmpty();
		vi.spyOn(SOURCES.joox, 'search').mockResolvedValue([]); // floor head dry
		const kwCand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Blue' });
		const kwSearch = vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([kwCand]);
		vi.spyOn(SOURCES.kuwo, 'resolve').mockResolvedValue({
			...kwCand,
			detailsLoaded: true,
			audioUrl: 'https://cdn/kw.mp3',
			duration: 231, // proven, so the walk stops here (canon P20)
			lrc: '[00:01]x'
		});

		const out = await resolveNameStub('Jay', 'Blue');

		expect(out?.uid).toBe('kuwo:k1');
		expect(kwSearch).toHaveBeenCalledOnce();
		// qq is AFTER kuwo in PLAYBACK_ORDER → never reached once kuwo hits.
		expect(SOURCES.qq.search).not.toHaveBeenCalled();
	});

	it('returns null (never throws) when every source misses', async () => {
		stubAllEmpty();
		const out = await resolveNameStub('Nobody', 'Nothing');
		expect(out).toBeNull();
	});

	// quick-261103-cjk: a bilingual title defeats the strict CN engines under its full
	// spelling (live probe, 2026-11-03), so a total miss earns ONE more walk with the
	// CJK-half search string. searchAll folds keywords to Simplified, so the adapter sees
	// "陈柏宇 车匙" on the split pass.
	it('bilingual title: the walk asks a CN source for the CJK half at once (conv-756)', async () => {
		stubAllEmpty();
		const cand = mk('joox', 'car', 1, { artist: '陈柏宇', title: '车匙' });
		const jxSearch = vi
			.spyOn(SOURCES.joox, 'search')
			.mockImplementation(async (kw: string) => (kw === '陈柏宇 车匙' ? [cand] : []));
		vi.spyOn(SOURCES.joox, 'resolve').mockResolvedValue({
			...cand,
			detailsLoaded: true,
			audioUrl: 'https://cdn/car.flac',
			lrc: '[00:01]x'
		});

		const out = await resolveNameStub('陳柏宇', '車匙 - Car Key');

		expect(out?.uid).toBe('joox:car');
		expect(out?.audioUrl).toBe('https://cdn/car.flac');
		expect(jxSearch.mock.calls.map((c) => c[0])).toEqual(['陈柏宇 车匙']);
	});

	it('returns null when the signal is already aborted (no search issued)', async () => {
		stubAllEmpty();
		const ac = new AbortController();
		ac.abort();
		const out = await resolveNameStub('Jay', 'Blue', ac.signal);
		expect(out).toBeNull();
		expect(SOURCES.qq.search).not.toHaveBeenCalled();
	});

	it('does NOT adopt an UNRELATED (different-song) candidate — sameSongKey gate (WR-06)', async () => {
		stubAllEmpty();
		// the floor head returns a totally different song → must be rejected, walk continues, ends null.
		const wrong = mk('qq', 'w', 1, { artist: 'Other', title: 'Different', audioUrl: 'https://cdn/x.mp3' });
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([wrong]);
		const qqResolve = vi.spyOn(SOURCES.qq, 'resolve');

		const out = await resolveNameStub('Jay', 'Blue');
		expect(out).toBeNull();
		expect(qqResolve).not.toHaveBeenCalled(); // never even resolved the mismatch
	});

	// 27-04 (YT-RESILIENCE-01): ytmusic is enabledByDefault (searchable) but autoResolveEligible:false,
	// so the kuwo-first name-stub walk must SKIP it — an Up-Next name stub never auto-resolves to a
	// searchable-but-off-the-hot-path source (search-page + explicit-pick only).
	it('EXCLUDES ytmusic from the kuwo-first name-stub walk (off the auto-resolve floor)', async () => {
		stubAllEmpty(); // every source dry → the walk covers all ELIGIBLE sources, then returns null
		const out = await resolveNameStub('Nobody', 'Nothing');

		expect(out).toBeNull();
		// The walk DID run (kuwo, the floor, was searched)…
		expect(SOURCES.kuwo.search).toHaveBeenCalled();
		// …but ytmusic (autoResolveEligible:false) was NEVER searched — it is not an auto-resolve target.
		expect(SOURCES.ytmusic.search).not.toHaveBeenCalled();
	});

	// quick-261102-cov1 (user report 2026-11-02): the artist-identity gate at this
	// adoption seam. A name stub credited to 周杰倫 must never come back as a
	// different artist's 同人 cover （阿傑）, however playable the cover row is.
	it('(cov1-a) official fails resolve on qq + playable cover on netease + official on kuwo → the kuwo OFFICIAL plays; the cover is never resolved', async () => {
		stubAllEmpty();
		const qqOfficial = mk('qq', 'qoff', 1, { artist: '周杰倫', title: '說了再見' });
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([qqOfficial]);
		// qq's official row resolves WITHOUT a URL (locked tier) → the walk must move on.
		vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue({
			...qqOfficial,
			detailsLoaded: true,
			audioUrl: null,
			lrc: '[00:01]x'
		});
		const neCover = mk('netease', '3388515483', 1, { artist: '阿傑', title: '說了再見' });
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([neCover]);
		const neResolve = vi.spyOn(SOURCES.netease, 'resolve');
		const kwOfficial = mk('kuwo', 'koff', 1, { artist: '周杰倫', title: '說了再見' });
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([kwOfficial]);
		vi.spyOn(SOURCES.kuwo, 'resolve').mockResolvedValue({
			...kwOfficial,
			detailsLoaded: true,
			audioUrl: 'https://cdn/kw.mp3',
			lrc: '[00:01]x'
		});

		const out = await resolveNameStub('周杰倫', '說了再見');

		expect(out?.uid).toBe('kuwo:koff');
		expect(out?.artist).toBe('周杰倫');
		// The cover ranked EMPTY at netease (gated before ranking) → never resolved.
		expect(neResolve).not.toHaveBeenCalled();
	});

	it('(cov1-b) only covers exist anywhere → null, and no cover is ever resolved', async () => {
		stubAllEmpty();
		const qqCover = mk('qq', 'qc', 1, { artist: '阿傑', title: '說了再見' });
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([qqCover]);
		const qqResolve = vi.spyOn(SOURCES.qq, 'resolve');
		const neCover = mk('netease', '3388515483', 1, { artist: '阿傑', title: '說了再見' });
		vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([neCover]);
		const neResolve = vi.spyOn(SOURCES.netease, 'resolve');

		const out = await resolveNameStub('周杰倫', '說了再見');

		expect(out).toBeNull();
		expect(qqResolve).not.toHaveBeenCalled();
		expect(neResolve).not.toHaveBeenCalled();
	});

	it('(cov1-c) a duet credit containing the stub artist counts as the original', async () => {
		stubAllEmpty();
		const duet = mk('qq', 'qd', 1, { artist: '周杰倫/蔡依林', title: '說了再見' });
		vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([duet]);
		vi.spyOn(SOURCES.qq, 'resolve').mockResolvedValue({
			...duet,
			detailsLoaded: true,
			audioUrl: 'https://cdn/duet.mp3',
			lrc: '[00:01]x'
		});

		const out = await resolveNameStub('周杰倫', '說了再見');
		expect(out?.uid).toBe('qq:qd');
	});
});

// Phase 26 (RESOLVE-02): ensureTrackDetails routes a marked name-stub through resolveNameStub and
// returns the resolved REAL Track (new source + uid); a normal source-bearing track path is unchanged.
describe('ensureTrackDetails — name-stub routing (RESOLVE-02)', () => {
	it('routes a resolveByName stub through the kuwo-first resolver', async () => {
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		}
		const kuwoCand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Blue' });
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([kuwoCand]);
		vi.spyOn(SOURCES.kuwo, 'resolve').mockResolvedValue({
			...kuwoCand,
			detailsLoaded: true,
			audioUrl: 'https://cdn/kw.mp3',
			lrc: '[00:01]x'
		});

		// Sourceless name-only stub: placeholder source, no songid, resolveByName marker set.
		const stub = mk('kuwo', '', 1, {
			resolveByName: true,
			detailsLoaded: false,
			artist: 'Jay',
			title: 'Blue'
		});

		const out = await ensureTrackDetails(stub);
		expect(out.uid).toBe('kuwo:k1');
		expect(out.source).toBe('kuwo');
		expect(out.audioUrl).toBe('https://cdn/kw.mp3');
		// Proves the name-resolver path (which SEARCHES) ran — not a direct SOURCES[source].resolve
		// dispatch on the placeholder stub (which would issue no search).
		expect(SOURCES.kuwo.search).toHaveBeenCalledOnce();
	});
});

// Phase 26 (RESOLVE-02): crossSourceLyric is bounded to a SINGLE-source lyric lookup (registry-order
// walk, skip own source + LYRICLESS_SOURCES), never the old all-enabled searchAll fan-out.
describe('ensureTrackDetails — crossSourceLyric is single-source (RESOLVE-02)', () => {
	it('fills lrc via a SINGLE-source lookup and never fans out to all sources', async () => {
		// Primary joox resolves playable but lyric-less (joox IS lyric-capable → fallback fires).
		const primary = mk('joox', 'j1', 1, { artist: 'Jay', title: 'Rain' });
		vi.spyOn(SOURCES.joox, 'resolve').mockResolvedValue({
			...primary,
			detailsLoaded: true,
			audioUrl: 'https://cdn/joox.mp3',
			lrc: null
		});
		// kuwo is FIRST in the walk (PLAYBACK_ORDER; joox is the own source → skipped).
		const kwCand = mk('kuwo', 'k9', 1, { artist: 'Jay', title: 'Rain' });
		const kwSearch = vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([kwCand]);
		const neSearch = vi.spyOn(SOURCES.netease, 'search').mockResolvedValue([]);
		const qqSearch = vi.spyOn(SOURCES.qq, 'search').mockResolvedValue([]);
		const kwResolve = vi
			.spyOn(SOURCES.kuwo, 'resolve')
			.mockResolvedValue({ ...kwCand, detailsLoaded: true, audioUrl: 'https://cdn/kw.flac', lrc: '[00:02]cross' });

		const out = await ensureTrackDetails(primary);

		expect(out.audioUrl).toBe('https://cdn/joox.mp3'); // primary audio preserved
		expect(out.lrc).toBe('[00:02]cross'); // lyric copied from the single-source candidate
		// SINGLE-source, stop-at-first: kuwo searched once; qq/netease never searched (no fan-out).
		expect(kwSearch).toHaveBeenCalledOnce();
		expect(neSearch).not.toHaveBeenCalled();
		expect(qqSearch).not.toHaveBeenCalled();
		// bounded: at most ONE candidate resolved.
		expect(kwResolve).toHaveBeenCalledOnce();
	});
});

// 37-D-03: the SAME walk, reached by NAME with no Track and no skipped source. A `device:` track's
// `source` is the 34-D-01 placeholder 'kuwo' — the best CN lyric source — so the name-only entry
// point must skip nothing. The return is a bare string, so no caller can adopt an audioUrl from it.
describe('lyricByName — name-only lyric walk (37-D-03)', () => {
	/** Every source silent by default, so "which rung ran" is provable rather than inferred. */
	function silenceAllSearches() {
		const spies: Partial<Record<SourceId, ReturnType<typeof vi.spyOn>>> = {};
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			spies[id] = vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		}
		return spies;
	}

	it('walks the kuwo rung crossSourceLyric would skip for a device track', async () => {
		const search = silenceAllSearches();
		const cand = mk('kuwo', 'k9', 1, { artist: 'Jay', title: 'Rain' });
		search.kuwo!.mockResolvedValue([cand]);
		const kuwoResolve = vi
			.spyOn(SOURCES.kuwo, 'resolve')
			.mockResolvedValue({ ...cand, detailsLoaded: true, audioUrl: 'https://cdn/kw.mp3', lrc: '[00:02]kw' });

		const out = await lyricByName('Jay', 'Rain', new AbortController().signal);

		expect(out).toBe('[00:02]kw');
		expect(search.kuwo).toHaveBeenCalledOnce();
		expect(kuwoResolve).toHaveBeenCalledOnce();
		// A bare string — structurally incapable of carrying an audioUrl back to a device track.
		expect(typeof out === 'string' || out === null).toBe(true);
	});

	it('returns null with ZERO searches for an empty artist AND title', async () => {
		const search = silenceAllSearches();
		const out = await lyricByName('', '', new AbortController().signal);
		expect(out).toBeNull();
		for (const id of Object.keys(SOURCES) as SourceId[]) expect(search[id]).not.toHaveBeenCalled();
	});

	it('returns null with ZERO searches when the signal is already aborted', async () => {
		const search = silenceAllSearches();
		const ac = new AbortController();
		ac.abort();
		const out = await lyricByName('Jay', 'Rain', ac.signal);
		expect(out).toBeNull();
		for (const id of Object.keys(SOURCES) as SourceId[]) expect(search[id]).not.toHaveBeenCalled();
	});
});

// quick-260919-1we (D-5): the picker's collector. Same per-source step as the walk (lyricFromSource),
// but ENUMERATE-ALL in parallel instead of stop-at-first, because the user is choosing. The
// describe block above (lyricByName) is the regression gate for that extraction and is deliberately
// left unmodified.
describe('collectLyricCandidates — every source with an LRC (quick-260919-1we)', () => {
	const LYRICLESS: SourceId[] = ['jamendo', 'audius', 'fivesing', 'ccmixter', 'bandcamp'];

	/** Every source silent by default, so "which rung ran" is provable rather than inferred. */
	function silenceAllSearches() {
		const spies: Partial<Record<SourceId, ReturnType<typeof vi.spyOn>>> = {};
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			spies[id] = vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		}
		return spies;
	}

	it('returns ONE {source,lrc} per source that yields an LRC and omits the dry ones', async () => {
		const search = silenceAllSearches();
		const kw = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]kw' });
		const qq = mk('qq', 'q1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]qq' });
		search.kuwo!.mockResolvedValue([kw]);
		search.qq!.mockResolvedValue([qq]);
		// netease matches by name but resolves lyric-less → absent from the result.
		const ne = mk('netease', 'n1', 1, { artist: 'Jay', title: 'Rain' });
		search.netease!.mockResolvedValue([ne]);
		vi.spyOn(SOURCES.netease, 'resolve').mockResolvedValue({
			...ne,
			detailsLoaded: true,
			audioUrl: 'https://cdn/ne.mp3',
			lrc: null
		});

		const out = await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);

		expect(out.map((c) => c.source).sort()).toEqual(['kuwo', 'qq']);
		expect(out.find((c) => c.source === 'kuwo')?.lrc).toBe('[00:01]kw');
		expect(out.find((c) => c.source === 'qq')?.lrc).toBe('[00:01]qq');
	});

	it('preserves REGISTRY order, not completion order (a parallel fan-out settles out of order)', async () => {
		const search = silenceAllSearches();
		// Deliberately invert completion order against PLAYBACK_ORDER (kuwo, qq, netease):
		// netease answers instantly, kuwo answers last. Positional Promise.all is what keeps the
		// picker rows stable, not the order the network happened to reply in.
		const delays: Partial<Record<SourceId, number>> = { kuwo: 30, qq: 15, netease: 0 };
		for (const id of ['qq', 'netease', 'kuwo'] as SourceId[]) {
			search[id]!.mockImplementation(
				async () =>
					new Promise((res) =>
						setTimeout(
							() => res([mk(id, `${id}1`, 1, { artist: 'Jay', title: 'Rain', lrc: `[00:01]${id}` })]),
							delays[id]
						)
					)
			);
		}
		const out = await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);
		expect(out.map((c) => c.source)).toEqual(['kuwo', 'qq', 'netease']);
	});

	it('never searches a LYRICLESS_SOURCES member', async () => {
		const search = silenceAllSearches();
		search.kuwo!.mockResolvedValue([
			mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]kw' })
		]);
		await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);
		for (const id of LYRICLESS) expect(search[id]).not.toHaveBeenCalled();
	});

	it('a THROWING source degrades to its own absence — the others still come back', async () => {
		const search = silenceAllSearches();
		search.netease!.mockRejectedValue(new Error('upstream drift'));
		search.kuwo!.mockResolvedValue([
			mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]kw' })
		]);
		search.qq!.mockResolvedValue([
			mk('qq', 'q1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]qq' })
		]);

		const out = await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);

		expect(out.map((c) => c.source).sort()).toEqual(['kuwo', 'qq']);
		expect(search.netease).toHaveBeenCalled();
	});

	it('an empty artist AND title issues zero searches and returns []', async () => {
		const search = silenceAllSearches();
		const out = await collectLyricCandidates('', '', new AbortController().signal);
		expect(out).toEqual([]);
		for (const id of Object.keys(SOURCES) as SourceId[]) expect(search[id]).not.toHaveBeenCalled();
	});

	it('a pre-aborted signal issues zero searches and returns []', async () => {
		const search = silenceAllSearches();
		const ac = new AbortController();
		ac.abort();
		const out = await collectLyricCandidates('Jay', 'Rain', ac.signal);
		expect(out).toEqual([]);
		for (const id of Object.keys(SOURCES) as SourceId[]) expect(search[id]).not.toHaveBeenCalled();
	});

	it('bounded: at most one candidate resolve per source (never a per-source fan-out)', async () => {
		const search = silenceAllSearches();
		const a = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain' });
		const b = mk('kuwo', 'k2', 2, { artist: 'Jay', title: 'Rain' });
		search.kuwo!.mockResolvedValue([a, b]);
		const kuwoResolve = vi
			.spyOn(SOURCES.kuwo, 'resolve')
			.mockResolvedValue({ ...a, detailsLoaded: true, audioUrl: 'https://cdn/kw.mp3', lrc: '[00:01]kw' });

		const out = await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);

		expect(out).toEqual([{ source: 'kuwo', lrc: '[00:01]kw' }]);
		expect(search.kuwo).toHaveBeenCalledOnce();
		expect(kuwoResolve).toHaveBeenCalledOnce();
	});

	it('quick-261014-lyrnotitle: title-only fallback when the with-artist pass is dry (fan cover)', async () => {
		const search = silenceAllSearches();
		// First pass ("FanSinger Rain") matches nothing; the title-only retry finds the
		// original recording's lyrics under a different artist name.
		const titleMatch = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]kw' });
		search.kuwo!.mockResolvedValueOnce([]).mockResolvedValue([titleMatch]);

		const out = await collectLyricCandidates('FanSinger', 'Rain', new AbortController().signal);

		expect(out).toEqual([{ source: 'kuwo', lrc: '[00:01]kw' }]);
		expect(search.kuwo).toHaveBeenCalledTimes(2);
	});

	it('quick-261014-lyrnotitle: no second pass when the with-artist pass already hit', async () => {
		const search = silenceAllSearches();
		search.kuwo!.mockResolvedValue([
			mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain', lrc: '[00:01]kw' })
		]);

		const out = await collectLyricCandidates('Jay', 'Rain', new AbortController().signal);

		expect(out).toEqual([{ source: 'kuwo', lrc: '[00:01]kw' }]);
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			if (LYRICLESS.includes(id)) continue;
			// quick-261116-srchrank: the walk enumerates DEFAULT-enabled sources — a source
			// that ships off (archive/bilibili) is not consulted until the user opts in.
			if (!SOURCES[id].enabledByDefault) continue;
			expect(search[id]).toHaveBeenCalledOnce();
		}
	});

	it('quick-261014-lyrnotitle: no fallback when the artist is already blank', async () => {
		const search = silenceAllSearches();

		const out = await collectLyricCandidates('', 'Rain', new AbortController().signal);

		expect(out).toEqual([]);
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			if (LYRICLESS.includes(id)) continue;
			// quick-261116-srchrank: the walk enumerates DEFAULT-enabled sources — a source
			// that ships off (archive/bilibili) is not consulted until the user opts in.
			if (!SOURCES[id].enabledByDefault) continue;
			expect(search[id]).toHaveBeenCalledOnce();
		}
	});

	it('quick-261014-lyrnotitle: the fallback still requires a TITLE match', async () => {
		const search = silenceAllSearches();
		// The retry must not adopt a same-artist different-song lyric: title mismatch filters out.
		const wrongTitle = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Thunder', lrc: '[00:01]kw' });
		search.kuwo!.mockResolvedValueOnce([]).mockResolvedValue([wrongTitle]);

		const out = await collectLyricCandidates('FanSinger', 'Rain', new AbortController().signal);

		expect(out).toEqual([]);
		expect(search.kuwo).toHaveBeenCalledTimes(2);
	});
});

// Phase 31 (31-D-08 / 31-D-06) + phase 32 (32-D-10 / 32-D-10b / 32-D-11): ensureTrackDetails reads
// the edge resolve cache at most ONCE, serially, before the resolveByName branch and before the
// adapter dispatch. The cache is ADVISORY: a hit is a SHORTCUT PAST THE QQ SEARCH (the entry stores
// a permanent song_mid, never a playable url), and a miss / fault / failed qq resolve leaves the
// pre-existing path byte-identical. There is deliberately no client WRITE path (the edge fills its
// own entry out of band — a client-supplied mid would change what every other user in the PoP plays).
describe('ensureTrackDetails — edge resolve cache (32-D-10 / 32-D-10b)', () => {
	const MID = '003OUlho2gk0Ny';
	/** 32-D-10: the mid + the avail hints. url-LESS — the shape the edge SEARCH fill writes. */
	const HIT: ResolveEntry = {
		source: 'qq',
		songid: MID,
		avail: { qq: 'ok' },
		url: null,
		urlExp: null,
		urlQuality: null
	};
	/** 32-D-20: the same entry once the edge's refresh-on-read warmed its lossless url. */
	const CACHED_URL = 'https://isure6.stream.qqmusic.qq.com/sq.flac';
	const URL_HIT: ResolveEntry = {
		...HIT,
		url: CACHED_URL,
		urlExp: Date.now() + 900_000,
		urlQuality: 'lossless'
	};

	/** Spy every source's search AND resolve so "zero source calls" is provable, not inferred. */
	function spyAllSources() {
		const search: Partial<Record<SourceId, ReturnType<typeof vi.spyOn>>> = {};
		const resolve: Partial<Record<SourceId, ReturnType<typeof vi.spyOn>>> = {};
		for (const id of Object.keys(SOURCES) as SourceId[]) {
			search[id] = vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
			resolve[id] = vi.spyOn(SOURCES[id], 'resolve').mockImplementation(async (t) => t);
		}
		return { search, resolve };
	}

	/** What a qq detail resolve returns off a mid: url + lyrics + duration in ONE call (32-D-09). */
	const qqComplete = (t: Track): Track => ({
		...t,
		detailsLoaded: true,
		audioUrl: 'https://cdn.qq/flac.flac',
		lrc: '[00:01]hi',
		duration: 231
	});

	const nameStub = () =>
		mk('kuwo', '', 1, { resolveByName: true, detailsLoaded: false, artist: 'Jay', title: 'Blue' });

	// 32-D-10b — the single largest remaining latency win post-32-D-08: the entry stores a MID, so a
	// caller that already holds one can never gain from the 0-400ms serial lookup.
	// 32-D-20 NARROWS this, and the re-scoping below is an INTENDED assertion change, not a
	// weakening: with a url back in the entry a mid-holder CAN gain something (a zero-RTT playable
	// url), but only at the tier the url actually serves. So the skip now applies exactly to the
	// callers the url cannot serve — '320'/'128' — and those cases pin their tier explicitly
	// instead of relying on the ambient default. The lossless counterpart is asserted right after.
	describe('32-D-10b: a mid-holder the cached url cannot serve never reads the cache', () => {
		it('a qq-sourced track at the 320 tier skips the lookup entirely', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));

			const out = await ensureTrackDetails(mk('qq', MID), undefined, '320');

			expect(readResolveCache).not.toHaveBeenCalled();
			expect(out.audioUrl).toBe('https://cdn.qq/flac.flac');
			expect(spies.resolve.qq).toHaveBeenCalledOnce();
		});

		it('a non-qq 320-tier track carrying songMid/qqId also skips the lookup', async () => {
			const spies = spyAllSources();
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n.mp3',
				lrc: '[00:01]x'
			}));

			await ensureTrackDetails(mk('netease', 'n1', 1, { songMid: MID }), undefined, '320');
			await ensureTrackDetails(mk('netease', 'n2', 1, { qqId: MID }), undefined, '128');

			expect(readResolveCache).not.toHaveBeenCalled();
			expect(spies.resolve.netease).toHaveBeenCalledTimes(2);
		});

		it('a LOSSLESS-tier mid-holder DOES read — it can gain a zero-RTT url (32-D-20)', async () => {
			// ≤400ms bounded, against the 2.0-3.8s tang detail RTT a url hit saves. This is the
			// phase's primary persona, so the 32-04 skip must not apply to it.
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(null);

			await ensureTrackDetails(mk('qq', MID), undefined, 'lossless');

			expect(readResolveCache).toHaveBeenCalledTimes(1);
			expect(spies.resolve.qq).toHaveBeenCalledOnce();
		});

		it('a mid-LESS track still reads the cache, and logs the mid-less branch exactly once', async () => {
			spyAllSources();
			readResolveCache.mockResolvedValue(null);

			await ensureTrackDetails(mk('netease', 'n1', 1, { artist: 'Jay', title: 'Blue' }));

			expect(readResolveCache).toHaveBeenCalledTimes(1);
			expect(logAction).toHaveBeenCalledTimes(1);
			expect(logAction.mock.calls[0][0]).toBe('resolve.midless');
			expect(logAction.mock.calls[0][1]).toMatchObject({ source: 'netease', uid: 'netease:n1' });
		});

		it('never logs resolve.midless for a track that holds a mid — at EITHER tier', async () => {
			// 32-D-20 moved the READ gate but deliberately left the LOG condition alone, so the
			// Activity-log signal keeps meaning exactly "a cold resolve with no qq mid in hand".
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(null);

			await ensureTrackDetails(mk('qq', MID), undefined, '320');
			await ensureTrackDetails(mk('qq', MID), undefined, 'lossless');

			expect(logAction).not.toHaveBeenCalled();
		});
	});

	// 32-D-10: the hit branch REPLACES 31's T-31-04-01 source+songid equality gate. In 31 the entry
	// carried a URL, so adopting it for a different identity would have played another VERSION of the
	// song than the one the user picked. A MID entry is different in kind: switching a mid-less track
	// onto qq IS the phase's purpose, and a matchKey collision is repaired by the retained POST bust.
	describe('32-D-10: a mid hit is a shortcut PAST the qq search, not a finished resolve', () => {
		// quick-261102-sqn (DECISIONS.md §5, product call 2026-11-03): the qq-only cache obeys
		// PLAYBACK_ORDER — it never leads for a name stub (whose walk IS that order) nor for a row
		// whose own source outranks qq. These replace 32-D-10's "rewrites a name-stub onto qq".
		it('a name stub never reads the edge cache', async () => {
			spyAllSources();
			readResolveCache.mockResolvedValue(URL_HIT);
			await ensureTrackDetails(nameStub());
			expect(readResolveCache).not.toHaveBeenCalled();
		});

		it('a tapped joox/kuwo/kugou row is never re-pointed at qq', async () => {
			const spies = spyAllSources();
			readResolveCache.mockResolvedValue(URL_HIT);
			for (const src of ['joox', 'kuwo', 'kugou'] as SourceId[]) {
				const out = await ensureTrackDetails(mk(src, 'x1', 1, { artist: 'Jay', title: 'Blue (Live)' }));
				expect(out.source).toBe(src);
				expect(spies.resolve[src]).toHaveBeenCalled();
			}
			expect(readResolveCache).not.toHaveBeenCalled();
		});

		it('rewrites a source-bearing MID-LESS track onto qq (the 31 equality gate is superseded)', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(HIT);

			const out = await ensureTrackDetails(mk('netease', 'n1'));

			expect(out.source).toBe('qq');
			expect(out.uid).toBe(`qq:${MID}`);
			expect(out.audioUrl).toBe('https://cdn.qq/flac.flac');
			expect(spies.resolve.netease).not.toHaveBeenCalled();
		});

		it('the derived track handed to qq.resolve is mid-bearing and NOT already loaded', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(HIT);

			await ensureTrackDetails(mk('netease', 'n1'));

			const derived = spies.resolve.qq?.mock.calls[0][0] as Track;
			expect(derived.songid).toBe(MID);
			expect(derived.detailsLoaded).toBe(false);
			expect(derived.audioUrl).toBeNull();
		});

		it('registers the qq-RESOLVED url so reportDeadUrl can still bust a wrong mid (32-D-10a)', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(HIT);

			await ensureTrackDetails(mk('netease', 'n1', 1, { artist: 'Jay', title: 'Blue' }));

			expect(registerServedResolve).toHaveBeenCalledWith(
				'https://cdn.qq/flac.flac',
				'Jay',
				'Blue'
			);
		});

		it('a THROWING qq resolve off a cached mid falls through — a hit is never worse than a miss', async () => {
			// 31-D-11 advisory contract, carried forward: the failure path is load-bearing.
			const spies = spyAllSources();
			spies.resolve.qq?.mockRejectedValue(new Error('tang down'));
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n1.mp3',
				lrc: '[00:01]x'
			}));
			readResolveCache.mockResolvedValue(HIT);

			const out = await ensureTrackDetails(mk('netease', 'n1'));

			expect(out.audioUrl).toBe('https://cdn/n1.mp3'); // the ORIGINAL path ran
			expect(spies.resolve.netease).toHaveBeenCalledOnce();
			expect(registerServedResolve).not.toHaveBeenCalled();
		});

		it('a qq resolve that yields no audioUrl falls through to the original path', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => ({ ...t, detailsLoaded: true }));
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n1.mp3',
				lrc: '[00:01]x'
			}));
			readResolveCache.mockResolvedValue(HIT);

			const out = await ensureTrackDetails(mk('netease', 'n1'));

			expect(out.audioUrl).toBe('https://cdn/n1.mp3');
			expect(spies.resolve.netease).toHaveBeenCalledOnce();
		});

		it('a failed mid resolve on a NAME STUB still runs the full kuwo-first walk', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockRejectedValue(new Error('tang down'));
			const cand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Blue' });
			spies.search.kuwo?.mockResolvedValue([cand]);
			spies.resolve.kuwo?.mockResolvedValue({
				...cand,
				detailsLoaded: true,
				audioUrl: 'https://cdn/kw.mp3',
				lrc: '[00:01]x'
			});
			readResolveCache.mockResolvedValue(HIT);

			const out = await ensureTrackDetails(nameStub());

			expect(out.audioUrl).toBe('https://cdn/kw.mp3');
			expect(spies.search.kuwo).toHaveBeenCalledOnce();
		});

		it('a hit with a null songid (a cached KNOWN-NONE) is not adopted', async () => {
			const spies = spyAllSources();
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n1.mp3',
				lrc: '[00:01]x'
			}));
			readResolveCache.mockResolvedValue({
				source: null,
				songid: null,
				avail: { qq: 'dry' },
				url: null,
				urlExp: null,
				urlQuality: null
			});

			const out = await ensureTrackDetails(mk('netease', 'n1'));

			expect(out.audioUrl).toBe('https://cdn/n1.mp3');
			expect(spies.resolve.qq).not.toHaveBeenCalled();
		});
	});

	// 32-D-20 — the url layer. Read order is url → songid → cold walk. THE PROPERTY THAT MATTERS
	// here is not the fast hit, it is the POISONED one: a 403/dead/expired url must be, from the
	// caller's seat, byte-indistinguishable from a url-less hit. 31-D-11's accepted risk (a
	// globally shared signed CN url is IP/region-bound and WILL 403 for someone else in the PoP)
	// is re-accepted for the 0.44s ONLY because this fall-through is proven.
	describe('32-D-20: a url hit plays with zero tang RTT — and a poisoned one still plays', () => {
		it('URL HIT — adopts the cached url with ZERO source resolves', async () => {
			const spies = spyAllSources();
			readResolveCache.mockResolvedValue(URL_HIT);

			const out = await ensureTrackDetails(
				mk('netease', 'n1', 1, { artist: 'Jay', title: 'Blue' }),
				undefined,
				'lossless'
			);

			expect(out.audioUrl).toBe(CACHED_URL);
			// Identity is rewritten onto qq exactly as the mid path does.
			expect(out.source).toBe('qq');
			expect(out.songid).toBe(MID);
			expect(out.uid).toBe(`qq:${MID}`);
			expect(out.qqId).toBe(MID);
			expect(out.songMid).toBe(MID);
			expect(out.detailsLoaded).toBe(true);
			// A cached url carries NO lyrics, so the 31-D-08 flag comes back on this ONE path and the
			// player back-fills the pane off the critical path. A hit must never render worse than a miss.
			expect(out.lrcUnresolved).toBe(true);
			// The whole point: not one upstream call. This is the Phase-31-measured 0.44s path.
			for (const id of Object.keys(SOURCES) as SourceId[]) {
				expect(spies.resolve[id]).not.toHaveBeenCalled();
				expect(spies.search[id]).not.toHaveBeenCalled();
			}
			// Registered, so a later audio.error routes reportDeadUrl → POST bust → entry repaired.
			expect(registerServedResolve).toHaveBeenCalledWith(CACHED_URL, 'Jay', 'Blue');
		});

		it('POISONED HIT — a reported-dead url falls through to the mid path and PLAYS', async () => {
			// This is the plan's primary acceptance criterion. The client's readOrThrow nulls a url it
			// has already reported dead (asserted in resolve-cache-client.test.ts), so what catalog
			// sees is exactly this: the same entry, mid intact, url gone. From here the poisoned hit
			// must be byte-indistinguishable from a url-less hit — no throw, no error, a playable track.
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue({ ...URL_HIT, url: null, urlExp: null, urlQuality: null });

			const out = await ensureTrackDetails(mk('netease', 'n1'), undefined, 'lossless');

			expect(out.audioUrl).toBe('https://cdn.qq/flac.flac');
			expect(spies.resolve.qq).toHaveBeenCalledOnce();
			expect(out.uid).toBe(`qq:${MID}`);
		});

		it('TIER MISMATCH — a 320 caller ignores the lossless url and takes the mid path', async () => {
			// A shared single url cannot serve two tiers, and a cellular 'auto' user must never be
			// handed a 50MB FLAC. urlQuality is what makes that refusal possible.
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(URL_HIT);

			const out = await ensureTrackDetails(mk('netease', 'n1'), undefined, '320');

			expect(out.audioUrl).toBe('https://cdn.qq/flac.flac');
			expect(spies.resolve.qq).toHaveBeenCalledOnce();
			expect(registerServedResolve).not.toHaveBeenCalledWith(CACHED_URL, 'a', 'a');
		});

		it('MID GUARD — a track that already knows its OWN, different mid ignores the entry', async () => {
			// A matchKey collision folds two songs onto one key. A track that already carries its own
			// identity must never be re-pointed at somebody else's — neither by the url nor by the mid.
			const spies = spyAllSources();
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n1.mp3',
				lrc: '[00:01]x'
			}));
			readResolveCache.mockResolvedValue(URL_HIT);

			const out = await ensureTrackDetails(
				mk('netease', 'n1', 1, { songMid: 'A_DIFFERENT_MID' }),
				undefined,
				'lossless'
			);

			expect(out.audioUrl).toBe('https://cdn/n1.mp3');
			expect(out.uid).toBe('netease:n1');
			expect(spies.resolve.qq).not.toHaveBeenCalled();
		});

		it('MID GUARD — a track whose own mid MATCHES the entry does adopt the url', async () => {
			const spies = spyAllSources();
			readResolveCache.mockResolvedValue(URL_HIT);

			const out = await ensureTrackDetails(
				mk('netease', 'n1', 1, { songMid: MID }),
				undefined,
				'lossless'
			);

			expect(out.audioUrl).toBe(CACHED_URL);
			expect(spies.resolve.qq).not.toHaveBeenCalled();
		});

		it('FALL-THROUGH — a url with a NULL songid is ignored (shared PoP data is untrusted)', async () => {
			// Cannot happen by construction, which is exactly why it is asserted: the entry is shared,
			// text-keyed data and the client must not depend on the edge always being well-formed.
			const spies = spyAllSources();
			spies.resolve.netease?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/n1.mp3',
				lrc: '[00:01]x'
			}));
			readResolveCache.mockResolvedValue({ ...URL_HIT, songid: null });

			const out = await ensureTrackDetails(mk('netease', 'n1'), undefined, 'lossless');

			expect(out.audioUrl).toBe('https://cdn/n1.mp3');
			expect(spies.resolve.qq).not.toHaveBeenCalled();
		});
	});

	describe('a MISS / fault leaves the pre-existing path byte-identical (31-D-08 advisory)', () => {
		it('a MISS leaves the source-bearing path byte-identical', async () => {
			const spies = spyAllSources();
			spies.resolve.netease?.mockResolvedValue({
				...mk('netease', 'n1'),
				detailsLoaded: true,
				audioUrl: 'https://cdn/x.mp3'
			});
			readResolveCache.mockResolvedValue(null);

			const out = await ensureTrackDetails(mk('netease', 'n1'));

			expect(spies.resolve.netease).toHaveBeenCalledOnce();
			expect(out.audioUrl).toBe('https://cdn/x.mp3');
		});

		it('a MISS leaves the name-stub path byte-identical (the full kuwo-first walk still runs)', async () => {
			const spies = spyAllSources();
			const cand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Blue' });
			spies.search.kuwo?.mockResolvedValue([cand]);
			spies.resolve.kuwo?.mockResolvedValue({
				...cand,
				detailsLoaded: true,
				audioUrl: 'https://cdn/kw.mp3',
				lrc: '[00:01]x'
			});
			readResolveCache.mockResolvedValue(null);

			const out = await ensureTrackDetails(nameStub());

			expect(out.audioUrl).toBe('https://cdn/kw.mp3');
			expect(spies.search.kuwo).toHaveBeenCalledOnce();
		});

		it('a 404/500/malformed read (null sentinel) is indistinguishable from a miss', async () => {
			// The client maps EVERY fault to null, so catalog only ever sees "no cached data".
			const spies = spyAllSources();
			spies.resolve.kuwo?.mockResolvedValue({
				...mk('kuwo', 'k7'),
				detailsLoaded: true,
				audioUrl: 'https://cdn/k7.mp3'
			});
			readResolveCache.mockResolvedValue(null);

			const out = await ensureTrackDetails(mk('kuwo', 'k7'));

			expect(out.audioUrl).toBe('https://cdn/k7.mp3');
			expect(spies.resolve.kuwo).toHaveBeenCalledOnce();
		});
	});

	describe('31-D-06(c): the avail hints still thread into the name-stub walk', () => {
		it('a source marked dry is SKIPPED in the name-stub walk', async () => {
			const spies = spyAllSources();
			const cand = mk('joox', 'j1', 1, { artist: 'Jay', title: 'Blue' });
			spies.search.joox?.mockResolvedValue([cand]);
			spies.resolve.joox?.mockResolvedValue({
				...cand,
				detailsLoaded: true,
				audioUrl: 'https://cdn/joox.mp3',
				duration: 231,
				lrc: '[00:01]x'
			});
			readResolveCache.mockResolvedValue({
				source: null,
				songid: null,
				avail: { kuwo: 'dry' },
				url: null,
				urlExp: null,
				urlQuality: null
			});

			const out = await ensureTrackDetails(nameStub());

			expect(out.audioUrl).toBe('https://cdn/joox.mp3');
			expect(spies.search.kuwo).not.toHaveBeenCalled(); // the wasted call the hint exists to skip
		});

		it('an all-dry hint never EMPTIES the walk order', async () => {
			const spies = spyAllSources();
			const cand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Blue' });
			spies.search.kuwo?.mockResolvedValue([cand]);
			spies.resolve.kuwo?.mockResolvedValue({
				...cand,
				detailsLoaded: true,
				audioUrl: 'https://cdn/kw.mp3',
				lrc: '[00:01]x'
			});
			const avail = Object.fromEntries(
				(Object.keys(SOURCES) as SourceId[]).map((id) => [id, 'dry' as const])
			);
			readResolveCache.mockResolvedValue({
				source: null,
				songid: null,
				avail,
				url: null,
				urlExp: null,
				urlQuality: null
			});

			const out = await ensureTrackDetails(nameStub());

			// Every source is "dry" — the filter must degrade to the FULL order, not to nothing.
			expect(out.audioUrl).toBe('https://cdn/kw.mp3');
			expect(spies.search.kuwo).toHaveBeenCalledOnce();
		});
	});

	describe('read placement, bounds and supersedence', () => {
		it('the readiness guard short-circuits BEFORE any cache read', async () => {
			const t = mk('netease', 'n1', 1, {
				detailsLoaded: true,
				audioUrl: 'https://cdn/x.mp3',
				lrc: '[00:01]hi',
				lrcUrl: 'https://cdn/x.lrc',
				resolvedAt: Date.now() // guard now requires FRESH, not merely present
			});

			const out = await ensureTrackDetails(t);

			expect(out).toBe(t);
			expect(readResolveCache).not.toHaveBeenCalled();
		});

		it('an abort DURING the cache read returns the unresolved stub with no further work', async () => {
			const spies = spyAllSources();
			const ac = new AbortController();
			readResolveCache.mockImplementation(async () => {
				ac.abort(); // superseded mid-lookup (a newer play bumped the generation)
				return null;
			});
			const t = mk('netease', 'k1');

			const out = await ensureTrackDetails(t, ac.signal);

			expect(out).toBe(t);
			expect(spies.resolve.kuwo).not.toHaveBeenCalled();
		});

		it('threads the caller signal and the raw artist/title into the read', async () => {
			spyAllSources();
			const ac = new AbortController();
			readResolveCache.mockResolvedValue(null);

			await ensureTrackDetails(mk('netease', 'k1', 1, { artist: 'Jay', title: 'Blue' }), ac.signal);

			expect(readResolveCache).toHaveBeenCalledTimes(1);
			expect(readResolveCache).toHaveBeenCalledWith('Jay', 'Blue', ac.signal);
		});

		// The 31-D-08 LYRIC RE-RESOLVE BYPASS survives 32-D-10 for the paths that still produce a
		// url-only track (the offline blob path, and player.backfillLyrics handing one back): reading
		// the cache again would just re-run the mid shortcut for a track that already has its url.
		it('a marked lyric re-resolve SKIPS the cache and resolves lyrics through the source', async () => {
			const spies = spyAllSources();
			spies.resolve.kuwo?.mockImplementation(async (t: Track) => ({
				...t,
				detailsLoaded: true,
				audioUrl: 'https://cdn/cached.mp3',
				lrc: '[00:01]hi'
			}));

			const filled = await ensureTrackDetails(
				mk('kuwo', 'k1', 1, { lrcUnresolved: true, audioUrl: 'https://cdn/cached.mp3' })
			);

			expect(readResolveCache).not.toHaveBeenCalled();
			expect(spies.resolve.kuwo).toHaveBeenCalledOnce();
			expect(filled.lrc).toBe('[00:01]hi');
		});

		it('still reads the cache for a marked track that ALREADY has lyrics (marker is inert)', async () => {
			const spies = spyAllSources();
			spies.resolve.qq?.mockImplementation(async (t: Track) => qqComplete(t));
			readResolveCache.mockResolvedValue(HIT);

			const out = await ensureTrackDetails(
				mk('netease', 'k1', 1, { lrcUnresolved: true, lrc: '[00:01]hi' })
			);

			expect(readResolveCache).toHaveBeenCalledTimes(1); // the bypass is scoped to a LYRIC re-resolve
			expect(out.audioUrl).toBe('https://cdn.qq/flac.flac');
		});
	});
});

// 34-D-01 / RESEARCH bite #1: a `device:` uid is an IDENTITY namespace, not a registry source. The
// Track's `source` on such an entry is a documented PLACEHOLDER ('kuwo'), so an unguarded call would
// dispatch SOURCES['kuwo'].resolve on a foreign songid and resolve a DIFFERENT song under the user's
// own file's identity. The guard is the first statement of ensureTrackDetails — above isTrackReady,
// because a local file has no TTL/freshness semantics at all.
describe('34-D-01 device uid guard', () => {
	function deviceTrack(extra: Partial<Track> = {}): Track {
		return mk('kuwo', '42', 1, { uid: deviceUid('42'), detailsLoaded: true, audioUrl: null, ...extra });
	}

	it('returns a device track untouched and never dispatches to a source adapter', async () => {
		const resolveSpy = vi.spyOn(SOURCES.kuwo, 'resolve');
		const searchSpy = vi.spyOn(SOURCES.kuwo, 'search');
		const t = deviceTrack();

		const out = await ensureTrackDetails(t);

		expect(out).toBe(t); // SAME object reference — nothing was rebuilt
		expect(resolveSpy).not.toHaveBeenCalled();
		expect(searchSpy).not.toHaveBeenCalled();
		expect(readResolveCache).not.toHaveBeenCalled();
		expect(out.resolvedAt).toBeUndefined(); // never stamped — the file IS the resolve
	});

	it('never applies freshness semantics to a device track (unloaded + stale resolvedAt)', async () => {
		// The guard sits ABOVE isTrackReady (RESEARCH Open Q5): detailsLoaded:false and an expired
		// resolvedAt would both make a NETWORK track re-resolve. A local file must never be judged stale
		// — this codebase has been bitten by re-resolve loops three times.
		const resolveSpy = vi.spyOn(SOURCES.kuwo, 'resolve');
		const t = deviceTrack({
			detailsLoaded: false,
			resolvedAt: Date.now() - (RESOLVE_URL_TTL_S + 600) * 1000
		});

		const out = await ensureTrackDetails(t);

		expect(out).toBe(t);
		expect(resolveSpy).not.toHaveBeenCalled();
		expect(readResolveCache).not.toHaveBeenCalled();
	});

	it('regression pin: a normal kuwo:42 track still resolves through SOURCES.kuwo.resolve', async () => {
		const t = mk('kuwo', '42');
		const resolveSpy = vi
			.spyOn(SOURCES.kuwo, 'resolve')
			.mockResolvedValue({ ...t, detailsLoaded: true, audioUrl: 'https://cdn/x.mp3', lrc: '[00:01]hi' });

		const out = await ensureTrackDetails(t);

		expect(resolveSpy).toHaveBeenCalledOnce();
		expect(out.audioUrl).toBe('https://cdn/x.mp3');
	});
});

describe('lyricWalk → Lyrics.ovh last rung (quick-261206-lovh)', () => {
	function silenceAllSearches() {
		for (const id of Object.keys(SOURCES) as SourceId[]) vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
	}
	beforeEach(() => {
		// earlier suites' dry walks also reach the (mocked) last rung — start each case clean.
		lyricsOvhLrc.mockReset();
		lyricsOvhLrc.mockResolvedValue(null);
		__clearSearchCache();
		__resetSourceRank(); // measured order must not leak between cases
	});
	afterEach(() => vi.restoreAllMocks());

	it('every CN source dry → asks Lyrics.ovh with artist/title/duration and returns its LRC', async () => {
		silenceAllSearches();
		lyricsOvhLrc.mockResolvedValue('[00:00.00][00:10.00]Look at the stars');
		const out = await lyricByName('Coldplay', 'Yellow', new AbortController().signal, 266);
		expect(out).toBe('[00:00.00][00:10.00]Look at the stars');
		expect(lyricsOvhLrc).toHaveBeenCalledOnce();
		expect(lyricsOvhLrc.mock.calls[0].slice(0, 3)).toEqual(['Coldplay', 'Yellow', 266]);
	});

	it('a CN source has lyrics → Lyrics.ovh is NEVER asked (main path untouched)', async () => {
		silenceAllSearches();
		const cand = mk('kuwo', 'k1', 1, { artist: 'Jay', title: 'Rain' });
		vi.spyOn(SOURCES.kuwo, 'search').mockResolvedValue([cand]);
		vi.spyOn(SOURCES.kuwo, 'resolve').mockResolvedValue({ ...cand, detailsLoaded: true, lrc: '[00:02]kw' });
		expect(await lyricByName('Jay', 'Rain', new AbortController().signal)).toBe('[00:02]kw');
		expect(lyricsOvhLrc).not.toHaveBeenCalled();
	});

	it('Lyrics.ovh miss → null (the pane falls to "no lyrics", nothing throws)', async () => {
		silenceAllSearches();
		expect(await lyricByName('zz', 'nope', new AbortController().signal)).toBeNull();
		expect(lyricsOvhLrc).toHaveBeenCalledOnce();
	});

	it('Lyrics.ovh throwing is swallowed → null', async () => {
		silenceAllSearches();
		lyricsOvhLrc.mockRejectedValue(new Error('boom'));
		expect(await lyricByName('a', 'b', new AbortController().signal)).toBeNull();
	});

	it('aborted signal → Lyrics.ovh not asked', async () => {
		silenceAllSearches();
		const ac = new AbortController();
		ac.abort();
		expect(await lyricByName('a', 'b', ac.signal)).toBeNull();
		expect(lyricsOvhLrc).not.toHaveBeenCalled();
	});
});
