import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';
import type { Track } from '$lib/sources/types';

// Playlist edits followed by a cross-device merge, through the REAL store and the REAL merge.
// removeFromPlaylist / deletePlaylist had never run under test before the 2026-12-28 burn, and what
// they record decides what the next sync deletes from the user's library.

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/blob-store', () => ({ blobStore: { del: vi.fn(async () => {}) } }));
vi.mock('$lib/analytics', () => ({ trackLike: vi.fn() }));

const { mem, storage } = memStorage();
vi.stubGlobal('localStorage', storage);

import { library } from './library.svelte';
import { mergeLibraryBlobs } from '$lib/sync/merge-logic';

const song = (n: number) =>
	({ uid: `netease:${n}`, source: 'netease', songid: String(n), title: `Song ${n}`, artist: `Artist ${n}`, album: '' }) as Track;
const uids = (v: unknown) => (v as Track[]).map((t) => t.uid);
const saved = () => JSON.parse(mem.get('openmusic:library:v1')!);
const listOf = (blob: Record<string, unknown>, id: string) =>
	(blob.playlists as { id: string; tracks: Track[] }[]).find((p) => p.id === id);

beforeEach(() => {
	library.clearAll();
});

describe('playlist edits and the next sync', () => {
	it('a removed song leaves that playlist only, and a stale cloud copy does not bring it back', () => {
		const pl = library.createPlaylist('Road');
		library.addToPlaylist(pl.id, song(1));
		library.addToPlaylist(pl.id, song(2));
		const cloud = saved();
		library.removeFromPlaylist(pl.id, 'netease:1');
		expect(uids(listOf(saved(), pl.id)!.tracks)).toEqual(['netease:2']);
		expect(uids(listOf(mergeLibraryBlobs(saved(), cloud), pl.id)!.tracks)).toEqual(['netease:2']);
	});

	it('adding the song again wins over the earlier removal', () => {
		const pl = library.createPlaylist('Road');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		library.removeFromPlaylist(pl.id, 'netease:1');
		library.addToPlaylist(pl.id, song(1));
		expect(uids(listOf(mergeLibraryBlobs(saved(), cloud), pl.id)!.tracks)).toEqual(['netease:1']);
	});

	it('a deleted playlist stays deleted, and its songs stay liked', () => {
		library.toggleLike(song(1));
		const pl = library.createPlaylist('Road');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		library.deletePlaylist(pl.id);
		const merged = mergeLibraryBlobs(saved(), cloud);
		expect(listOf(merged, pl.id)).toBeUndefined();
		expect(uids(merged.liked)).toEqual(['netease:1']);
	});

	it('on this device the like survives a playlist removal', () => {
		library.toggleLike(song(1));
		const pl = library.createPlaylist('Road');
		library.addToPlaylist(pl.id, song(1));
		library.removeFromPlaylist(pl.id, 'netease:1');
		expect(uids(saved().liked)).toEqual(['netease:1']);
	});

	// BUG (reported, not fixed): a playlist removal writes the global `u:<uid>` tombstone, the same
	// one an unlike writes, so the next merge drops the song from Liked and from every other playlist
	// too. Data loss for signed-in users. `it.fails` turns red once fixed: make it a plain `it` then.
	it.fails.each([
		['removing it from a playlist', (id: string) => library.removeFromPlaylist(id, 'netease:1')],
		['emptying the playlist', (id: string) => library.clearPlaylistTracks(id)]
	])('%s keeps the song in Liked after a sync', (_name, edit) => {
		library.toggleLike(song(1));
		const pl = library.createPlaylist('Road');
		library.addToPlaylist(pl.id, song(1));
		const cloud = saved();
		edit(pl.id);
		expect(uids(mergeLibraryBlobs(saved(), cloud).liked)).toEqual(['netease:1']);
	});
});
