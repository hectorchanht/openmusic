import { describe, it, expect } from 'vitest';
import { searchLocalLibrary } from './local-search';
import type { Track } from '$lib/sources/types';

const tr = (uid: string, title: string, artist: string): Track =>
	({ uid, title, artist, source: 'youtube' }) as unknown as Track;

describe('searchLocalLibrary (quick-261213-localsearch)', () => {
	const liked = [tr('a:1', 'Janice STFU', 'Drake'), tr('a:2', '紅豆', '王菲')];
	const downloads = [tr('b:1', 'Janice STFU', 'Drake'), tr('b:2', 'HUMBLE.', 'Kendrick Lamar')];
	it('matches title/artist tokens, downloaded copy wins dedupe', () => {
		const out = searchLocalLibrary(liked, downloads, 'janice');
		expect(out.map((t) => t.uid)).toEqual(['b:1']);
		expect(searchLocalLibrary(liked, downloads, 'drake janice')).toHaveLength(1);
		expect(searchLocalLibrary(liked, downloads, '王菲')[0].uid).toBe('a:2');
		expect(searchLocalLibrary(liked, downloads, 'kendrick')[0].uid).toBe('b:2');
	});
	it('empty / no match returns nothing', () => {
		expect(searchLocalLibrary(liked, downloads, '')).toEqual([]);
		expect(searchLocalLibrary(liked, downloads, 'zzzz')).toEqual([]);
	});
});
