import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';
import type { Track } from '$lib/sources/types';

// downloads ↔ action pipeline: the offline queue and the pipeline sheet's cancel button. The real
// conductor, downloads store and pipeline run; only the byte fetch and the neighbours are stubs.

const h = vi.hoisted(() => ({
	downloadTrack: vi.fn(),
	library: { isDownloadedForCurrentSource: vi.fn(() => false), isUnavailable: vi.fn(() => false) }
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/download-track', () => ({ downloadTrack: h.downloadTrack }));
vi.mock('$lib/services/variants', () => ({ fetchVariants: async () => [], versionsIncludingOwn: () => [] }));
vi.mock('$lib/services/download-probe', () => ({ probeDownload: async () => null }));
vi.mock('$lib/stores/library.svelte', () => ({ library: h.library }));
vi.mock('$lib/stores/names.svelte', () => ({ names: { dnTitle: (t: string) => t, dnArtist: (a: string) => a } }));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: { downloadQuality: 'hq' } }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/stores/player.svelte', () => ({ player: { adoptDownloadedCurrent: vi.fn() } }));

const { mem, storage } = memStorage();
const nav = { onLine: true };
const song = (n: number) =>
	({ uid: `qq:${n}`, source: 'qq', songid: String(n), title: `S${n}`, artist: 'A', album: '' }) as Track;

/** A cold app start: fresh stores over whatever localStorage holds. */
async function boot() {
	vi.resetModules();
	const { actionPipeline } = await import('./action-pipeline.svelte');
	const { downloads } = await import('./downloads.svelte');
	actionPipeline.init();
	return { actionPipeline, downloads };
}

beforeEach(() => {
	mem.clear();
	nav.onLine = true;
	vi.clearAllMocks();
	h.library.isDownloadedForCurrentSource.mockReturnValue(false);
	h.downloadTrack.mockResolvedValue('saved');
	vi.stubGlobal('localStorage', storage);
	vi.stubGlobal('navigator', nav);
	vi.stubGlobal('addEventListener', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe('downloads — online', () => {
	it('one song asked for twice is fetched once', async () => {
		const { downloads } = await boot();
		expect(await Promise.all([downloads.enqueue(song(1)), downloads.enqueue(song(1))])).toEqual(['saved', 'saved']);
		expect(h.downloadTrack).toHaveBeenCalledTimes(1);
		expect(h.downloadTrack.mock.calls[0][1]).toMatchObject({ save: false });
	});

	it('a song that is already downloaded is not fetched again unless asked to replace it', async () => {
		h.library.isDownloadedForCurrentSource.mockReturnValue(true);
		const { downloads } = await boot();
		expect(await downloads.enqueue(song(1))).toBe('saved');
		expect(h.downloadTrack).not.toHaveBeenCalled();
		await downloads.enqueue(song(1), { replace: true });
		expect(h.downloadTrack).toHaveBeenCalledTimes(1);
	});

	it('cancelling a running job aborts its fetch', async () => {
		let signal!: AbortSignal;
		h.downloadTrack.mockImplementation((_t, o) => {
			signal = o.signal;
			return new Promise(() => {});
		});
		const { downloads } = await boot();
		const done = downloads.enqueueResult(song(1));
		await vi.waitFor(() => expect(signal).toBeDefined());
		downloads.cancel(downloads.jobFor(song(1))!.id);
		expect(signal.aborted).toBe(true);
		expect(await done).toBe('failed'); // the bulk loops' word for a cancel
	});

	// BUG (reported, not fixed): the pipeline sheet lists each download twice, once per store, and the
	// ✕ on the pipeline's own row only relabels that row. The bytes keep coming and the song is saved.
	it.fails("the pipeline row's cancel button stops the download", async () => {
		let signal!: AbortSignal;
		h.downloadTrack.mockImplementation((_t, o) => {
			signal = o.signal;
			return new Promise(() => {});
		});
		const { actionPipeline, downloads } = await boot();
		void downloads.enqueue(song(1));
		await vi.waitFor(() => expect(signal).toBeDefined());
		actionPipeline.cancel(actionPipeline.jobs.find((j) => j.lane === 'download')!.id);
		expect(signal.aborted).toBe(true);
	});
});

describe('downloads — asked for while offline', () => {
	async function queueOffline() {
		nav.onLine = false;
		const app = await boot();
		expect(await app.downloads.enqueue(song(1))).toBe('cancelled');
		expect(h.downloadTrack).not.toHaveBeenCalled();
		return app;
	}

	it('runs once the connection is back', async () => {
		const { actionPipeline } = await queueOffline();
		nav.onLine = true;
		actionPipeline.setOnline(true);
		await vi.waitFor(() => expect(h.downloadTrack).toHaveBeenCalledTimes(1));
		expect(h.downloadTrack.mock.calls[0][0]).toMatchObject({ uid: 'qq:1' });
	});

	it('is still listed after the app is killed and reopened', async () => {
		await queueOffline();
		const { actionPipeline } = await boot();
		expect(actionPipeline.jobs).toMatchObject([{ lane: 'download', key: 'qq:1', state: 'offline-queued' }]);
	});

	// BUG (reported, not fixed): the 'download' replay handler is registered only inside the offline
	// branch of enqueue(), so after a restart nothing can run the restored job. It sits in the list
	// until the user happens to request another download while offline. (Likes register at import.)
	it.fails('is downloaded after the app is killed and reopened online', async () => {
		await queueOffline();
		nav.onLine = true;
		await boot();
		await vi.waitFor(() => expect(h.downloadTrack).toHaveBeenCalledTimes(1), { timeout: 300 });
	});
});
