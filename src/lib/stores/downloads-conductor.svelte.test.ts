// The downloads store is the one entry for every download in the app. These tests run the real
// store, conductor, provider ledger and action pipeline; only the byte-moving seams are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { memStorage } from '$lib/testing/mem-storage';
import { warmModuleGraph } from '$lib/testing/warm-imports';

const m = vi.hoisted(() => ({
	downloadTrack: vi.fn(),
	fetchVariants: vi.fn(),
	probeDownload: vi.fn(),
	adopt: vi.fn(),
	downloaded: new Set<string>(),
	unavailable: new Set<string>()
}));

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/services/download-track', () => ({ downloadTrack: m.downloadTrack }));
vi.mock('$lib/services/variants', async (orig) => ({
	...(await orig<typeof import('$lib/services/variants')>()),
	fetchVariants: m.fetchVariants
}));
vi.mock('$lib/services/download-probe', () => ({ probeDownload: m.probeDownload }));
vi.mock('$lib/stores/library.svelte', () => ({
	library: {
		isDownloadedForCurrentSource: (t: Track) => m.downloaded.has(t.uid),
		isUnavailable: (uid: string) => m.unavailable.has(uid)
	}
}));
vi.mock('$lib/stores/names.svelte', () => ({
	names: { dnTitle: (s: string) => s, dnArtist: (s: string) => s }
}));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: { downloadQuality: '320' } }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/stores/player.svelte', () => ({ player: { adoptDownloadedCurrent: m.adopt } }));

warmModuleGraph(() => import('./downloads.svelte'));

const song = (uid: string, over: Partial<Track> = {}): Track =>
	({ uid, id: uid, source: 'qq', title: `Song ${uid}`, artist: 'Artist', ...over }) as Track;

const STORE_KEY = 'openmusic:action-pipeline:v1';
let nav: { onLine: boolean };
let bus: EventTarget;
let mem: Map<string, string>;

/** A fresh app start: new module instances over the same localStorage. */
async function boot() {
	vi.resetModules();
	bus = new EventTarget();
	vi.stubGlobal('addEventListener', bus.addEventListener.bind(bus));
	const { downloads } = await import('./downloads.svelte');
	const { actionPipeline } = await import('./action-pipeline.svelte');
	actionPipeline.init();
	return { downloads, pipe: actionPipeline };
}

