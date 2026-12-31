import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

// cover-first-paint — COVER-FIRST-PAINT-GATE (conv-670), the rules behind the mounted fixture in
// components/cover-first-paint.dom.test.ts. Real cache, real settled memo; only the network tiers are stubbed.
const itunes = vi.hoisted(() => vi.fn());
const chain = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/itunes-cover', () => ({ itunesSongCover: itunes, DISPLAY_ARTWORK_SIZE: 400 }));
vi.mock('$lib/services/cover-backfill', () => ({ resolveCoverForTrack: chain }));

const { mem, storage } = memStorage();
vi.stubGlobal('localStorage', storage);

import { firstPaintCover, healBeforePaint, isNeteaseCover, settledCover, warmCovers, HOLD_MS, SEARCH_MS, WARM_EVERY_MS, WARM_SEARCH_MS, __resetCoverFirstPaint } from './cover-first-paint';
import { clearCoverCache, getCachedCover } from './cover-cache';
import { pinCover, unpinCover, writeCoverBoth } from '$lib/stores/cover-version.svelte';
import { markCoverUrlDead, __resetDeadCoverUrls } from './dead-cover-urls';

const NE = 'https://api.qijieya.cn/meting/?server=netease&type=pic&id=1';
const GOOD = 'https://img.example.com/good.jpg';
const OWN = 'https://img.example.com/own.jpg';
let n = 0;
const song = () => ({ uid: `netease:${++n}`, artist: `A${n}`, title: `T${n}` });

beforeEach(() => {
	mem.clear();
	clearCoverCache();
	__resetDeadCoverUrls();
	__resetCoverFirstPaint();
	itunes.mockReset().mockResolvedValue(null);
	chain.mockReset().mockResolvedValue(null);
});
afterEach(() => {
	vi.useRealTimers();
});

