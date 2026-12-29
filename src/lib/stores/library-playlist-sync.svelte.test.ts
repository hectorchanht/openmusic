// Removing songs and playlists, then syncing: what the store records as deleted decides what the
// cross-device merge drops, so these run the real store into the real merge.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/services/blob-store', () => ({ blobStore: { del: vi.fn(async () => {}) } }));
vi.mock('$lib/analytics', () => ({ trackLike: vi.fn() }));

import { library } from './library.svelte';
import { mergeLibraryBlobs } from '$lib/sync/merge-logic';

const LIBRARY_KEY = 'openmusic:library:v1';
const { mem, storage } = memStorage();
vi.stubGlobal('localStorage', storage);

const song = (n: number): Track =>
	({ uid: `qq-${n}`, source: 'qq', songid: `${n}`, title: `Song ${n}`, artist: 'Artist', album: '' }) as Track;

type Blob = { liked: Track[]; playlists: { id: string; tracks: Track[] }[] };
const saved = (): Blob => JSON.parse(mem.get(LIBRARY_KEY)!);
/** This device's stored library merged with a cloud copy from before the change. */
const syncWith = (cloud: Blob) => mergeLibraryBlobs(saved(), cloud) as unknown as Blob;
const uids = (list: Track[]) => list.map((t) => t.uid);

beforeEach(() => {
	mem.clear();
	library.liked = [];
	library.playlists = [];
	(library as unknown as { deleted: string[] }).deleted = [];
});

describe('playlist removals reach the merge', () => {
	it('a song removed from a playlist does not come back from the cloud copy', () => {
		const pl = library.createPlaylist('Mix');
		library.addToPlaylist(pl.id, song(1));
		library.addToPlaylist(pl.id, song(2));
		const cloud = saved();
		library.removeFromPlaylist(pl.id, 'qq-1');
		expect(uids(library.playlists[0].tracks)).toEqual(['qq-2']);
		expect(uids(syncWith(cloud).playlists[0].tracks)).toEqual(['qq-2']);
	});

	it('removing from one playlist leaves the others on this device alone', () => {
		const a = library.createPlaylist('A');
		const b = library.createPlaylist('B');
		library.addToPlaylist(a.id, song(1));
		library.addToPlaylist(b.id, song(1));
		library.removeFromPlaylist(a.id, 'qq-1');
		expect(library.playlists.map((p) => p.tracks.length)).toEqual([0, 1]);
	});

	it('a song added back after a removal survives the merge', () => {
		const pl = library.createPlaylist('Mix');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		library.removeFromPlaylist(pl.id, 'qq-1');
		library.addToPlaylist(pl.id, song(1));
		expect(uids(syncWith(cloud).playlists[0].tracks)).toEqual(['qq-1']);
	});

	it('a deleted playlist stays deleted, and its liked songs stay liked', () => {
		library.liked = [song(1)];
		const pl = library.createPlaylist('Mix');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		library.deletePlaylist(pl.id);
		const merged = syncWith(cloud);
		expect(merged.playlists).toEqual([]);
		expect(uids(merged.liked)).toEqual(['qq-1']);
	});
});

// KNOWN BUG: likes and playlist rows share one `u:<uid>` deletion mark, so taking a song out of one
// playlist also deletes its like, and its row in every other playlist, at the next sync.
// `it.fails` turns red once fixed: change it to a plain `it` then.
describe('a song removed from one playlist', () => {
	it.fails('is still liked after the next sync', () => {
		library.liked = [song(1)];
		const pl = library.createPlaylist('Mix');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		library.removeFromPlaylist(pl.id, 'qq-1');
		expect(uids(syncWith(cloud).liked)).toEqual(['qq-1']);
	});

	it.fails('is still in the other playlists after the next sync', () => {
		const a = library.createPlaylist('A');
		const b = library.createPlaylist('B');
		library.addToPlaylist(a.id, song(1));
		library.addToPlaylist(b.id, song(1));
		const cloud = saved();
		library.removeFromPlaylist(a.id, 'qq-1');
		const merged = syncWith(cloud);
		expect(uids(merged.playlists.find((p) => p.id === b.id)!.tracks)).toEqual(['qq-1']);
	});
});
