import { describe, it, expect, vi } from 'vitest';

// COVER-FIRST-PAINT-GATE (conv-670): the idle library warm-up also heals covers, for the whole
// library and not only the 60 songs whose menus it caches.
const warmCovers = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/services/cover-first-paint', () => ({ warmCovers }));
vi.mock('$lib/services/genius-client', () => ({ loadMeanings: async () => null }));
vi.mock('$lib/services/comments', () => ({ fetchComments: async () => null, commentThreadKey: async () => null }));
vi.mock('$lib/services/community-lyrics', () => ({ fetchCommunityLyrics: async () => null }));
vi.mock('$lib/services/similar', () => ({ getSimilarArtists: async () => [] }));

import { cacheLibraryBundles } from './song-cache';
import type { Track } from '$lib/sources/types';

describe('COVER-FIRST-PAINT-GATE: library warm-up', () => {
	it('hands every owned song to the cover warm-up', () => {
		vi.stubGlobal('window', { requestIdleCallback: (cb: () => void) => cb() });
		const songs = Array.from({ length: 80 }, (_, i) => ({ uid: `netease:${i}`, artist: 'A', title: `T${i}`, cover: null }) as unknown as Track);
		cacheLibraryBundles(songs);
		expect(warmCovers).toHaveBeenCalledTimes(1);
		expect(warmCovers).toHaveBeenCalledWith(songs);
		vi.unstubAllGlobals();
	});
});
