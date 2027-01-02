// downloads.svelte.ts — the Download Conductor's runes face (openmusic-download-centre, Phase A).
//
// THE ONE ENTRY for every download in the app and THE ONE holder of in-flight download state.
// A tap (TrackMenu, DownloadControl), a "Download from…" pick, an album / chart pack, heal-all,
// the backup sweep and the player's silent repair all call `downloads.enqueue(...)`; nothing else
// fetches audio files. Every surface — track rows, NowPlaying, queue cards, TrackMenu, the
// download centre — reads `downloads.stateFor(track)` / `progressFor(track)` and nothing else.
//
// What it REMOVED (addendum 2 asks the fix to name them): library.downloading (+ its refcount
// map), library.downloadProgress, library.beginDownload/endDownload/setDownloadProgress, and
// DownloadControl's `localBusy` mirror — three in-flight records that the surfaces read
// separately. library.downloads stays as the persisted offline registry (which files exist) and
// library.unavailable as its file-integrity mark; both are READ only through stateFor.
//
// BACKGROUND-ONLY (Hector's 2026-11-20 ruling): every attempt runs with `save: false` — bytes go
// into the app's offline store, never through an `<a download>` click, so no platform ever shows
// a file preview, a new tab or a navigation (the iPad "Open in WhatsApp" page). Results and
// failures surface in the download centre only — no toast, no page-level error.
//
// Repaints are THROTTLED (leading + trailing, FLUSH_MS): the conductor already coalesces progress
// to whole percents, and this store copies its job list into `$state` at most ~5×/s, so a
// 1576-song bulk run never re-renders the app per chunk (2026-11-23 lag escalation).
import { browser } from '$app/environment';
import type { Track } from '$lib/sources/types';
import {
	createConductor,
	isActive,
	monitorVisible,
	type AttemptResult,
	type FinalResult,
	type Job,
	type Priority,
	type Rung
} from '$lib/services/traffic/conductor';
import { trafficLedger } from '$lib/services/traffic/shared';
import { songDownloadState, type DownloadState } from '$lib/components/download-state';
import { donorMatchesTier, donorRank, downloadTrack, type DownloadOpts, type DownloadResult } from '$lib/services/download-track';
import { fetchVariants, versionsIncludingOwn } from '$lib/services/variants';
import { probeDownload } from '$lib/services/download-probe';
import { isSameShelfSong } from '$lib/services/dedupe';
import { isNotableVersionMismatch } from '$lib/services/song-variant';
import { library } from '$lib/stores/library.svelte';
import { names } from '$lib/stores/names.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { logAction } from '$lib/stores/actionLog.svelte';
import { actionPipeline } from '$lib/stores/action-pipeline.svelte';

/** Per-call options a caller may pass (everything the old direct downloadTrack calls passed). */
export type EnqueueOpts = Pick<DownloadOpts, 'persist' | 'trackNumber' | 'albumArtist' | 'dir' | 'onSaved'> & {
	/** "Download from…" pick: THIS donor's measured audio, no ladder (the user chose the bytes). */
	audioFrom?: Track;
	/** 'user' for a tap (default), 'bulk' for album / pack / heal / repair runs. */
	priority?: Priority;
	/** Re-fetch even though the song reads 'downloaded' (repair sweep, player repair, Canon upgrade). */
	replace?: boolean;
};

interface Req {
	track: Track;
	opts: EnqueueOpts;
}

export const FLUSH_MS = 200;

const versionOf = (t: Track): string | null => t.qualityLabel ?? t.quality ?? null;

