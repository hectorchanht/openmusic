import { describe, it, expect } from 'vitest';
import type { Track } from '$lib/sources/types';
import { pickArtistTracks, controlFor } from './voice-plan';

const tr = (uid: string, artist: string) => ({ uid, artist, title: uid }) as unknown as Track;
const uids = (list: Track[]) => list.map((t) => t.uid);

describe('voice-plan — quick-261122-voice', () => {
	it("pickArtistTracks keeps the artist's own rows (duets included)", () => {
		const list = [tr('a', '张学友'), tr('b', '刘德华'), tr('c', '张学友 / 梅艳芳'), tr('d', '张学友')];
		expect(uids(pickArtistTracks(list, '张学友'))).toEqual(['a', 'c', 'd']);
	});
	it('one own song is enough: strangers never fill the list', () => {
		expect(uids(pickArtistTracks([tr('a', '张学友'), tr('b', '刘德华')], '张学友'))).toEqual(['a']);
	});
	it('a romanised name keeps to the artist the search agrees on', () => {
		const list = [tr('a', '张学友'), tr('b', '张学友'), tr('x', '刘德华'), tr('c', '张学友')];
		expect(uids(pickArtistTracks(list, 'Jacky Cheung'))).toEqual(['a', 'b', 'c']);
	});
	it('no name and no agreement: the whole list (offered as choices)', () => {
		expect(uids(pickArtistTracks([tr('a', 'x1'), tr('b', 'y2')], 'zzz'))).toEqual(['a', 'b']);
	});
	it('controlFor maps player controls only', () => {
		expect(controlFor('pause')).toBe('pause');
		expect(controlFor('shuffle_on')).toBe('shuffle_on');
		expect(controlFor('like')).toBeNull();
		expect(controlFor('play_song')).toBeNull();
	});
});
