import { isSameShelfSong } from '$lib/services/dedupe';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Track } from '$lib/sources/types';
import * as zipStore from './zip-store';

// download-album.ts drives the album "Download all" (40-D-01 D-03 D-04 D-05 D-06). Every store and
// side-effecting service is mocked; zip-store and download-filename run for real so entry names and
// the zip itself are the real output.

const mocks = vi.hoisted(() => ({
	native: false,
	library: {
		downloads: [] as Track[],
		// quick-261102-trh: the album loop asks the library which record holds the song — the real
		// rendition-aware identity, over the mocked downloads list.
		downloadUidFor: (tr: Track): string | null =>
			mocks.library.downloads.find((d) => d.uid === tr.uid || isSameShelfSong(d, tr))?.uid ?? null
	},
	names: {
		dnArtist: (s: string) => s,
		dnTitle: (s: string) => s
	},
	downloadTrack: vi.fn(),
	downloadFromDonor: vi.fn(),
	enqueue: vi.fn(),
	blob: {
		put: vi.fn(async () => true),
		get: vi.fn(async (_uid: string): Promise<Blob | null> => null),
		has: vi.fn(async (_uid: string) => false),
		moveToDir: vi.fn(async (_uid: string, _dir: string) => true),
		getStoredName: vi.fn((_uid: string): string | null => null)
	},
	saveBlobToDisk: vi.fn((_b: Blob, _f: string) => true)
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => mocks.native } }));
vi.mock('$lib/stores/library.svelte', () => ({ library: mocks.library }));
vi.mock('$lib/stores/names.svelte', () => ({ names: mocks.names }));
// openmusic-download-centre: the album hands every song to THE Download Conductor. The mock
// conductor forwards to the downloadTrack stub with the conductor's fixed save:false, so the
// album-side contracts (order, dir, numbering, zip, held singles) are tested unchanged.
vi.mock('$lib/stores/downloads.svelte', () => ({
	downloads: {
		enqueue: (tr: Track, o: Record<string, unknown>) => {
			mocks.enqueue(tr, o);
			const { priority: _p, ...rest } = o;
			return mocks.downloadTrack(tr, { ...rest, save: false });
		}
	}
}));
vi.mock('$lib/services/blob-store', () => ({ blobStore: mocks.blob }));
vi.mock('$lib/services/download-save', () => ({ saveBlobToDisk: mocks.saveBlobToDisk }));

import { downloadAlbum } from './download-album';

const mk = (n: number, over: Partial<Track> = {}): Track =>
	({
		uid: `qq:${n}`,
		source: 'qq',
		songid: String(n),
		title: `Song${n}`,
		artist: 'Artist',
		album: 'Album',
		cover: null,
		audioUrl: 'https://cdn.example/a.m4a',
		lrc: null,
		quality: null,
		detailsLoaded: true,
		...over
	}) as Track;

const META = { artist: 'Artist', album: 'Album' };

/** downloadTrack stub: 'saved' and fire onSaved with a per-uid blob + `Artist - Title.m4a`. */
function savedImpl() {
	mocks.downloadTrack.mockImplementation(
		async (tr: Track, opts: { onSaved?: (u: string, f: string, b: Blob) => void }) => {
			opts.onSaved?.(tr.uid, `${tr.artist} - ${tr.title}.m4a`, new Blob([tr.uid]));
			return 'saved';
		}
	);
}

let buildZipSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.native = false;
	mocks.library.downloads = [];
	mocks.blob.get.mockImplementation(async () => null);
	mocks.blob.has.mockImplementation(async () => false);
	mocks.blob.moveToDir.mockImplementation(async () => true);
	mocks.blob.getStoredName.mockImplementation(() => null);
	mocks.saveBlobToDisk.mockImplementation(() => true);
	savedImpl();
	mocks.downloadFromDonor.mockImplementation(async () => 'no-audio');
	buildZipSpy?.mockRestore();
	buildZipSpy = vi.spyOn(zipStore, 'buildZip');
});