/** The real executor: what one attempt on one rung does. Exported for the wiring test. */
export const downloadExecutor = {
	ownRung(req: Req): Rung<Track | null> {
		const src = req.opts.audioFrom ?? req.track;
		return { provider: src.source, version: versionOf(src) ?? settings.downloadQuality, ref: req.opts.audioFrom ?? null };
	},
	async expand(req: Req, signal: AbortSignal): Promise<Rung<Track | null>[]> {
		// An explicit pick is pinned: the user chose THAT file, a substitute would betray the label.
		if (req.opts.audioFrom) return [];
		try {
			// conv-757: only the SAME recording may stand in (the variant list also carries Live cuts,
			// remixes and clips of the song).
			const variants = (await fetchVariants(req.track, signal)).filter(
				(v) => isSameShelfSong(v, req.track) && !isNotableVersionMismatch(v, req.track)
			);
			return versionsIncludingOwn(req.track, variants)
				.filter((v) => v.source !== req.track.source)
				.map((v) => ({ provider: v.source, version: versionOf(v), ref: v }));
		} catch {
			return [];
		}
	},
	async attempt(
		req: Req,
		rung: Rung<Track | null>,
		ctx: { signal: AbortSignal; onProgress: (f: number) => void; onVersion?: (v: string | null) => void }
	): Promise<AttemptResult> {
		const { audioFrom: _pick, priority: _p, replace: _r, ...rest } = req.opts;
		const base: DownloadOpts = { ...rest, save: false, signal: ctx.signal, onProgress: ctx.onProgress };
		if (!rung.ref) return downloadTrack(req.track, base);
		let donor = rung.ref;
		if (!req.opts.audioFrom) {
			// A donor rung carries the search row; measure it at the download tier first.
			const p = await probeDownload(rung.ref, ctx.signal).catch(() => null);
			if (!p?.track?.audioUrl) return 'no-audio';
			const file = { container: p.container ?? null, quality: p.track.quality };
			if (rung.offTier === undefined && !donorMatchesTier(file, settings.downloadQuality)) {
				rung.offTier = donorRank(file);
				return 'off-tier';
			}
			donor = p.track;
			ctx.onVersion?.(versionOf(p.track) ?? p.container ?? null);
		}
		return downloadTrack(req.track, { ...base, audioFrom: donor });
	}
};

class Downloads {
	/** The conductor's job list, copied in on a throttle. Surfaces read it one-way. */
	jobs = $state<Job[]>([]);
	/** key (track uid) → its latest job, for O(1) row reads. */
	byKey = $derived(new Map(this.jobs.map((j) => [j.key, j] as const)));
	/** THE monitor visibility rule (conductor.monitorVisible) — hidden when idle. */
	visible = $derived(monitorVisible(this.jobs));
	activeCount = $derived(this.jobs.filter((j) => isActive(j.state)).length);
	/** Jobs whose ladder is exhausted and still listed (the chip's danger count). */
	failedCount = $derived(this.jobs.filter((j) => j.state === 'failed').length);
	/** Aggregate 0..1 over active jobs for the monitor hairline; null = nothing determinate yet. */
	aggregate = $derived.by(() => {
		const act = this.jobs.filter((j) => isActive(j.state));
		if (!act.some((j) => j.progress != null)) return null;
		return act.reduce((a, j) => a + (j.progress ?? 0), 0) / act.length;
	});
	/** The centre sheet's open flag (UI flag on the store, the sleepTimer.sheetOpen idiom). */
	centreOpen = $state(false);

	// Plain fields — internal throttle bookkeeping nothing renders (house convention).
	private flushTimer: ReturnType<typeof setTimeout> | null = null;
	/** key → the Track a job was enqueued for (the centre's retry + its per-song state read). */
	private trackOf = new Map<string, Track>();
	private dirty = false;

	private conductor = createConductor<Req, Track | null>({
		ledger: trafficLedger,
		executor: downloadExecutor,
		onChange: (kind) => (kind === 'state' ? this.flushNow() : this.schedule())
	});

	/** Lifecycle transitions repaint immediately (cheap: a handful per job). */
	private flushNow() {
		this.flush();
	}

	private schedule() {
		if (this.flushTimer) {
			this.dirty = true;
			return;
		}
		this.flush();
		this.flushTimer = setTimeout(() => {
			this.flushTimer = null;
			if (this.dirty) this.schedule();
		}, FLUSH_MS);
	}

	private flush() {
		this.dirty = false;
		this.jobs = this.conductor.jobs();
	}

	/** The job for exactly this track (identity uid), or null. */
	jobFor(track: Pick<Track, 'uid'> | null | undefined): Job | null {
		if (!track?.uid) return null;
		return this.byKey.get(track.uid) ?? null;
	}

	/** THE one download-state read for any surface (songDownloadState). */
	stateFor(track: Track | null | undefined): DownloadState {
		if (!track?.uid) return 'idle';
		return songDownloadState({
			job: this.jobFor(track)?.state ?? null,
			downloaded: library.isDownloadedForCurrentSource(track),
			unavailable: library.isUnavailable(track.uid)
		});
	}

