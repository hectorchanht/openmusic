import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// cover-first-paint — COVER-FIRST-PAINT-GATE (conv-670), the rules behind the mounted fixture in
// components/cover-first-paint.dom.test.ts. Real cache, real settled memo; only the network tiers are stubbed.
const itunes = vi.hoisted(() => vi.fn());
const chain = vi.hoisted(() => vi.fn());
vi.mock('$lib/services/itunes-cover', () => ({ itunesSongCover: itunes, DISPLAY_ARTWORK_SIZE: 400 }));
vi.mock('$lib/services/cover-backfill', () => ({ resolveCoverForTrack: chain }));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
	get length() { return mem.size; },
	clear: () => mem.clear(),
	getItem: (k: string) => mem.get(k) ?? null,
	key: (i: number) => [...mem.keys()][i] ?? null,
	removeItem: (k: string) => void mem.delete(k),
	setItem: (k: string, v: string) => void mem.set(k, String(v))
} satisfies Storage);

import { firstPaintCover, healBeforePaint, settledCover, HOLD_MS, __resetCoverFirstPaint } from './cover-first-paint';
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

	it('a search that hangs is stopped at the hold limit, and its late answer swaps nothing', async () => {
		vi.useFakeTimers();
		const s = song();
		let late!: (u: string) => void;
		itunes.mockReturnValue(new Promise((r) => (late = r)));
		const p = healBeforePaint(s, NE);
		await vi.advanceTimersByTimeAsync(HOLD_MS);
		expect(await p).toBeNull();
		expect(firstPaintCover(s, NE)).toEqual({ url: NE, hold: false });
		late(GOOD);
		await vi.advanceTimersByTimeAsync(10);
		expect(firstPaintCover(s, NE).url).toBe(NE);
		expect(getCachedCover(s.artist, s.title)).toBeNull();
	});

	it('a settled cover that dies is searched for again', async () => {
		const s = song();
		itunes.mockResolvedValue(GOOD);
		await healBeforePaint(s, NE);
		markCoverUrlDead(GOOD);
		expect(firstPaintCover(s, NE).hold).toBe(true);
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