describe('downloadAlbum — native (40-D-01 / D-04)', () => {
	beforeEach(() => {
		mocks.native = true;
	});

	it('downloads each song persisted into the album dir, numbered in album order', async () => {
		const progress: [number, number][] = [];
		const res = await downloadAlbum([mk(1), mk(2), mk(3)], META, (n, t) => progress.push([n, t]));
		expect(res).toEqual({ saved: 3, total: 3 });
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(3);
		['1', '2', '3'].forEach((num, i) => {
			expect(mocks.downloadTrack.mock.calls[i][1]).toMatchObject({
				persist: true,
				save: false,
				trackNumber: num,
				albumArtist: 'Artist',
				dir: 'Artist/Album'
			});
		});
		expect(progress).toEqual([
			[1, 3],
			[2, 3],
			[3, 3]
		]);
		expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
		expect(buildZipSpy).not.toHaveBeenCalled();
	});

	it('MOVES a single held under a different uid (sameSongKey) instead of re-downloading (D-05)', async () => {
		const held = mk(2, { uid: 'kuwo:99', source: 'kuwo', songid: '99' });
		mocks.library.downloads = [held];
		mocks.blob.has.mockImplementation(async (uid: string) => uid === 'kuwo:99');
		const res = await downloadAlbum([mk(1), mk(2), mk(3)], META);
		expect(res.saved).toBe(3);
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(2);
		expect(mocks.downloadTrack.mock.calls.map((c) => (c[0] as Track).uid)).toEqual(['qq:1', 'qq:3']);
		expect(mocks.blob.moveToDir).toHaveBeenCalledWith('kuwo:99', 'Artist/Album');
		expect(mocks.library.downloads).toHaveLength(1);
	});

	it('counts a held single as saved even when the move fails or rejects', async () => {
		mocks.library.downloads = [mk(1)];
		mocks.blob.has.mockImplementation(async () => true);
		mocks.blob.moveToDir.mockImplementation(async () => false);
		expect(await downloadAlbum([mk(1)], META)).toEqual({ saved: 1, total: 1 });
		mocks.blob.moveToDir.mockImplementation(async () => {
			throw new Error('bridge');
		});
		expect(await downloadAlbum([mk(1)], META)).toEqual({ saved: 1, total: 1 });
	});

	it('re-downloads a library entry whose blob is gone', async () => {
		mocks.library.downloads = [mk(1)];
		mocks.blob.has.mockImplementation(async () => false);
		await downloadAlbum([mk(1)], META);
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(1);
		expect(mocks.blob.moveToDir).not.toHaveBeenCalled();
	});
});

describe('downloadAlbum — web zip (40-D-03)', () => {
	it('builds ONE zip of the persisted blobs and saves it ONCE, named after the album', async () => {
		mocks.blob.get.mockImplementation(async (uid: string) => new Blob([`idb-${uid}`]));
		const res = await downloadAlbum([mk(1), mk(2)], META);
		expect(res).toEqual({ saved: 2, total: 2 });
		for (const c of mocks.downloadTrack.mock.calls) {
			expect(c[1]).toMatchObject({ persist: true, save: false });
			expect(c[1]).not.toHaveProperty('dir');
		}
		expect(buildZipSpy).toHaveBeenCalledTimes(1);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(entries.map((e) => e.name)).toEqual([
			'Artist - Album/Artist - Song1.m4a',
			'Artist - Album/Artist - Song2.m4a'
		]);
		expect(await entries[0].blob.text()).toBe('idb-qq:1');
		expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1);
		expect(mocks.saveBlobToDisk.mock.calls[0][1]).toBe('Artist - Album.zip');
		expect((mocks.saveBlobToDisk.mock.calls[0][0] as Blob).type).toBe('application/zip');
	});

	it('falls back to the onSaved blob when the store has none', async () => {
		await downloadAlbum([mk(1)], META);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(await entries[0].blob.text()).toBe('qq:1');
	});

	it('reuses a held single blob for the zip without re-fetching (D-05)', async () => {
		const held = mk(1, { uid: 'netease:7', source: 'netease', songid: '7' });
		mocks.library.downloads = [held];
		mocks.blob.has.mockImplementation(async (uid: string) => uid === 'netease:7');
		mocks.blob.get.mockImplementation(async (uid: string) => (uid === 'netease:7' ? new Blob(['held']) : null));
		const res = await downloadAlbum([mk(1)], META);
		expect(res.saved).toBe(1);
		expect(mocks.downloadTrack).not.toHaveBeenCalled();
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(entries[0].name).toBe('Artist - Album/Artist - Song1.m4a');
		expect(await entries[0].blob.text()).toBe('held');
	});

	it('re-downloads a held single whose stored blob is empty', async () => {
		mocks.library.downloads = [mk(1)];
		mocks.blob.has.mockImplementation(async () => true);
		mocks.blob.get.mockImplementation(async () => new Blob([]));
		const res = await downloadAlbum([mk(1)], META);
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(1);
		expect(res.saved).toBe(1);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(await entries[0].blob.text()).toBe('qq:1');
	});

	it('suffixes duplicate entry names with (2) before the extension', async () => {
		const res = await downloadAlbum([mk(1), mk(2, { title: 'Song1' })], META);
		expect(res.saved).toBe(2);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(entries.map((e) => e.name)).toEqual([
			'Artist - Album/Artist - Song1.m4a',
			'Artist - Album/Artist - Song1 (2).m4a'
		]);
	});

	it('reports 0 saved when the zip cannot be built or saved', async () => {
		buildZipSpy.mockResolvedValueOnce(null);
		expect((await downloadAlbum([mk(1)], META)).saved).toBe(0);
		mocks.saveBlobToDisk.mockImplementation(() => false);
		expect((await downloadAlbum([mk(1)], META)).saved).toBe(0);
	});
});