	/**
	 * The centre's state for one job — the SAME rule as every other surface (addendum 2): an active
	 * job shows its own phase; a finished one shows what the song IS now, so a failed attempt whose
	 * song has a good file anyway (healed by a twin / a later job) reads 'done', never a stale red.
	 */
	centreState(job: Job): Job['state'] {
		if (isActive(job.state)) return job.state;
		const st = this.stateFor(this.trackOf.get(job.key) ?? null);
		if (st === 'downloaded') return 'done';
		if (st === 'unavailable') return 'failed';
		return job.state;
	}

	/** Re-run a failed / cancelled job from the centre (a fresh job, full ladder). */
	retry(job: Job) {
		const tr = this.trackOf.get(job.key);
		if (tr && !isActive(job.state)) void this.enqueue(tr, { replace: true });
	}

	/** 0..1 while bytes flow; undefined = indeterminate or not in flight. */
	progressFor(track: Pick<Track, 'uid'> | null | undefined): number | undefined {
		const j = this.jobFor(track);
		return j && j.state === 'downloading' && j.progress != null ? j.progress : undefined;
	}

	isBusy(track: Pick<Track, 'uid'> | null | undefined): boolean {
		const j = this.jobFor(track);
		return !!j && isActive(j.state);
	}

	/**
	 * Hand a song to the conductor. Disable-don't-warn: an already-downloaded song (current source)
	 * or one already queued/in flight never gets a second job — the existing job's promise comes
	 * back. Never throws, never navigates, never toasts.
	 */
	enqueue(track: Track, o: EnqueueOpts = {}): Promise<FinalResult> {
		if (!browser || !track?.uid) return Promise.resolve('no-audio');
		// quick-261214-offline: a download requested offline queues visibly in the
		// pipeline (persisted, deduped) and replays into the conductor on reconnect —
		// never a doomed fetch, never silent loss.
		if (typeof navigator !== 'undefined' && navigator.onLine === false && !o.audioFrom) {
			actionPipeline.mirrorDownload(track.uid, names.dnTitle(track.title, track.artist), names.dnArtist(track.artist), {
				track: JSON.parse(JSON.stringify(track)) as Record<string, unknown>
			});
			actionPipeline.registerReplay('download', async (job) => {
				const saved = job.payload?.track as unknown as Track | undefined;
				if (saved?.uid) await this.enqueue(saved, { replace: true });
			});
			return Promise.resolve('cancelled');
		}
		// Before the mirror: a song that needs no job must not leave one that nothing settles.
		if (!o.audioFrom && !o.replace && this.stateFor(track) === 'downloaded') return Promise.resolve('saved');
		actionPipeline.mirrorDownload(track.uid, names.dnTitle(track.title, track.artist), names.dnArtist(track.artist));
		// An explicit "Download from…" pick REPLACES an in-flight job for the song (force); any other
		// request for a busy song joins the existing job and must not swap its track record.
		const force = !!o.audioFrom;
		if (force || !this.isBusy(track)) this.trackOf.set(track.uid, track);
		const { promise } = this.conductor.enqueue(
			track.uid,
			{ track, opts: o },
			{
				title: names.dnTitle(track.title, track.artist),
				artist: names.dnArtist(track.artist),
				priority: o.priority ?? 'user',
				force
			}
		);
		logAction('download.enqueue', { uid: track.uid, priority: o.priority ?? 'user', pick: !!o.audioFrom });
		void promise.then((r) => {
			actionPipeline.settleDownload(track.uid, r === 'saved', r === 'cancelled');
			logAction('download.result', { uid: track.uid, result: r });
			// quick-261020-hqswitch: the PLAYING song saved at a higher tier hot-swaps to the file.
			// adoptDownloadedCurrent checks uid + tier itself; dynamic import keeps player ↔ store acyclic.
			if (r === 'saved') void import('$lib/stores/player.svelte').then((m) => m.player.adoptDownloadedCurrent(track.uid));
		});
		return promise;
	}

	/**
	 * enqueue, answered in the legacy DownloadResult vocabulary for the sequential bulk loops
	 * (sweepMissing: heal-all, the backup re-download, the Canon upgrade). A cancel reads 'failed'.
	 */
	async enqueueResult(track: Track, o: EnqueueOpts = {}): Promise<DownloadResult> {
		const r = await this.enqueue(track, o);
		return r === 'cancelled' ? 'failed' : r;
	}

	cancel(id: number) {
		this.conductor.cancel(id);
	}

	clearFinished() {
		this.conductor.clearFinished();
		const live = new Set(this.conductor.jobs().map((j) => j.key));
		for (const k of this.trackOf.keys()) if (!live.has(k)) this.trackOf.delete(k);
	}
}

export const downloads = new Downloads();