function goOnline() {
	nav.onLine = true;
	bus.dispatchEvent(new Event('online'));
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, 'random').mockReturnValue(0); // no backoff wait between rungs
	for (const f of [m.downloadTrack, m.fetchVariants, m.probeDownload, m.adopt]) f.mockReset();
	m.downloadTrack.mockResolvedValue('saved');
	m.fetchVariants.mockResolvedValue([]);
	m.downloaded.clear();
	m.unavailable.clear();
	nav = { onLine: true };
	vi.stubGlobal('navigator', nav);
	const s = memStorage();
	mem = s.mem;
	vi.stubGlobal('localStorage', s.storage);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('downloads.enqueue', () => {
	it('saves in the background, settles both queues and hands the file to the player', async () => {
		const { downloads, pipe } = await boot();
		const t = song('a');
		const p = downloads.enqueue(t, { dir: 'Album', trackNumber: '3' });
		expect(downloads.isBusy(t)).toBe(true);
		expect(downloads.visible).toBe(true);
		await expect(p).resolves.toBe('saved');
		await vi.advanceTimersByTimeAsync(0);

		const [sent, opts] = m.downloadTrack.mock.calls[0];
		expect(sent.uid).toBe('a');
		// save:false = never an <a download> click, on any platform.
		expect(opts).toMatchObject({ save: false, dir: 'Album', trackNumber: '3' });
		expect(downloads.jobFor(t)?.state).toBe('done');
		expect(downloads.visible).toBe(false);
		expect(pipe.jobs.find((j) => j.key === 'a')?.state).toBe('done');
		await vi.waitFor(() => expect(m.adopt).toHaveBeenCalledWith('a'));
	});

	it('a second tap joins the running job instead of fetching twice', async () => {
		let finish!: (r: string) => void;
		m.downloadTrack.mockReturnValue(new Promise((r) => (finish = r)));
		const { downloads } = await boot();
		const first = downloads.enqueue(song('a'));
		const second = downloads.enqueue(song('a'));
		finish('saved');
		await expect(Promise.all([first, second])).resolves.toEqual(['saved', 'saved']);
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
	});

	it('does not fetch a song that is already downloaded, unless asked to replace it', async () => {
		m.downloaded.add('a');
		const { downloads } = await boot();
		await expect(downloads.enqueue(song('a'))).resolves.toBe('saved');
		expect(m.downloadTrack).not.toHaveBeenCalled();
		await downloads.enqueue(song('a'), { replace: true });
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
	});

	it('falls over to another source, measured first, and keeps the song identity', async () => {
		const own = song('a');
		const donor = song('b', { source: 'netease', title: own.title });
		const measured = { ...donor, audioUrl: 'https://cdn.example/b.flac', qualityLabel: 'FLAC' };
		m.fetchVariants.mockResolvedValue([donor]);
		m.probeDownload.mockResolvedValue({ track: measured });
		m.downloadTrack.mockResolvedValueOnce('failed').mockResolvedValueOnce('saved');
		const { downloads } = await boot();
		const p = downloads.enqueue(own);
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(p).resolves.toBe('saved');

		const [sent, opts] = m.downloadTrack.mock.calls[1];
		expect(sent.uid).toBe('a');
		expect(opts.audioFrom).toEqual(measured);
		expect(downloads.jobFor(own)).toMatchObject({ state: 'done', provider: 'netease', version: 'FLAC' });
	});

	it('skips a donor that has no audio and reports the failure in the centre', async () => {
		m.fetchVariants.mockResolvedValue([song('b', { source: 'netease', title: 'Song a' })]);
		m.probeDownload.mockRejectedValue(new Error('offline'));
		m.downloadTrack.mockResolvedValue('failed');
		const { downloads, pipe } = await boot();
		const p = downloads.enqueue(song('a'));
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(p).resolves.toBe('failed');
		expect(m.probeDownload).toHaveBeenCalledTimes(1);
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
		expect(downloads.failedCount).toBe(1);
		expect(downloads.visible).toBe(true);
		expect(pipe.jobs.find((j) => j.key === 'a')?.state).toBe('failed');
	});

	it('a "Download from…" pick is pinned: no substitute source when it fails', async () => {
		m.downloadTrack.mockResolvedValue('failed');
		const pick = song('b', { source: 'netease' });
		const { downloads } = await boot();
		const p = downloads.enqueue(song('a'), { audioFrom: pick });
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(p).resolves.toBe('failed');
		expect(m.fetchVariants).not.toHaveBeenCalled();
		expect(m.downloadTrack.mock.calls.map((c) => c[1].audioFrom.uid)).toEqual(['b']);
	});

	it('cancel aborts the transfer; bulk callers read it as failed', async () => {
		let signal!: AbortSignal;
		m.downloadTrack.mockImplementation((_t, o) => {
			signal = o.signal;
			return new Promise(() => {});
		});
		const { downloads, pipe } = await boot();
		const p = downloads.enqueueResult(song('a'), { priority: 'bulk' });
		downloads.cancel(downloads.jobFor(song('a'))!.id);
		await expect(p).resolves.toBe('failed');
		expect(signal.aborted).toBe(true);
		expect(downloads.isBusy(song('a'))).toBe(false);
		expect(pipe.jobs.find((j) => j.key === 'a')?.state).toBe('cancelled');
	});
});