// quick-261004-o9t: the ytmusic rule moved into the shared downloadTrack (quick-260930-uia) and was
// then lifted — the loop still hands a ytmusic song over ONCE with no audioFrom, like any source.
describe('downloadAlbum — ytmusic is handed to downloadTrack like any source (quick-261004-o9t)', () => {
	it('hands a ytmusic song to downloadTrack ONCE, with no audioFrom of its own', async () => {
		mocks.native = true;
		const yt = mk(1, { uid: 'ytmusic:abc', source: 'ytmusic', songid: 'abc' });
		const res = await downloadAlbum([yt], META);
		expect(res).toEqual({ saved: 1, total: 1 });
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(1);
		expect(mocks.downloadTrack.mock.calls[0][0]).toBe(yt);
		expect(mocks.downloadTrack.mock.calls[0][1]).not.toHaveProperty('audioFrom');
	});

	it("a 'no-audio' ytmusic song is skipped, the album keeps going", async () => {
		mocks.native = true;
		mocks.downloadTrack.mockImplementation(async (tr: Track) => (tr.source === 'ytmusic' ? 'no-audio' : 'saved'));
		const res = await downloadAlbum([mk(1, { uid: 'ytmusic:abc', source: 'ytmusic' }), mk(2)], META);
		expect(res).toEqual({ saved: 1, total: 2 });
	});
});

// quick-260930-uia: album order preserved, progress counts completions, whatever order songs finish in.
describe('downloadAlbum — album order + completion progress (quick-260930-uia)', () => {
	/** downloadTrack stub returning a deferred per call; tracks in-flight count. */
	function deferredImpl() {
		const pending: { tr: Track; settle: (r: string) => void }[] = [];
		const state = { inFlight: 0, max: 0 };
		mocks.downloadTrack.mockImplementation(
			(tr: Track, opts: { onSaved?: (u: string, f: string, b: Blob) => void }) =>
				new Promise<string>((resolve) => {
					state.inFlight++;
					state.max = Math.max(state.max, state.inFlight);
					pending.push({
						tr,
						settle: (r) => {
							if (r === 'saved') opts.onSaved?.(tr.uid, `${tr.artist} - ${tr.title}.m4a`, new Blob([tr.uid]));
							state.inFlight--;
							resolve(r);
						}
					});
				})
		);
		return { pending, state };
	}
	const flush = () => new Promise((r) => setTimeout(r, 0));
	const seven = () => [1, 2, 3, 4, 5, 6, 7].map((n) => mk(n));

	it('reverse completion still yields album-ordered zip entries and track numbers', async () => {
		const { pending } = deferredImpl();
		const run = downloadAlbum(seven(), META);
		const done = new Set<number>();
		for (let round = 0; round < 10; round++) {
			await flush();
			// settle whatever is in flight, newest first
			for (let i = pending.length - 1; i >= 0; i--) {
				if (done.has(i)) continue;
				done.add(i);
				pending[i].settle('saved');
			}
		}
		expect((await run).saved).toBe(7);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(entries.map((e) => e.name)).toEqual(
			[1, 2, 3, 4, 5, 6, 7].map((n) => `Artist - Album/Artist - Song${n}.m4a`)
		);
		for (const c of mocks.downloadTrack.mock.calls) {
			const tr = c[0] as Track;
			expect((c[1] as { trackNumber: string }).trackNumber).toBe(tr.songid);
		}
	});

	it('progress counts completions — never ahead of the settled downloads, failures and skips included', async () => {
		mocks.native = true;
		const { pending } = deferredImpl();
		let settled = 0;
		const progress: [number, number][] = [];
		const tracks = seven();
		tracks[4] = mk(1); // seenUids duplicate of song 1 → skipped, still counted
		const run = downloadAlbum(tracks, META, (n, t) => {
			expect(n).toBeLessThanOrEqual(settled + 1); // the skip settles without a downloadTrack call
			progress.push([n, t]);
		});
		const done = new Set<number>();
		for (let round = 0; round < 10; round++) {
			await flush();
			pending.forEach((p, i) => {
				if (done.has(i)) return;
				done.add(i);
				settled++;
				p.settle(i === 2 ? 'failed' : 'saved');
			});
		}
		const res = await run;
		expect(res).toEqual({ saved: 5, total: 7 });
		expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => [n, 7]));
	});
});

