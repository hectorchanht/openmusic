// A cover or lyric pin rewrites tags inside the listener's own downloaded file. gesture-tag-sync.test.ts
// pins the source text; this file runs the writer: which file it may touch, which names it writes, and
// when a failure speaks.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const m = vi.hoisted(() => ({
	library: { downloads: [] as unknown[], downloadUidFor: vi.fn() },
	player: { current: null as unknown, displayCover: null as string | null },
	lyrics: new Map<string, string>(),
	chosen: null as string | null,
	cached: null as string | null,
	has: vi.fn(),
	sync: vi.fn()
}));
vi.mock('$lib/stores/library.svelte', () => ({ library: m.library }));
vi.mock('$lib/stores/player.svelte', () => ({ player: m.player }));
vi.mock('$lib/stores/names.svelte', () => ({
	names: { dnTitle: (t: string) => `T:${t}`, dnArtist: (a: string) => `A:${a}`, zhLock: (a: string) => `Z:${a}` }
}));
vi.mock('$lib/stores/lyric-pins.svelte', () => ({ readLyrics: (t: Track) => m.lyrics.get(t.uid) ?? null }));
vi.mock('$lib/stores/cover-version.svelte', () => ({
	readChosenCover: () => m.chosen,
	readCoverByUidOrName: () => m.cached
}));
vi.mock('$lib/services/blob-store', () => ({ blobStore: { has: m.has } }));
vi.mock('$lib/services/file-tag-sync', () => ({ syncFileTags: m.sync }));

import { buildFileSyncEntry, writeTagsForGesture } from './gesture-tag-sync';
import { deviceUid } from './device-track';

const song = (uid: string, over: Partial<Track> = {}): Track =>
	({ uid, source: 'qq', songid: uid, title: 'Song', artist: 'Singer', album: 'Album', cover: null, ...over }) as Track;
const tap = song('qq-1');
/** Let the fire-and-forget body finish. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	vi.clearAllMocks();
	m.library.downloads = [];
	m.library.downloadUidFor.mockImplementation((t: Track) => t.uid);
	m.player.current = null;
	m.player.displayCover = null;
	m.lyrics.clear();
	m.chosen = m.cached = null;
	m.has.mockResolvedValue(true);
	m.sync.mockResolvedValue('tagged');
});

describe('writeTagsForGesture: which file may be rewritten', () => {
	it('writes the downloaded song once, with the pinned value', async () => {
		writeTagsForGesture(tap, { cover: 'https://c/new.jpg' });
		await settle();
		expect(m.sync).toHaveBeenCalledTimes(1);
		expect(m.sync.mock.calls[0][0]).toMatchObject({ uid: 'qq-1', cover: 'https://c/new.jpg' });
	});

	it.each([
		['the song is an imported device file, even with a catalogue copy', () => (m.library.downloadUidFor.mockReturnValue('qq-1'), writeTagsForGesture(song(deviceUid('9')), {}))],
		['the download is a device file', () => (m.library.downloadUidFor.mockReturnValue(deviceUid('9')), writeTagsForGesture(tap, {}))],
		['the song was never downloaded', () => (m.library.downloadUidFor.mockReturnValue(null), writeTagsForGesture(tap, {}))],
		['the audio is gone', () => (m.has.mockResolvedValue(false), writeTagsForGesture(tap, {}))],
		['the audio probe throws', () => (m.has.mockRejectedValue(new Error('idb')), writeTagsForGesture(tap, {}))],
		['the caller has not finished its own probe', () => writeTagsForGesture(tap, {}, { knownBlobPresent: null })],
		['there is no song', () => writeTagsForGesture(null, {})]
	])('writes nothing when %s', async (_why, run) => {
		run();
		await settle();
		expect(m.sync).not.toHaveBeenCalled();
	});

	it('a twin download is probed even when the caller probed the tapped uid', async () => {
		m.library.downloadUidFor.mockReturnValue('netease-7');
		m.has.mockResolvedValue(false);
		writeTagsForGesture(tap, {}, { knownBlobPresent: true });
		await settle();
		expect(m.has).toHaveBeenCalledWith('netease-7');
		expect(m.sync).not.toHaveBeenCalled();
	});
});

describe('writeTagsForGesture: a failed write is reported', () => {
	it.each([
		['tagged', 0],
		['device-skipped', 0],
		['failed', 1]
	])('%s calls onFailure %i time(s)', async (result, times) => {
		m.sync.mockResolvedValue(result);
		const onFailure = vi.fn();
		writeTagsForGesture(tap, {}, { onFailure });
		await settle();
		expect(onFailure).toHaveBeenCalledTimes(times);
	});
});

describe('buildFileSyncEntry: what is written', () => {
	it('a twin file keeps its own names and lyrics', () => {
		m.library.downloads = [song('netease-7', { title: 'Own title', artist: 'Own artist', album: 'Own album' })];
		m.lyrics.set('netease-7', '[00:01]own').set('qq-1', '[00:01]tapped');
		expect(buildFileSyncEntry(tap, {}, 'netease-7')).toMatchObject({
			uid: 'netease-7',
			title: 'T:Own title',
			artist: 'A:Own artist',
			album: 'Z:Own album',
			lyrics: '[00:01]own'
		});
	});

	it('a cover pin keeps the lyrics on screen', () => {
		m.lyrics.set('qq-1', '[00:01]shown');
		expect(buildFileSyncEntry(tap, { cover: 'x' }, 'qq-1')?.lyrics).toBe('[00:01]shown');
	});

	it('cover order: pin, playing cover, cache, the song itself', () => {
		const t = song('qq-1', { cover: 'own' });
		const cover = () => buildFileSyncEntry(t, {}, 'qq-1')?.cover;
		expect(cover()).toBe('own');
		m.cached = 'cache';
		expect(cover()).toBe('cache');
		m.player.displayCover = 'playing';
		expect(cover(), 'another song is playing').toBe('cache');
		m.player.current = t;
		expect(cover()).toBe('playing');
		m.chosen = 'pin';
		expect(cover()).toBe('pin');
	});
});
