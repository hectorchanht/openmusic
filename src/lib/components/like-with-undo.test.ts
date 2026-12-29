import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

// Swipe right = like, with Undo. Promise under test: the swipe can add a like, never remove one, and
// Undo is offered only for a like this swipe added.

const h = vi.hoisted(() => {
	const liked = new Set<string>();
	return {
		liked,
		show: vi.fn(),
		library: {
			isLikedTrack: (t: { uid: string }) => liked.has(t.uid),
			toggleLike: vi.fn((t: { uid: string }) => void (liked.delete(t.uid) || liked.add(t.uid)))
		}
	};
});
vi.mock('$lib/stores/library.svelte', () => ({ library: h.library }));
vi.mock('$lib/stores/toast.svelte', () => ({ toast: { show: h.show } }));
vi.mock('$lib/i18n', () => ({ t: (k: string) => k }));

import { likeWithUndo } from './like-with-undo';

const song = { uid: 'qq:1' } as Track;
const undo = () => h.show.mock.calls[0][1].action.run();

beforeEach(() => {
	h.liked.clear();
	vi.clearAllMocks();
});

describe('likeWithUndo', () => {
	it('likes the song, and Undo takes that like back', () => {
		likeWithUndo(song);
		expect(h.liked.has('qq:1')).toBe(true);
		undo();
		expect(h.liked.has('qq:1')).toBe(false);
		expect(h.show).toHaveBeenLastCalledWith('toast.unliked');
	});

	it('Undo after the user already unliked it does not like it again', () => {
		likeWithUndo(song);
		h.liked.clear();
		undo();
		expect(h.liked.has('qq:1')).toBe(false);
	});

	it('a liked song stays liked, with no Undo', () => {
		h.liked.add('qq:1');
		likeWithUndo(song);
		expect(h.library.toggleLike).not.toHaveBeenCalled();
		expect(h.show.mock.calls).toEqual([['toast.liked']]);
	});

	it('a song with no id is never reported as liked', () => {
		likeWithUndo({ uid: '' } as Track);
		expect(h.library.toggleLike).not.toHaveBeenCalled();
		expect(h.show.mock.calls).toEqual([['home.unplayable']]);
	});
});
