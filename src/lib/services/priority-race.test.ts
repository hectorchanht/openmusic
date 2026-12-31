// PRIORITY-RACE-GATE (conv-669, Hector: a source that is fast but wrong is meaningless).
//
// Every multi-source fetch runs in parallel and settles by PRIORITY, not by arrival:
//   - a lower-priority or degraded result that lands first never beats a better source still in
//     flight inside the bounded wait;
//   - a result nothing in flight could beat settles AT ONCE (no fixed 300 ms tax).
// The cases go through the real seams (tryFallback, resolveNameStub, resolveStub,
// resolveCoverForTrack) with stub sources on a virtual clock, so latency is asserted exactly.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ensureTrackDetails, resolveNameStub, __clearSearchCache } from './catalog';
import { resolveStub } from './discovery';
import { tryFallback, DEGRADED_PRIORITY_WINDOW_MS } from './fallback';
import { resolveCoverForTrack, __resetCoverMissCache, __resetQqCoverGate } from './cover-backfill';
import * as itunes from './itunes-cover';
import * as deezer from './deezer';
import { SOURCES, PRIORITY_WINDOW_MS } from '$lib/sources/registry';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';

vi.mock('$lib/services/resolve-cache-client', () => ({
	readResolveCache: vi.fn(async () => null),
	registerServedResolve: vi.fn(),
	reportDeadUrl: vi.fn()
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/services/lyrics-ovh', () => ({ lyricsOvhLrc: vi.fn(async () => null) }));

const FAST = 10;
const HANG = 60_000;

// Rows carry a known length by default: a correct cut is one that is PROVEN (canon P20).
function mk(source: SourceId, title = 'Blue', artist = 'Jay', duration: number | undefined = 200): Track {
	return {
		uid: makeUid(source, 'x'), source, songid: 'x', title, artist, album: '', cover: null,
		audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null,
		qualityLabel: null, keyword: 'Jay Blue', displayIndex: 1, duration
	};
}

/** `source` answers its search after `ms` with one row (none when `title` is null). */
function serve(source: SourceId, ms: number, title: string | null, artist = 'Jay') {
	vi.spyOn(SOURCES[source], 'search').mockImplementation(
		() => new Promise((r) => setTimeout(() => r(title === null ? [] : [mk(source, title, artist)]), ms))
	);
	vi.spyOn(SOURCES[source], 'resolve').mockImplementation(async (t: Track) => ({
		...t, detailsLoaded: true, audioUrl: `https://cdn/${source}.mp3`, lrc: '[00:01]x'
	}));
}

/** The same row with no length reported: playable, but nothing proves it is the whole song. */
function serveUnproven(source: SourceId, ms: number, title = 'Blue') {
	serve(source, ms, title);
	vi.spyOn(SOURCES[source], 'search').mockImplementation(
		() => new Promise((r) => setTimeout(() => r([{ ...mk(source, title), duration: undefined }]), ms))
	);
}

/** Run on the virtual clock; report the value and how long the caller waited for it. */
async function timed<T>(fn: () => Promise<T>): Promise<{ out: T; ms: number }> {
	const t0 = Date.now();
	let ms = -1;
	const p = fn().then((v) => {
		ms = Date.now() - t0;
		return v;
	});
	await vi.advanceTimersByTimeAsync(10_000);
	// Still waiting after 10 virtual seconds: report that instead of hanging the test.
	return ms < 0 ? { out: undefined as T, ms: Infinity } : { out: await p, ms };
}

beforeEach(() => {
	vi.useFakeTimers();
	for (const id of Object.keys(SOURCES) as SourceId[]) serve(id, 0, null);
});
afterEach(() => {
	__clearSearchCache();
	__resetCoverMissCache();
	__resetQqCoverGate();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('PRIORITY-RACE-GATE conv-669: playback fallback race', () => {
	const failed = () => mk('netease');

	it('fast wrong recording (Live) vs slower correct cut: the correct one wins, as soon as it lands', async () => {
		serve('suyin', FAST, 'Blue (Live)');
		serve('joox', 900, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(900 + 50);
	});

	it('fast wrong SONG vs slower correct one: the wrong song never wins', async () => {
		serve('suyin', FAST, 'Another Song', 'Someone');
		serve('joox', 900, 'Blue');
		const { out } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('joox:x');
	});

	it('fast lower-priority vs higher-priority inside the window: priority wins without waiting the window out', async () => {
		serve('suyin', FAST, 'Blue');
		serve('joox', 200, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(200 + 50);
	});

	it('fast AND correct (top priority) settles at once, not after the window', async () => {
		serve('joox', FAST, 'Blue');
		for (const s of ['kuwo', 'qq', 'suyin'] as const) serve(s, HANG, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(FAST + 50);
	});

	it('the wait is bounded: a stalled better source costs one window, never the play', async () => {
		serve('joox', HANG, 'Blue');
		serve('suyin', FAST, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('suyin:x');
		expect(ms).toBeGreaterThanOrEqual(PRIORITY_WINDOW_MS);
		expect(ms).toBeLessThan(FAST + PRIORITY_WINDOW_MS + 50);
	});

	it('a degraded hit waits the longer window for the correct cut, then plays', async () => {
		serve('joox', HANG, 'Blue');
		serve('suyin', FAST, 'Blue (Live)');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('suyin:x');
		expect(ms).toBeGreaterThanOrEqual(DEGRADED_PRIORITY_WINDOW_MS);
		expect(ms).toBeLessThan(FAST + DEGRADED_PRIORITY_WINDOW_MS + 50);
	});
});

// canon P20 (Hector 2026-11-20): 「正確遠比出得快更重要」. Unknown is not safe.
describe('PRIORITY-RACE-GATE P20: evidence before arrival', () => {
	const failed = () => mk('netease', 'Blue', 'Jay', 200);

	it('a fast row of unknown length does not sound while a proven one is in flight', async () => {
		serveUnproven('joox', FAST);
		serve('suyin', 900, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('suyin:x');
		expect(ms).toBeLessThan(900 + 50);
	});

	it('the wait for proof is one bounded window, then the unproven original plays', async () => {
		serveUnproven('joox', FAST);
		serve('suyin', HANG, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(FAST + DEGRADED_PRIORITY_WINDOW_MS + 50);
	});

	it('an unproven original still beats a Live take whose length is known', async () => {
		serve('joox', FAST, 'Blue (Live)');
		serveUnproven('suyin', 200);
		const { out } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('suyin:x');
	});

	it('name walk: an unproven first hit is held for the proven cut, and the answer is remembered', async () => {
		serveUnproven('joox', FAST);
		serve('kuwo', FAST, 'Blue');
		const first = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(first.out?.uid).toBe('kuwo:x');
		expect(first.ms).toBeLessThan(100);
		vi.mocked(SOURCES.joox.search).mockClear();
		const again = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(again.out?.uid).toBe('kuwo:x');
		expect(SOURCES.joox.search).not.toHaveBeenCalled();
	});

	it('a length learned at resolve time (qq) counts as proof', async () => {
		serveUnproven('qq', FAST);
		vi.spyOn(SOURCES.qq, 'resolve').mockImplementation(async (t: Track) => ({
			...t, detailsLoaded: true, audioUrl: 'https://cdn/qq.mp3', lrc: '[00:01]x', duration: 200
		}));
		serve('suyin', HANG, 'Blue');
		const { out, ms } = await timed(() => tryFallback(failed(), undefined));
		expect(out?.uid).toBe('qq:x');
		expect(ms).toBeLessThan(FAST + PRIORITY_WINDOW_MS + 50);
	});
});

describe('PRIORITY-RACE-GATE conv-669: authentic hunt', () => {
	it('fast low-priority source vs slower high-priority one: the high-priority cut wins', async () => {
		serve('joox', 0, 'Blue (Live)'); // starts the hunt
		serve('suyin', FAST, 'Blue');
		serve('kuwo', 200, 'Blue');
		const { out, ms } = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(out?.uid).toBe('kuwo:x');
		expect(ms).toBeLessThan(200 + 50);
	});

	it('the best source left to ask settles the hunt at once', async () => {
		serve('joox', 0, 'Blue (Live)');
		serve('kuwo', FAST, 'Blue');
		serve('qq', HANG, 'Blue');
		const { out, ms } = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(out?.uid).toBe('kuwo:x');
		expect(ms).toBeLessThan(FAST + 50);
	});

	it('a stalled better source costs the hunt one priority window', async () => {
		serve('joox', 0, 'Blue (Live)');
		serve('kuwo', HANG, 'Blue');
		serve('suyin', FAST, 'Blue');
		const { out, ms } = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(out?.uid).toBe('suyin:x');
		expect(ms).toBeLessThan(FAST + PRIORITY_WINDOW_MS + 50);
	});
});

// Live finding 2026-12-26: qq answered every search with a 500 after 8.5 s, and both by-name paths
// sat behind it although other sources had the song.
describe('PRIORITY-RACE-GATE conv-669: a stalled source never holds up the others', () => {
	it('name walk: a stalled source costs one head start, not its whole timeout', async () => {
		serve('joox', HANG, 'Blue');
		serve('kuwo', FAST, 'Blue');
		const { out, ms } = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(out?.uid).toBe('kuwo:x');
		expect(ms).toBeLessThan(2000);
	});

	it('name walk: a healthy first source is still the only one asked', async () => {
		serve('joox', 800, 'Blue');
		const { out } = await timed(() => resolveNameStub('Jay', 'Blue'));
		expect(out?.uid).toBe('joox:x');
		expect(SOURCES.kuwo.search).not.toHaveBeenCalled();
	});

	it('lyrics: a stalled source does not hold up the song that is waiting for its lyric', async () => {
		serve('joox', HANG, 'Blue');
		serve('qq', FAST, 'Blue');
		vi.spyOn(SOURCES.kuwo, 'resolve').mockImplementation(async (t: Track) => ({
			...t, detailsLoaded: true, audioUrl: 'https://cdn/kuwo.mp3', lrc: null
		}));
		const { out, ms } = await timed(() => ensureTrackDetails(mk('kuwo')));
		expect(out?.lrc).toBe('[00:01]x');
		expect(ms).toBeLessThan(2000);
	});

	it('by-name search: the top source has the right song, so the tap does not wait for a stalled one', async () => {
		serve('joox', 300, 'Blue');
		serve('qq', HANG, 'Blue');
		const { out, ms } = await timed(() => resolveStub('Jay', 'Blue'));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(300 + 50);
	});

	it('by-name search: a fast lower-priority row waits for the better source, then loses to it', async () => {
		serve('kuwo', 0, 'Blue'); // starts 200 ms after joox (search stagger)
		serve('joox', 400, 'Blue');
		serve('qq', HANG, 'Blue');
		const { out, ms } = await timed(() => resolveStub('Jay', 'Blue'));
		expect(out?.uid).toBe('joox:x');
		expect(ms).toBeLessThan(400 + 50);
	});

	it('by-name search: only a Live take so far → the slower studio cut still wins', async () => {
		serve('joox', FAST, 'Blue (Live)');
		serve('qq', 900, 'Blue');
		const { out } = await timed(() => resolveStub('Jay', 'Blue'));
		expect(out?.uid).toBe('qq:x');
	});

	it('by-name search: the song is outside the first tier and a first-tier source stalls', async () => {
		serve('qq', HANG, 'Blue');
		serve('migu', FAST, 'Blue');
		const { out, ms } = await timed(() => resolveStub('Jay', 'Blue'));
		expect(out?.uid).toBe('migu:x');
		expect(ms).toBeLessThan(6000);
	});
});

describe('PRIORITY-RACE-GATE conv-669: cover race', () => {
	const after = (ms: number, url: string | null) => () =>
		new Promise<string | null>((r) => setTimeout(() => r(url), ms));
	const I = 'https://is1.mzstatic.com/i.jpg';
	const D = 'https://cdn.dzcdn.net/d.jpg';

	it('fast lower-priority art vs slower higher-priority art: priority wins as soon as it lands', async () => {
		vi.spyOn(itunes, 'itunesSongCover').mockImplementation(after(200, I));
		vi.spyOn(deezer, 'deezerSongCover').mockImplementation(after(FAST, D));
		const { out, ms } = await timed(() => resolveCoverForTrack(mk('qq')));
		expect(out).toBe(I);
		expect(ms).toBeLessThan(200 + 50);
	});

	it('top-priority art settles at once', async () => {
		vi.spyOn(itunes, 'itunesSongCover').mockImplementation(after(FAST, I));
		vi.spyOn(deezer, 'deezerSongCover').mockImplementation(after(HANG, D));
		const { out, ms } = await timed(() => resolveCoverForTrack(mk('qq')));
		expect(out).toBe(I);
		expect(ms).toBeLessThan(FAST + 50);
	});
});