describe('COVER-FIRST-PAINT-GATE: rules', () => {
	it('an ordinary cover paints at once and costs no search', () => {
		expect(firstPaintCover(song(), OWN)).toEqual({ url: OWN, hold: false });
		expect(itunes).not.toHaveBeenCalled();
	});

	it('a Netease cover is held, then replaced by the healed one even where the host keeps passing it', async () => {
		const s = song();
		itunes.mockResolvedValue(GOOD);
		expect(firstPaintCover(s, NE)).toEqual({ url: null, hold: true });
		expect(await healBeforePaint(s, NE)).toBe(GOOD);
		expect(firstPaintCover(s, NE)).toEqual({ url: GOOD, hold: false });
		expect(getCachedCover(s.artist, s.title)).toBe(GOOD);
	});

	// 2026-12-31: the search now hands out the CDN picture itself instead of the redirect to it.
	it('the direct Netease CDN picture is held like the redirect', () => {
		expect(isNeteaseCover('https://p1.music.126.net/x==/1.jpg?param=300y300')).toBe(true);
		expect(isNeteaseCover('https://m801.music.126.net/a.mp3')).toBe(false);
		expect(isNeteaseCover(OWN)).toBe(false);
	});

	it('many tiles of one song share one search', async () => {
		const s = song();
		itunes.mockResolvedValue(GOOD);
		await Promise.all([healBeforePaint(s, NE), healBeforePaint(s, NE), healBeforePaint({ ...s, uid: 'qq:9' }, NE)]);
		expect(itunes).toHaveBeenCalledTimes(1);
	});

	it('a reopen paints the settled cover with no hold and no search', async () => {
		const s = song();
		itunes.mockResolvedValue(GOOD);
		await healBeforePaint(s, NE);
		const saved = mem.get('openmusic:cover-settled:v1');
		__resetCoverFirstPaint();
		expect(saved).toContain(GOOD);
		vi.resetModules();
		const fresh = await import('./cover-first-paint');
		expect(fresh.firstPaintCover(s, NE)).toEqual({ url: GOOD, hold: false });
		expect(itunes).toHaveBeenCalledTimes(1);
	});

	it('a pinned Netease cover is the user’s choice: painted at once, never searched', async () => {
		const s = song();
		pinCover(s.uid, NE);
		expect(firstPaintCover(s, NE)).toEqual({ url: NE, hold: false });
		expect(await healBeforePaint(s, NE)).toBeNull();
		expect(itunes).not.toHaveBeenCalled();
		unpinCover(s.uid);
	});

	it('a restored seed is held only while its search runs; the healed cover comes back next time', async () => {
		const s = song();
		let answer!: (u: string) => void;
		chain.mockReturnValue(new Promise((r) => (answer = r)));
		const p = healBeforePaint(s, OWN);
		await Promise.resolve();
		expect(firstPaintCover(s, OWN)).toEqual({ url: null, hold: true });
		answer(GOOD);
		expect(await p).toBe(GOOD);
		expect(settledCover(s)).toBe(GOOD);
	});

	for (const [tier, own] of [['iTunes', NE], ['the chain', OWN]] as const) {
		it(`a slow answer from ${tier} swaps nothing now, and is what the next open paints`, async () => {
			vi.useFakeTimers();
			const s = song();
			let late!: (u: string) => void;
			const slow = new Promise<string>((r) => (late = r));
			itunes.mockReturnValue(slow);
			chain.mockImplementation(async (t: { uid: string; artist: string; title: string }) => {
				const u = await slow;
				writeCoverBoth(t.uid, t.artist, t.title, u); // the real chain caches its answer itself
				return u;
			});
			const p = healBeforePaint(s, own);
			await vi.advanceTimersByTimeAsync(HOLD_MS);
			expect(await p).toBeNull();
			expect(firstPaintCover(s, own)).toEqual({ url: own, hold: false });
			late(GOOD);
			await vi.advanceTimersByTimeAsync(10);
			expect(firstPaintCover(s, own).url).toBe(own);
			expect(getCachedCover(s.artist, s.title)).toBeNull();
			expect(settledCover(s)).toBe(GOOD);
		});
	}

	it('a tile waiting in the queue is released on time too, and hung searches do not block the next tile', async () => {
		vi.useFakeTimers();
		itunes.mockReturnValue(new Promise(() => {}));
		const all = Array.from({ length: 8 }, song);
		const ps = all.map((s) => healBeforePaint(s, NE));
		expect(firstPaintCover(all[7], NE).hold).toBe(true);
		await vi.advanceTimersByTimeAsync(HOLD_MS);
		expect(await Promise.all(ps)).toEqual(Array(8).fill(null));
		expect(firstPaintCover(all[7], NE)).toEqual({ url: NE, hold: false });
		// A search nobody waits for any more gives its slot back: a new tile is searched at once.
		const seen = song();
		itunes.mockClear();
		void healBeforePaint(seen, NE);
		await vi.advanceTimersByTimeAsync(0);
		expect(itunes.mock.calls.map((c) => c[1])).toContain(seen.title);
		await vi.advanceTimersByTimeAsync(SEARCH_MS);
	});

	it('a settled cover that dies is searched for again', async () => {
		const s = song();
		itunes.mockResolvedValue(GOOD);
		await healBeforePaint(s, NE);
		markCoverUrlDead(GOOD);
		expect(firstPaintCover(s, NE).hold).toBe(true);
	});

	it('an answer still being checked is in no cache, so nothing can paint it early', async () => {
		let load!: () => void;
		vi.stubGlobal('Image', class { onload?: () => void; set src(_: string) { load = () => this.onload?.(); } });
		const s = song();
		chain.mockImplementation(async (t: { uid: string; artist: string; title: string }) => {
			writeCoverBoth(t.uid, t.artist, t.title, GOOD);
			return GOOD;
		});
		const p = healBeforePaint(s, OWN);
		await vi.waitFor(() => expect(load).toBeTypeOf('function'));
		expect(getCachedCover(s.artist, s.title)).toBeNull();
		load();
		expect(await p).toBe(GOOD);
		expect(getCachedCover(s.artist, s.title)).toBe(GOOD);
		vi.stubGlobal('Image', undefined);
	});

	it('a dead answer is not kept: the cover that was cached before stays', async () => {
		const s = song();
		writeCoverBoth(s.uid, s.artist, s.title, OWN);
		markCoverUrlDead(GOOD);
		chain.mockImplementation(async (t: { uid: string; artist: string; title: string }) => {
			writeCoverBoth(t.uid, t.artist, t.title, GOOD); // the real chain caches before anyone checks
			return GOOD;
		});
		expect(await healBeforePaint(s, OWN)).toBeNull();
		expect(getCachedCover(s.artist, s.title)).toBe(OWN);
	});

	it('the newest tile (what is on screen now) is searched before older waiting ones', async () => {
		const all = Array.from({ length: 8 }, song);
		itunes.mockImplementation(async () => {
			await new Promise((r) => setTimeout(r, 5));
			return GOOD;
		});
		await Promise.all(all.map((s) => healBeforePaint(s, NE)));
		expect(itunes.mock.calls.slice(6).map((c) => c[1])).toEqual([all[7].title, all[6].title]);
	});

	it('idle warm-up: owned songs are healed one at a time before their list opens', async () => {
		vi.useFakeTimers();
		itunes.mockResolvedValue(GOOD);
		const own = [song(), song()].map((s) => ({ ...s, cover: NE }));
		const plain = { ...song(), cover: OWN };
		void warmCovers([own[0], plain, own[1]]);
		await vi.advanceTimersByTimeAsync(10);
		expect(firstPaintCover(own[0], NE)).toEqual({ url: GOOD, hold: false }); // no hold at all
		expect(itunes).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(WARM_EVERY_MS);
		expect(firstPaintCover(own[1], NE)).toEqual({ url: GOOD, hold: false });
		expect(itunes).toHaveBeenCalledTimes(2); // the ordinary cover was never searched
	});

	it('a tile that appears during its song’s warm-up joins that search, with its own time limit', async () => {
		vi.useFakeTimers();
		const s = song();
		let answer!: (u: string) => void;
		itunes.mockReturnValue(new Promise((r) => (answer = r)));
		void warmCovers([{ ...s, cover: NE }]);
		await vi.advanceTimersByTimeAsync(HOLD_MS - 500);
		const p = healBeforePaint(s, NE);
		await vi.advanceTimersByTimeAsync(1000);
		expect(firstPaintCover(s, NE).hold).toBe(true);
		answer(GOOD);
		expect(await p).toBe(GOOD);
		expect(itunes).toHaveBeenCalledTimes(1);
	});

	it('a search that ran out of time costs no second wait: the warm-up retries it for the next open', async () => {
		vi.useFakeTimers();
		const s = song();
		itunes.mockReturnValue(new Promise(() => {}));
		void healBeforePaint(s, NE);
		await vi.advanceTimersByTimeAsync(SEARCH_MS);
		const reopen = async () => {
			vi.resetModules();
			return import('./cover-first-paint');
		};
		const second = await reopen();
		expect(second.firstPaintCover(s, NE)).toEqual({ url: NE, hold: false });
		itunes.mockResolvedValue(GOOD);
		void second.warmCovers([{ ...s, cover: NE }]);
		await vi.advanceTimersByTimeAsync(10);
		expect(second.firstPaintCover(s, NE).url).toBe(NE); // on screen already: no swap
		const third = await reopen();
		expect(third.firstPaintCover(s, NE)).toEqual({ url: GOOD, hold: false });
	});

	it('iTunes refusing once does not cost the healed first paint: it is asked again, and the slow chain is stopped', async () => {
		vi.useFakeTimers();
		const s = song();
		itunes.mockResolvedValueOnce(null).mockResolvedValue(GOOD);
		let stop!: AbortSignal;
		chain.mockImplementation((_t: unknown, signal: AbortSignal) => {
			stop = signal;
			return new Promise((r) => signal.addEventListener('abort', () => r(null)));
		});
		const p = healBeforePaint(s, NE);
		await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
		expect(await p).toBe(GOOD);
		expect(firstPaintCover(s, NE)).toEqual({ url: GOOD, hold: false });
		expect(stop.aborted).toBe(true);
		expect(itunes).toHaveBeenCalledTimes(2);
	});

	it('a warm-up search may outlast the on-screen limit: slow sources still settle the cover', async () => {
		vi.useFakeTimers();
		const s = song();
		itunes.mockResolvedValue(null);
		chain.mockImplementation(() => new Promise((r) => setTimeout(() => r(GOOD), WARM_SEARCH_MS - 1000)));
		void warmCovers([{ ...s, cover: NE }]);
		await vi.advanceTimersByTimeAsync(WARM_SEARCH_MS);
		expect(firstPaintCover(s, NE)).toEqual({ url: GOOD, hold: false });
	});

	it('a YouTube video still never replaces the cover a song has', async () => {
		const s = song();
		itunes.mockResolvedValue(null);
		chain.mockResolvedValue('https://i.ytimg.com/vi/o1sUaVJUeB0/hqdefault.jpg');
		expect(await healBeforePaint(s, NE)).toBeNull();
		expect(firstPaintCover(s, NE)).toEqual({ url: NE, hold: false });
		const bare = song();
		expect(await healBeforePaint(bare, null)).toContain('ytimg'); // nothing to lose
	});

	it('at most six songs are searched at once', async () => {
		let open = 0, most = 0;
		itunes.mockImplementation(async () => {
			most = Math.max(most, ++open);
			await new Promise((r) => setTimeout(r, 5));
			open--;
			return GOOD;
		});
		await Promise.all(Array.from({ length: 20 }, () => healBeforePaint(song(), NE)));
		expect(itunes).toHaveBeenCalledTimes(20);
		expect(most).toBe(6);
	});
});
