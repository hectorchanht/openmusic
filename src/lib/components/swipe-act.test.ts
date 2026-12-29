// A sideways swipe on a song row or on the player does what the listener chose in Settings, once,
// and says so. The player, the like and the toast are stubs.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const h = vi.hoisted(() => ({
	player: { next: vi.fn(), prev: vi.fn(), playNext: vi.fn(), addToQueue: vi.fn() },
	like: vi.fn(),
	toast: vi.fn(),
	haptic: vi.fn()
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/toast.svelte', () => ({ toast: { show: h.toast } }));
vi.mock('$lib/components/like-with-undo', () => ({ likeWithUndo: h.like }));
vi.mock('$lib/util/haptics', () => ({ tick: h.haptic }));
vi.mock('$lib/i18n', () => ({ t: (k: string) => k }));
vi.mock('@lucide/svelte', () => ({ SkipForward: 1, SkipBack: 1, Heart: 1, ListStart: 1, ListEnd: 1 }));

import { playerSwipe, rowSwipe, SWIPE_ICON } from './swipe-act';

const song = { uid: 'qq:1' } as Track;
beforeEach(() => vi.clearAllMocks());

describe('rowSwipe', () => {
	it('each direction runs its own choice', async () => {
		const s = rowSwipe({ right: 'playNext', left: 'like' }, () => song);
		await s.onSwipeRight!();
		expect(h.player.playNext).toHaveBeenCalledWith(song);
		expect(h.toast).toHaveBeenCalledWith('toast.playingNext');
		expect(h.like).not.toHaveBeenCalled();
		await s.onSwipeLeft!();
		expect(h.like).toHaveBeenCalledWith(song);
	});

	it('queue adds to the end and says so', async () => {
		await rowSwipe({ right: 'queue', left: 'off' }, () => song).onSwipeRight!();
		expect(h.player.addToQueue).toHaveBeenCalledWith(song);
		expect(h.toast).toHaveBeenCalledWith('toast.addedToQueue');
	});

	it('next and previous skip without asking which song the row holds', () => {
		const target = vi.fn();
		const s = rowSwipe({ right: 'prev', left: 'next' }, target);
		s.onSwipeRight!();
		expect(h.player.prev).toHaveBeenCalledTimes(1);
		s.onSwipeLeft!();
		expect(h.player.next).toHaveBeenCalledTimes(1);
		expect(target).not.toHaveBeenCalled();
	});

	it('off has no handler and no icon; every other choice has an icon', () => {
		const s = rowSwipe({ right: 'off', left: 'off' }, () => song);
		expect([s.onSwipeRight, s.onSwipeLeft]).toEqual([undefined, undefined]);
		expect(Object.entries(SWIPE_ICON).filter(([, icon]) => !icon).map(([act]) => act)).toEqual(['off']);
	});

	it('a song that cannot be found is said; one replaced by a newer request is silent', async () => {
		await rowSwipe({ right: 'queue', left: 'off' }, async () => null).onSwipeRight!();
		expect(h.toast).toHaveBeenCalledWith('home.unplayable');
		h.toast.mockClear();
		await rowSwipe({ right: 'queue', left: 'off' }, async () => undefined).onSwipeRight!();
		expect(h.toast).not.toHaveBeenCalled();
		expect(h.player.addToQueue).not.toHaveBeenCalled();
	});

	it('a second swipe while the first still looks the song up adds it once, then the row works again', async () => {
		let found!: (t: Track) => void;
		const target = vi.fn(() => new Promise<Track>((r) => (found = r)));
		const swipe = () => rowSwipe({ right: 'queue', left: 'off' }, target, 'row-1').onSwipeRight!() as unknown as Promise<void>;
		const first = swipe();
		await swipe();
		expect(target).toHaveBeenCalledTimes(1);
		found(song);
		await first;
		expect(h.player.addToQueue).toHaveBeenCalledTimes(1);
		void swipe();
		expect(target).toHaveBeenCalledTimes(2);
		found(song);
	});

	it('a lookup that fails does not lock the row', async () => {
		const target = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(song);
		const swipe = () => rowSwipe({ right: 'queue', left: 'off' }, target, 'row-2').onSwipeRight!() as unknown as Promise<void>;
		await expect(swipe()).rejects.toThrow('x');
		await swipe();
		expect(h.player.addToQueue).toHaveBeenCalledTimes(1);
	});
});

describe('playerSwipe', () => {
	it('right and left drags run their choice', () => {
		const s = playerSwipe({ right: 'prev', left: 'like' }, song, true);
		s.onprev!();
		expect(h.player.prev).toHaveBeenCalledTimes(1);
		s.onnext!();
		expect(h.like).toHaveBeenCalledWith(song);
		expect([s.hasPrev, s.hasNext]).toEqual([true, true]);
	});

	it('previous on the first song only rubber-bands; next does not care', () => {
		const s = playerSwipe({ right: 'prev', left: 'next' }, song, false);
		expect([s.hasPrev, s.hasNext]).toEqual([false, true]);
	});

	it('off, queue choices and a like with nothing playing never fire', () => {
		for (const act of ['off', 'queue', 'playNext', 'like'] as const) {
			const s = playerSwipe({ right: act, left: act }, null, true);
			s.onprev!();
			s.onnext!();
			expect([s.hasPrev, s.hasNext]).toEqual([false, false]);
		}
		for (const f of [h.like, h.player.playNext, h.player.addToQueue]) expect(f).not.toHaveBeenCalled();
	});
});
