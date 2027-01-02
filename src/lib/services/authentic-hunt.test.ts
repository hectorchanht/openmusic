// conv-452 (Hector 2026-10-21, Dawn-App-Playbook §F "Live/DJ top hit ≠ no audio") — the seam
// tests for the authentic hunt in catalog.resolveNameStub (the name walk's priority race).
//
// Each case FAILS on the pre-conv-452 walk: that walk returned the first playable hit whatever its
// tier, so a Live/DJ top hit played (or, unplayable, became 'no audio') while a later source held
// the authentic cut; and it had no memo, so a repeat resolve redid every search + resolve.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	resolveNameStub,
	AUTHENTIC_HUNT_MS,
	NAME_STUB_HUNT_CEILING_MS,
	__clearSearchCache
} from './catalog';
import { DEGRADED_PRIORITY_WINDOW_MS } from './fallback';
import { __resetSourceRank } from '$lib/sources/source-rank';
import { SOURCES } from '$lib/sources/registry';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';
import type { ResolveEntry } from '$lib/proxy/resolve-cache';

const { readResolveCache } = vi.hoisted(() => ({
	readResolveCache: vi.fn(async (): Promise<ResolveEntry | null> => null)
}));
vi.mock('$lib/services/resolve-cache-client', () => ({
	readResolveCache,
	registerServedResolve: vi.fn(),
	reportDeadUrl: vi.fn()
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/services/lyrics-ovh', () => ({ lyricsOvhLrc: vi.fn(async () => null) }));

function mk(source: SourceId, songid: string, title: string, extra: Partial<Track> = {}): Track {
	return {
		uid: makeUid(source, songid),
		source,
		songid,
		title,
		artist: 'Jay',
		album: '',
		cover: null,
		audioUrl: null,
		lrc: null,
		lrcUrl: null,
		detailsLoaded: false,
		quality: null,
		qualityLabel: null,
		keyword: 'Jay Blue',
		displayIndex: 1,
		duration: 200, // a known full length: these cases are about the title, not about proof
		...extra
	};
}

/** Every registered source searches dry unless a case says otherwise (no network ever). */
function stubAllEmpty() {
	for (const id of Object.keys(SOURCES) as SourceId[]) {
		vi.spyOn(SOURCES[id], 'search').mockResolvedValue([]);
		vi.spyOn(SOURCES[id], 'resolve').mockImplementation(async (t: Track) => ({ ...t, detailsLoaded: true }));
	}
}

/** `source` serves `row`; resolve yields `url` (null = unplayable). lrc set so no lyric walk fires. */
function serve(source: SourceId, row: Track, url: string | null) {
	const search = vi.spyOn(SOURCES[source], 'search').mockResolvedValue([row]);
	const resolve = vi.spyOn(SOURCES[source], 'resolve').mockImplementation(async (t: Track) => ({
		...t,
		detailsLoaded: true,
		audioUrl: url,
		lrc: '[00:01]x'
	}));
	return { search, resolve };
}

/** `source`'s search never answers until its signal aborts (a stalled upstream). */
function hang(source: SourceId) {
	let aborted = false;
	const search = vi
		.spyOn(SOURCES[source], 'search')
		.mockImplementation(
			(_kw: string, _p?: number, sig?: AbortSignal) =>
				new Promise<Track[]>((_res, rej) =>
					sig?.addEventListener('abort', () => {
						aborted = true;
						rej(new Error('aborted'));
					})
				)
		);
	return { search, wasAborted: () => aborted };
}

afterEach(() => {
	__clearSearchCache();
	__resetSourceRank(); // measured order must not leak between cases
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('AUTHENTIC-SOURCE-GATE conv-452 — the bound is documented and shared', () => {
	it('AUTHENTIC_HUNT_MS is the race DEGRADED window, and the ceiling stays inside the 6s watchdog', () => {
		expect(AUTHENTIC_HUNT_MS).toBe(DEGRADED_PRIORITY_WINDOW_MS);
		expect(AUTHENTIC_HUNT_MS).toBe(2500);
		// player RESOLVE_WATCHDOG_MS = 6000, minus ≤400ms edge-cache read ahead of the walk.
		expect(NAME_STUB_HUNT_CEILING_MS + 400).toBeLessThan(6000);
	});
});

describe('AUTHENTIC-SOURCE-GATE conv-452 — Live/DJ top hit: fetch authentic candidates before settling', () => {
	it('top hit is Live, a later source has the authentic cut → the authentic plays, no "no audio"', async () => {
		stubAllEmpty();
		serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = serve('kuwo', mk('kuwo', 'orig', 'Blue'), 'https://cdn/kuwo-orig.mp3');

		const out = await resolveNameStub('Jay', 'Blue');

		expect(out).not.toBeNull(); // never the 'no audio' outcome
		expect(out?.uid).toBe('kuwo:orig');
		expect(out?.audioUrl).toBe('https://cdn/kuwo-orig.mp3');
		expect(out?.versionMismatch).toBeFalsy();
		expect(kuwo.search).toHaveBeenCalledOnce();
	});

	it('top hit is a DJ版, the authentic sits two sources later → the authentic plays', async () => {
		stubAllEmpty();
		serve('joox', mk('joox', 'dj', 'Blue (DJ版)'), 'https://cdn/joox-dj.flac');
		serve('kuwo', mk('kuwo', 'live', 'Blue (Live)'), 'https://cdn/kuwo-live.mp3');
		serve('kugou', mk('kugou', 'orig', 'Blue'), 'https://cdn/kugou-orig.mp3');

		const out = await resolveNameStub('Jay', 'Blue');
		expect(out?.uid).toBe('kugou:orig');
	});

	it('an authentic FIRST hit never starts a hunt (stop-at-first-hit unchanged)', async () => {
		stubAllEmpty();
		serve('joox', mk('joox', 'orig', 'Blue'), 'https://cdn/joox.flac');
		const out = await resolveNameStub('Jay', 'Blue');
		expect(out?.uid).toBe('joox:orig');
		expect(SOURCES.kuwo.search).not.toHaveBeenCalled();
	});
});

describe('AUTHENTIC-SOURCE-GATE conv-452 — all candidates Live/DJ/unplayable: alert only after the bounded extra fetch', () => {
	it('only variants are playable → the extra fetch ran, then the held Live plays, not "no audio"', async () => {
		stubAllEmpty();
		serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = serve('kuwo', mk('kuwo', 'dj', 'Blue (DJ版)'), 'https://cdn/kuwo-dj.mp3');
		const qq = serve('qq', mk('qq', 'orig', 'Blue'), null); // authentic but unplayable

		const out = await resolveNameStub('Jay', 'Blue');

		expect(kuwo.search).toHaveBeenCalled(); // the extra fetch genuinely happened…
		expect(qq.resolve).toHaveBeenCalled(); // …and the authentic row was tried
		expect(out?.uid).toBe('joox:live'); // …then the held variant plays
	});

	it('nothing playable anywhere → null (the "no audio" path) only after every source was fetched', async () => {
		stubAllEmpty();
		const joox = serve('joox', mk('joox', 'live', 'Blue (Live)'), null);
		const kuwo = serve('kuwo', mk('kuwo', 'dj', 'Blue (DJ版)'), null);
		const qq = serve('qq', mk('qq', 'orig', 'Blue'), null);

		const out = await resolveNameStub('Jay', 'Blue');

		expect(out).toBeNull();
		for (const s of [joox, kuwo, qq]) expect(s.resolve).toHaveBeenCalled();
	});

	it('a stalled source cannot stall the play: the held Live returns at AUTHENTIC_HUNT_MS, not before, and the hunt is aborted', async () => {
		vi.useFakeTimers();
		stubAllEmpty();
		serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = hang('kuwo');

		let out: Track | null | undefined;
		void resolveNameStub('Jay', 'Blue').then((t) => (out = t));
		await vi.advanceTimersByTimeAsync(AUTHENTIC_HUNT_MS - 50);
		expect(out).toBeUndefined(); // still hunting — the variant has not been settled for early
		await vi.advanceTimersByTimeAsync(100);
		expect(out?.uid).toBe('joox:live'); // bound reached → the held variant plays
		expect(kuwo.wasAborted()).toBe(true); // the in-flight hunt is cancelled, not left dangling
	});

	it('the hunt never pushes the walk past NAME_STUB_HUNT_CEILING_MS (progressive play, conv-445)', async () => {
		vi.useFakeTimers();
		stubAllEmpty();
		const slowWalkMs = 4000; // the walk itself already spent 4s before the Live hit
		vi.spyOn(SOURCES.joox, 'search').mockImplementation(
			() => new Promise((r) => setTimeout(() => r([mk('joox', 'live', 'Blue (Live)')]), slowWalkMs))
		);
		vi.spyOn(SOURCES.joox, 'resolve').mockImplementation(async (t: Track) => ({
			...t,
			detailsLoaded: true,
			audioUrl: 'https://cdn/joox-live.flac',
			lrc: '[00:01]x'
		}));
		hang('kuwo');

		let out: Track | null | undefined;
		const t0 = Date.now();
		void resolveNameStub('Jay', 'Blue').then((t) => (out = t));
		await vi.advanceTimersByTimeAsync(NAME_STUB_HUNT_CEILING_MS + 50);
		expect(out?.uid).toBe('joox:live');
		expect(Date.now() - t0).toBeLessThanOrEqual(NAME_STUB_HUNT_CEILING_MS + 50);
	});
});

describe('AUTHENTIC-SOURCE-GATE conv-452 — all such fetching is cached', () => {
	it('repeat resolve hits the memo: zero searches, zero hunt resolves — only the one row the play needs', async () => {
		stubAllEmpty();
		const joox = serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = serve('kuwo', mk('kuwo', 'orig', 'Blue'), 'https://cdn/kuwo-orig.mp3');

		const first = await resolveNameStub('Jay', 'Blue');
		expect(first?.uid).toBe('kuwo:orig');
		const searchesBefore = Object.values(SOURCES).reduce(
			(n, a) => n + (a.search as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
			0
		);
		const jooxResolves = joox.resolve.mock.calls.length;
		const kuwoResolves = kuwo.resolve.mock.calls.length;

		const again = await resolveNameStub('Jay', 'Blue');

		expect(again?.uid).toBe('kuwo:orig');
		const searchesAfter = Object.values(SOURCES).reduce(
			(n, a) => n + (a.search as unknown as { mock: { calls: unknown[] } }).mock.calls.length,
			0
		);
		expect(searchesAfter).toBe(searchesBefore); // zero extra search fetches
		expect(joox.resolve.mock.calls.length).toBe(jooxResolves); // the Live row is not re-resolved
		expect(kuwo.resolve.mock.calls.length).toBe(kuwoResolves + 1); // only the memoised authentic row
	});

	it('a conclusive "no authentic anywhere" is memoised too (the held variant replays, no second hunt)', async () => {
		stubAllEmpty();
		const joox = serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = serve('kuwo', mk('kuwo', 'dj', 'Blue (DJ版)'), 'https://cdn/kuwo-dj.mp3');
		await resolveNameStub('Jay', 'Blue');
		const kuwoSearches = kuwo.search.mock.calls.length;

		const again = await resolveNameStub('Jay', 'Blue');

		expect(again?.uid).toBe('joox:live');
		expect(kuwo.search.mock.calls.length).toBe(kuwoSearches); // no second hunt
		expect(joox.search).toHaveBeenCalledOnce();
	});

	it('a hunt the bound cut short is NOT memoised — the slow source gets its chance next time', async () => {
		vi.useFakeTimers();
		stubAllEmpty();
		serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		hang('kuwo');
		const p = resolveNameStub('Jay', 'Blue');
		await vi.advanceTimersByTimeAsync(AUTHENTIC_HUNT_MS + 50);
		expect((await p)?.uid).toBe('joox:live');
		vi.useRealTimers();

		// kuwo recovers and now serves the authentic cut.
		serve('kuwo', mk('kuwo', 'orig', 'Blue'), 'https://cdn/kuwo-orig.mp3');
		const again = await resolveNameStub('Jay', 'Blue');
		expect(again?.uid).toBe('kuwo:orig');
	});

	it('a memoised row that stopped playing is evicted and the full walk runs (never worse than a miss)', async () => {
		stubAllEmpty();
		serve('joox', mk('joox', 'live', 'Blue (Live)'), 'https://cdn/joox-live.flac');
		const kuwo = serve('kuwo', mk('kuwo', 'orig', 'Blue'), 'https://cdn/kuwo-orig.mp3');
		expect((await resolveNameStub('Jay', 'Blue'))?.uid).toBe('kuwo:orig');

		kuwo.resolve.mockImplementation(async (t: Track) => ({ ...t, detailsLoaded: true, audioUrl: null }));
		serve('kugou', mk('kugou', 'orig', 'Blue'), 'https://cdn/kugou-orig.mp3');
		const again = await resolveNameStub('Jay', 'Blue');
		expect(again?.uid).toBe('kugou:orig');
	});
});
