import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

// gesture-tag-sync.test.ts greps the source text; this file RUNS the writer. It rewrites audio files
// the user owns, so the cases that matter most are the ones where it must not write.

const h = vi.hoisted(() => ({
	library: { downloads: [] as unknown[], downloadUidFor: vi.fn() },
	player: { current: null as unknown, displayCover: null as string | null },
	has: vi.fn(),
	sync: vi.fn(),
	lyrics: vi.fn(),
	chosen: vi.fn(),
	cachedCover: vi.fn()
}));
vi.mock('$lib/stores/library.svelte', () => ({ library: h.library }));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/names.svelte', () => ({
	names: { dnTitle: (t: string) => t, dnArtist: (a: string) => a, zhLock: (s: string) => s }
}));
vi.mock('$lib/stores/lyric-pins.svelte', () => ({ readLyrics: h.lyrics }));
vi.mock('$lib/stores/cover-version.svelte', () => ({
	readChosenCover: h.chosen,
	readCoverByUidOrName: h.cachedCover
}));
vi.mock('$lib/services/blob-store', () => ({ blobStore: { has: h.has } }));
vi.mock('$lib/services/file-tag-sync', () => ({ syncFileTags: h.sync }));

import { buildFileSyncEntry, writeTagsForGesture } from './gesture-tag-sync';

const mk = (uid: string, over: Partial<Track> = {}) =>
	({ uid, title: 'T', artist: 'A', album: 'L', cover: 'https://i/stub.jpg', ...over }) as Track;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	vi.resetAllMocks();
	h.library.downloads = [];
	h.player.current = null;
	h.player.displayCover = null;
	h.library.downloadUidFor.mockImplementation((t: Track) => t.uid);
	h.has.mockResolvedValue(true);
	h.sync.mockResolvedValue('tagged');
});

describe('writeTagsForGesture — must not write', () => {
	it.each([
		['no track', null, undefined],
		["the user's own imported file", mk('device:1'), undefined],
		['a song that is not downloaded', mk('qq:1'), () => h.library.downloadUidFor.mockReturnValue(null)],
		['a device file as the target', mk('qq:1'), () => h.library.downloadUidFor.mockReturnValue('device:2')],
		['a missing file', mk('qq:1'), () => h.has.mockResolvedValue(false)],
		['a file check that throws', mk('qq:1'), () => h.has.mockRejectedValue(new Error('idb'))]
	])('%s', async (_name, track, arrange) => {
		arrange?.();
		const onFailure = vi.fn();
		writeTagsForGesture(track, { cover: 'x' }, { onFailure });
		await flush();
		expect(h.sync).not.toHaveBeenCalled();
		expect(onFailure).not.toHaveBeenCalled();
	});

	it.each([false, null])('a caller probe of %s', async (knownBlobPresent) => {
		writeTagsForGesture(mk('qq:1'), {}, { knownBlobPresent });
		await flush();
		expect(h.sync).not.toHaveBeenCalled();
	});

	it("a twin whose file is gone, even when the caller's own probe said yes", async () => {
		h.library.downloadUidFor.mockReturnValue('kuwo:9');
		h.has.mockResolvedValue(false);
		writeTagsForGesture(mk('qq:1'), {}, { knownBlobPresent: true });
		await flush();
		expect(h.has).toHaveBeenCalledWith('kuwo:9');
		expect(h.sync).not.toHaveBeenCalled();
	});
});

describe('writeTagsForGesture — the write', () => {
	it.each([
		['tagged', 0],
		['device-skipped', 0],
		['error', 1]
	])('result %s calls onFailure %i time(s)', async (result, times) => {
		h.sync.mockResolvedValue(result);
		const onFailure = vi.fn();
		writeTagsForGesture(mk('qq:1'), { cover: 'https://i/pin.jpg' }, { onFailure });
		await flush();
		expect(h.sync).toHaveBeenCalledWith(expect.objectContaining({ uid: 'qq:1', cover: 'https://i/pin.jpg' }));
		expect(onFailure).toHaveBeenCalledTimes(times);
	});
});

describe('buildFileSyncEntry', () => {
	it("a twin keeps the downloaded file's own names and lyrics", () => {
		h.library.downloads = [mk('kuwo:9', { title: 'Edited', artist: 'Mine', album: 'Own' })];
		h.lyrics.mockImplementation((t: Track) => `lrc of ${t.uid}`);
		expect(buildFileSyncEntry(mk('qq:1'), {}, 'kuwo:9')).toMatchObject({
			uid: 'kuwo:9',
			title: 'Edited',
			artist: 'Mine',
			album: 'Own',
			lyrics: 'lrc of kuwo:9'
		});
	});

	it('cover order: pinned, then on screen, then cached, then the track', () => {
		const track = mk('qq:1');
		const cover = () => buildFileSyncEntry(track, {}, 'qq:1')?.cover;
		expect(cover()).toBe('https://i/stub.jpg');
		h.cachedCover.mockReturnValue('cached');
		expect(cover()).toBe('cached');
		h.player.current = track;
		h.player.displayCover = 'screen';
		expect(cover()).toBe('screen');
		h.chosen.mockReturnValue('pinned');
		expect(cover()).toBe('pinned');
	});
});
