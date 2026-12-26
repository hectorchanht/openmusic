import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Track } from '$lib/sources/types';

// openmusic-academy-tap-to-define — found on production 2026-12-26: "Hear it" gave up after 15 s
// while the player was still walking sources, and took a source swap for the listener leaving.
const h = vi.hoisted(() => ({
	player: { current: null as Track | null, duration: 0, currentTime: 0, pendingTrack: null, seekFraction: vi.fn(), spliceStub: vi.fn() }
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/lyric-pins.svelte', () => ({ readLyrics: (t: Track | null) => t?.lrc ?? null }));
vi.mock('$lib/stores/lyric-offset.svelte', () => ({ getEffectiveLyricOffset: () => 0 }));
vi.mock('$lib/stores/lyric-script.svelte', async () => ({ parseLyrics: (await import('$lib/services/lrc')).parseLRC }));
import { hearWord } from './glossary-listen';

const p = h.player;
const song = (uid: string, lrc: string | null, over = {}) => ({ uid, artist: 'Kylie Minogue', title: "Can't Get You Out of My Head", lrc, ...over }) as unknown as Track;
const LRC = '[00:02.00]intro words\n[00:16.00]La la la\n[00:20.00]more';

describe('GLOSSARY-GATE: Hear it waits for the example', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		Object.assign(p, { current: null, duration: 0, currentTime: 0, pendingTrack: null });
		p.seekFraction.mockReset().mockImplementation((f: number) => void (p.currentTime = f * p.duration));
		p.spliceStub.mockReset().mockImplementation(async () => (p.current = song('yt:1', null)));
	});
	afterEach(() => void vi.useRealTimers());

	it('a slow start and a swapped source still land on the part', async () => {
		const r = hearWord('hook');
		await vi.advanceTimersByTimeAsync(20_000); // no sound yet
		p.current = song('kugou:2', LRC); // the source failed, another copy took over
		await vi.advanceTimersByTimeAsync(5_000);
		p.duration = 200;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await r).toBe('example');
		expect(p.currentTime).toBeCloseTo(16);
	});
	it('says so when the lyrics never come, and stays silent when the listener moved on', async () => {
		p.duration = 200;
		const a = hearWord('hook');
		await vi.advanceTimersByTimeAsync(16_000);
		expect(await a).toBe('start');
		p.current = null;
		const b = hearWord('hook');
		await vi.advanceTimersByTimeAsync(1_000);
		p.current = song('x', LRC, { artist: 'Someone', title: 'Else' });
		await vi.advanceTimersByTimeAsync(500);
		expect(await b).toBe('gone');
		expect(p.seekFraction).not.toHaveBeenCalled();
	});
});
