// What a sideways swipe does: on a song row (behind a slow lookup) and on the playing song. Every
// row surface goes through this file and no test ran it. (coverage-270101)
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const m = vi.hoisted(() => ({
	player: { next: vi.fn(), prev: vi.fn(), playNext: vi.fn(), addToQueue: vi.fn() },
	like: vi.fn(),
	toasts: [] as string[]
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: m.player }));
vi.mock('$lib/stores/toast.svelte', () => ({ toast: { show: (s: string) => void m.toasts.push(s) } }));
vi.mock('$lib/components/like-with-undo', () => ({ likeWithUndo: m.like }));
vi.mock('$lib/util/haptics', () => ({ tick: () => {} }));
vi.mock('$lib/i18n', () => ({ t: (k: string) => k }));

import { playerSwipe, rowSwipe } from './swipe-act';

const song = { uid: 'qq:1' } as Track;

beforeEach(() => {
	vi.clearAllMocks();
	m.toasts = [];
});

describe('rowSwipe', () => {
	it('each direction does what the user chose, and "off" has no handler', async () => {
		const opts = rowSwipe({ left: 'playNext', right: 'like' }, () => song);
		await opts.onSwipeLeft!();
		expect(m.player.playNext).toHaveBeenCalledWith(song);
		expect(m.like).not.toHaveBeenCalled();
		await opts.onSwipeRight!();
		expect(m.like).toHaveBeenCalledWith(song);
		await rowSwipe({ left: 'queue', right: 'off' }, () => song).onSwipeLeft!();
		expect(m.player.addToQueue).toHaveBeenCalledWith(song);
		expect(m.toasts).toEqual(['toast.playingNext', 'toast.addedToQueue']);
		expect(rowSwipe({ left: 'queue', right: 'off' }, () => song).onSwipeRight).toBeUndefined();
	});

	it('a song that cannot play says so; an outdated lookup says nothing', async () => {
		await rowSwipe({ left: 'queue', right: 'off' }, () => null).onSwipeLeft!();
		await rowSwipe({ left: 'queue', right: 'off' }, () => undefined).onSwipeLeft!();
		expect(m.toasts).toEqual(['home.unplayable']);
		expect(m.player.addToQueue).not.toHaveBeenCalled();
	});

	it('a second swipe during the lookup adds nothing; after it, even a failed one, the row works again', async () => {
		let fail!: (e: Error) => void;
		const target = vi.fn(() => new Promise<Track>((_, no) => (fail = no)));
		const swipe = rowSwipe({ left: 'queue', right: 'off' }, target, 'row').onSwipeLeft!;
		const first = swipe() as unknown as Promise<void>;
		await swipe();
		expect(target).toHaveBeenCalledTimes(1);
		fail(new Error('down'));
		await expect(first).rejects.toThrow('down');
		target.mockResolvedValue(song);
		await swipe();
		expect(m.player.addToQueue).toHaveBeenCalledTimes(1);
	});
});

describe('playerSwipe', () => {
	it('a right drag fires the right choice, a left drag the left one', () => {
		const o = playerSwipe({ left: 'next', right: 'prev' }, song, true);
		o.onprev();
		expect(m.player.prev).toHaveBeenCalledTimes(1);
		o.onnext();
		expect(m.player.next).toHaveBeenCalledTimes(1);
	});

	it.each([
		['prev on the first song', { left: 'next', right: 'prev' }, song, false, [false, true]],
		['off', { left: 'off', right: 'next' }, song, true, [true, false]],
		['queue, which means nothing for the playing song', { left: 'queue', right: 'playNext' }, song, true, [false, false]],
		['like with nothing playing', { left: 'like', right: 'like' }, null, true, [false, false]]
	] as const)('%s only rubber-bands', (_n, map, current, hasPrev, expected) => {
		const o = playerSwipe(map, current, hasPrev);
		expect([o.hasPrev, o.hasNext]).toEqual(expected);
	});
});