// quick-260930-vjp: every song enters a two-stage pipeline at once — RESOLVE (link lookup, max 3,
// grants 3.5 s apart: shares the apiFetch governor with playback and stays under the qq detail host's
// rate limit) feeding TRANSFER (raw audio body + tag + persist, max 8). Fake timers drive the pacing.
// The stub mimics downloadTrack's gate contract: acquire resolve → park → release → acquire transfer →
// park → onSaved → release. Each park is a per-uid gate the test opens.
describe('downloadAlbum — failure isolation (40-D-06)', () => {
	it('skips a failed song, keeps going, and still advances progress', async () => {
		mocks.native = true;
		mocks.downloadTrack.mockImplementation(async (tr: Track) => (tr.uid === 'qq:2' ? 'failed' : 'saved'));
		const progress: number[] = [];
		const res = await downloadAlbum([mk(1), mk(2), mk(3)], META, (n) => progress.push(n));
		expect(res).toEqual({ saved: 2, total: 3 });
		expect(progress).toEqual([1, 2, 3]);
	});

	it('a throwing onProgress does not abort the loop', async () => {
		mocks.native = true;
		const res = await downloadAlbum([mk(1), mk(2)], META, () => {
			throw new Error('ui');
		});
		expect(res).toEqual({ saved: 2, total: 2 });
	});

	it('never rejects when downloadTrack throws', async () => {
		mocks.downloadTrack.mockImplementation(async () => {
			throw new Error('boom');
		});
		await expect(downloadAlbum([mk(1), mk(2)], META)).resolves.toEqual({ saved: 0, total: 2 });
		expect(buildZipSpy).not.toHaveBeenCalled();
	});
});

// debug album-zip-duplicate-songs: six album stubs once resolved to ONE joox row, and the zip held
// eight identical 20 MB 明年今日 files. The resolver is fixed upstream (score-match fold); this guard is
// the album flow's own promise — one audio identity, one entry — so a future resolver slip can never
// again fill a zip or an album folder with copies of one song.
describe('downloadAlbum — identical audio identity is saved once (debug album-zip-duplicate-songs)', () => {
	it('web: a uid that already produced an entry is skipped, not zipped again', async () => {
		const dup = mk(1, { title: 'Song2' });
		const res = await downloadAlbum([mk(1), dup, mk(3)], META);
		expect(res).toEqual({ saved: 2, total: 3 });
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(2);
		const entries = buildZipSpy.mock.calls[0][0] as zipStore.ZipEntry[];
		expect(entries.map((e) => e.name)).toEqual(['Artist - Album/Artist - Song1.m4a', 'Artist - Album/Artist - Song3.m4a']);
	});

	it('native: the duplicate uid is not downloaded a second time either', async () => {
		mocks.native = true;
		const res = await downloadAlbum([mk(1), mk(1), mk(2)], META);
		expect(res).toEqual({ saved: 2, total: 3 });
		expect(mocks.downloadTrack).toHaveBeenCalledTimes(2);
	});
});

// quick-261001-0p9: tang's 请求过于频繁 → 'rate-limited'. A rate-limited song waits for qq FIRST
// (3/6/9/12 s, 30 s cap — tang refills in ~3 s), and only then tries another non-ytmusic source
// (same tier+format first, then best — ordered inside downloadFromDonor). A 'no-audio' song skips the wait.

describe('downloadAlbum — every song goes through THE Download Conductor (openmusic-download-centre)', () => {
	it("enqueues each song once as a 'bulk' job, with no private gates and no donor walk of its own", async () => {
		await downloadAlbum([mk(1), mk(2)], META);
		expect(mocks.enqueue).toHaveBeenCalledTimes(2);
		for (const [, o] of mocks.enqueue.mock.calls) {
			expect(o).toMatchObject({ priority: 'bulk', persist: true });
			expect(o).not.toHaveProperty('stages');
			expect(o).not.toHaveProperty('save'); // the conductor forces save:false (background-only)
		}
		expect(mocks.downloadFromDonor).not.toHaveBeenCalled();
	});
});

// conv-747: the library lists the song but its file is gone. Without `replace` the downloads store answers
// 'saved' from the list alone, so the song was never fetched again (and native counted it as saved).
describe('downloadAlbum — a listed song whose file is gone', () => {
	it.each([false, true])('asks for a real fetch, and only for that song (native: %s)', async (native) => {
		mocks.native = native;
		mocks.library.downloads = [mk(1), mk(2)];
		mocks.blob.has.mockImplementation(async (uid) => uid === 'qq:1');
		mocks.blob.get.mockImplementation(async (uid) => (uid === 'qq:1' ? new Blob(['one']) : null));
		const res = await downloadAlbum([mk(1), mk(2)], META);
		expect(res).toEqual({ saved: 2, total: 2 });
		expect(mocks.enqueue.mock.calls.map(([t, o]) => [t.uid, o.replace])).toEqual([['qq:2', true]]);
	});
	it('a song the library does not list is an ordinary request', async () => {
		await downloadAlbum([mk(3)], META);
		expect(mocks.enqueue.mock.calls[0][1]).not.toHaveProperty('replace');
	});
});