describe('what the download surfaces read', () => {
	it('repaints progress at most once per window, and ends on the newest value', async () => {
		let progress!: (f: number) => void;
		m.downloadTrack.mockImplementation((_t, o) => {
			progress = o.onProgress;
			return new Promise(() => {});
		});
		const { downloads } = await boot();
		const t = song('a');
		void downloads.enqueue(t);
		expect(downloads.progressFor(t)).toBeUndefined();
		progress(0.1);
		expect(downloads.progressFor(t)).toBe(0.1);
		progress(0.2);
		progress(0.5);
		expect(downloads.progressFor(t)).toBe(0.1);
		await vi.advanceTimersByTimeAsync(200);
		expect(downloads.progressFor(t)).toBe(0.5);
		expect(downloads.aggregate).toBe(0.5);
	});

	it('a failed job whose song has a good file reads done; a retry runs again', async () => {
		m.downloadTrack.mockResolvedValue('failed');
		const { downloads } = await boot();
		const p = downloads.enqueue(song('a'));
		await vi.advanceTimersByTimeAsync(2_000);
		await p;
		const job = downloads.jobFor(song('a'))!;
		expect(downloads.centreState(job)).toBe('failed');
		m.downloaded.add('a');
		expect(downloads.centreState(job)).toBe('done');

		m.downloadTrack.mockClear().mockResolvedValue('saved');
		downloads.retry(job);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
		expect(downloads.jobFor(song('a'))?.state).toBe('done');
	});

	it('clearFinished empties the list but keeps running jobs', async () => {
		const { downloads } = await boot();
		await downloads.enqueue(song('a'));
		m.downloadTrack.mockReturnValue(new Promise(() => {}));
		void downloads.enqueue(song('b'));
		downloads.clearFinished();
		expect(downloads.jobs.map((j) => j.key)).toEqual(['b']);
	});
});

describe('a download asked for offline', () => {
	it('is kept in storage, fetches nothing, and runs on reconnect', async () => {
		nav.onLine = false;
		const { downloads, pipe } = await boot();
		await expect(downloads.enqueue(song('a'))).resolves.toBe('cancelled');
		expect(m.downloadTrack).not.toHaveBeenCalled();
		expect(pipe.jobs[0]).toMatchObject({ key: 'a', state: 'offline-queued' });
		expect(JSON.parse(mem.get(STORE_KEY)!)[0].payload.track.uid).toBe('a');

		goOnline();
		await vi.advanceTimersByTimeAsync(0);
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
		expect(pipe.jobs[0].state).toBe('done');
		expect(JSON.parse(mem.get(STORE_KEY)!)).toEqual([]);
	});

	// KNOWN BUGS. Each body states the correct behaviour; `it.fails` turns red once the bug is
	// fixed: change it to a plain `it` then.

	// The 'download' replay handler is registered inside enqueue()'s offline branch, so after an app
	// restart nothing owns the saved request until another download is asked for offline.
	it.fails('survives an app restart: the next online start downloads it', async () => {
		nav.onLine = false;
		await (await boot()).downloads.enqueue(song('a'));
		nav.onLine = true;
		await boot();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(m.downloadTrack).toHaveBeenCalledTimes(1);
	});

	// The handler awaits enqueue(), which answers 'failed' instead of throwing; replayOffline then
	// marks the job done over the failure.
	it.fails('a replay that finds no audio is shown as failed, not done', async () => {
		m.downloadTrack.mockResolvedValue('failed');
		nav.onLine = false;
		const { downloads, pipe } = await boot();
		await downloads.enqueue(song('a'));
		goOnline();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(downloads.jobFor(song('a'))?.state).toBe('failed');
		expect(pipe.jobs.find((j) => j.key === 'a')?.state).toBe('failed');
	});
});

// Same rule as above (conv-747): enqueue() used to mirror the song into the pipeline before its
// already-downloaded early return, and nothing settled that mirror ("Working…" for ever).
it('asking for a song that is already downloaded leaves no active pipeline job', async () => {
	m.downloaded.add('a');
	const { downloads, pipe } = await boot();
	await downloads.enqueue(song('a'));
	await vi.advanceTimersByTimeAsync(10_000);
	expect(pipe.activeCount).toBe(0);
});
