// action-pipeline — THE centralized, user-visible action pipeline (quick-261214-pipe,
// Hector 2026-12-14: "people click and the song takes time to load then they click
// another, have to abort and pipeline the whole play/download/like/etc actions" +
// offline-first: actions taken offline queue, persist, and replay on reconnect).
//
// Lanes:
//  - PLAY: latest-intent-wins. beginPlay() aborts the previous play's AbortController
//    (threaded into ensureTrackDetails/resolveStub by the player) and marks its job
//    cancelled — superseded taps never toast, never start audio late. The player's
//    playGen guard stays as second line of defence.
//  - DOWNLOAD: the existing Download Conductor (traffic/conductor.ts) IS the queue —
//    FIFO-with-priority, dedupe, cancel, per-job %. This store does not duplicate it;
//    the pipeline sheet reads downloads.jobs alongside pipeline jobs, and
//    downloads.enqueue mirrors a job here so one pill shows everything. Play
//    preemption of downloads already exists via the shared provider ledger's
//    playback reserve slot.
//  - LIKE: optimistic local truth applies instantly in library.toggleLike; the
//    pipeline coalesces toggle-spam per song to ONE final-state write (debounced),
//    persisted when offline and replayed once on reconnect.
//  - ETC: play-next/add-to-queue/playlist/retag-style mutations run through
//    enqueue() — serial FIFO, dedupe by key, offline-persistable when the caller
//    supplies a serializable payload + a registered replay handler.
//
// Persistence: offline-queued jobs (like final states, download requests, etc
// payloads) survive app kill in localStorage and replay on init + reconnect.
// This store imports nothing from player/library/downloads (no cycles); hosts
// register replay handlers and call the lane entry points at their choke points.
import { browser } from '$app/environment';
import { logAction } from '$lib/stores/actionLog.svelte';

export type PipelineLane = 'play' | 'download' | 'like' | 'etc';
export type PipelineState =
	| 'queued'
	| 'active'
	| 'offline-queued'
	| 'done'
	| 'failed'
	| 'cancelled';

export interface PipelineJob {
	id: number;
	lane: PipelineLane;
	kind: string;
	key: string;
	title: string;
	artist: string;
	state: PipelineState;
	progress: number | null;
	createdAt: number;
	/** Serializable payload for offline replay (etc/download/like lanes). */
	payload?: Record<string, unknown>;
}

const STORE_KEY = 'openmusic:action-pipeline:v1';
const LIKE_DEBOUNCE_MS = 350;
const DONE_LINGER_MS = 4000;
const MAX_JOBS = 60;

type ReplayHandler = (job: PipelineJob) => Promise<void>;

class ActionPipeline {
	jobs = $state<PipelineJob[]>([]);
	sheetOpen = $state(false);
	/** True while a play intent is resolving — the pill + tapped row read this. */
	playPendingKey = $state<string | null>(null);

	private seq = 0;
	private playController: AbortController | null = null;
	private playJobId: number | null = null;
	private likeTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private likeWriters = new Map<string, () => Promise<void> | void>();
	private etcQueue: Array<() => Promise<void>> = [];
	private etcRunning = false;
	private replayHandlers = new Map<string, ReplayHandler>();
	private doneTimers = new Map<number, ReturnType<typeof setTimeout>>();
	private online = true; // init() syncs from navigator.onLine; default-true so pre-init writes run (quick-261214-pipe)
	private initialized = false;

	activeCount = $derived(
		this.jobs.filter((j) => j.state === 'active' || j.state === 'queued' || j.state === 'offline-queued')
			.length
	);
	failedCount = $derived(this.jobs.filter((j) => j.state === 'failed').length);
	visible = $derived(this.activeCount > 0 || this.failedCount > 0 || this.jobs.some((j) => j.state === 'done'));
	headline = $derived(
		this.jobs.find((j) => j.state === 'active') ??
			this.jobs.find((j) => j.state === 'offline-queued' || j.state === 'queued') ??
			this.jobs.find((j) => j.state === 'failed') ??
			null
	);

	/** Boot: restore persisted offline jobs, watch connectivity, replay when online. */
	init() {
		if (!browser || this.initialized) return;
		this.initialized = true;
		this.online = navigator.onLine;
		try {
			const raw = localStorage.getItem(STORE_KEY);
			if (raw) {
				const saved = JSON.parse(raw) as PipelineJob[];
				if (Array.isArray(saved)) {
					this.jobs = saved
						.filter((j) => j && typeof j.key === 'string')
						.map((j) => ({ ...j, state: 'offline-queued' as PipelineState }));
					this.seq = Math.max(0, ...this.jobs.map((j) => j.id));
				}
			}
		} catch {
			/* corrupt store — start clean, never block boot */
		}
		addEventListener('online', () => this.setOnline(true));
		addEventListener('offline', () => this.setOnline(false));
		if (this.online) void this.replayOffline();
	}

	setOnline(on: boolean) {
		const was = this.online;
		this.online = on;
		if (on && !was) void this.replayOffline();
		if (!on) {
			// Mid-load connectivity loss: abort the in-flight play resolve cleanly so
			// the player falls into its offline path instead of spinning on a dead fetch.
			this.playController?.abort();
		}
	}
	isOnline() {
		return this.online;
	}

	registerReplay(kind: string, handler: ReplayHandler) {
		this.replayHandlers.set(kind, handler);
		if (this.online) void this.replayOffline();
	}

	private persist() {
		if (!browser) return;
		try {
			const keep = this.jobs.filter((j) => j.state === 'offline-queued' && j.payload);
			localStorage.setItem(STORE_KEY, JSON.stringify(keep));
		} catch {
			/* quota — in-memory queue still replays this session */
		}
	}

	private upsert(job: PipelineJob) {
		const i = this.jobs.findIndex((j) => j.id === job.id);
		this.jobs = i >= 0 ? this.jobs.map((j) => (j.id === job.id ? job : j)) : [job, ...this.jobs].slice(0, MAX_JOBS);
		this.persist();
	}
	private patch(id: number, p: Partial<PipelineJob>) {
		const j = this.jobs.find((x) => x.id === id);
		if (!j) return;
		this.upsert({ ...j, ...p });
		if (p.state === 'done') {
			const old = this.doneTimers.get(id);
			if (old) clearTimeout(old);
			this.doneTimers.set(
				id,
				setTimeout(() => {
					this.jobs = this.jobs.filter((x) => x.id !== id || x.state !== 'done');
				}, DONE_LINGER_MS)
			);
		}
	}

	// --- PLAY lane: latest intent wins, previous truly aborted -------------------
	beginPlay(key: string, title: string, artist = ''): { signal: AbortSignal; jobId: number } {
		if (this.playController && this.playJobId !== null) {
			this.playController.abort();
			this.patch(this.playJobId, { state: 'cancelled', progress: null });
			logAction('pipeline.play.superseded', { key });
		}
		const controller = new AbortController();
		this.playController = controller;
		const job: PipelineJob = {
			id: ++this.seq,
			lane: 'play',
			kind: 'play',
			key,
			title,
			artist,
			state: 'active',
			progress: null,
			createdAt: Date.now()
		};
		this.playJobId = job.id;
		this.playPendingKey = key;
		this.upsert(job);
		return { signal: controller.signal, jobId: job.id };
	}
	/** Current play signal for resolve paths that start after beginPlay. */
	playSignal(): AbortSignal | undefined {
		return this.playController?.signal;
	}
	finishPlay(jobId: number, ok: boolean) {
		if (this.playJobId === jobId) {
			this.playJobId = null;
			this.playPendingKey = null;
			this.playController = null;
		}
		const j = this.jobs.find((x) => x.id === jobId);
		if (j && j.state === 'active') this.patch(jobId, { state: ok ? 'done' : 'failed' });
	}
	/** A play that settled without beginPlay bookkeeping (auto-advance etc.) clears pending. */
	clearPlayPending(key?: string) {
		if (!key || this.playPendingKey === key) this.playPendingKey = null;
	}

	// --- DOWNLOAD lane mirror (conductor owns execution) -------------------------
	mirrorDownload(key: string, title: string, artist: string, payload?: Record<string, unknown>) {
		const existing = this.jobs.find(
			(j) => j.lane === 'download' && j.key === key && (j.state === 'active' || j.state === 'queued' || j.state === 'offline-queued')
		);
		if (existing) return existing.id;
		const job: PipelineJob = {
			id: ++this.seq,
			lane: 'download',
			kind: 'download',
			key,
			title,
			artist,
			state: this.online ? 'active' : 'offline-queued',
			progress: null,
			createdAt: Date.now(),
			payload
		};
		this.upsert(job);
		return job.id;
	}
	settleDownload(key: string, ok: boolean, cancelled = false) {
		const j = this.jobs.find((x) => x.lane === 'download' && x.key === key && x.state !== 'done');
		if (j) this.patch(j.id, { state: cancelled ? 'cancelled' : ok ? 'done' : 'failed', progress: ok ? 1 : null });
	}

	// --- LIKE lane: coalesce toggle-spam to one final write ----------------------
	scheduleLike(
		key: string,
		title: string,
		artist: string,
		finalLiked: boolean,
		write: () => Promise<void> | void,
		payload?: Record<string, unknown>
	) {
		this.likeWriters.set(key, write);
		const existing = this.jobs.find(
			(j) => j.lane === 'like' && j.key === key && j.state !== 'done' && j.state !== 'failed'
		);
		const job: PipelineJob = existing
			? { ...existing, state: this.online ? 'queued' : 'offline-queued', payload: { ...payload, liked: finalLiked } }
			: {
					id: ++this.seq,
					lane: 'like',
					kind: 'like',
					key,
					title,
					artist,
					state: this.online ? 'queued' : 'offline-queued',
					progress: null,
					createdAt: Date.now(),
					payload: { ...payload, liked: finalLiked }
				};
		this.upsert(job);
		const old = this.likeTimers.get(key);
		if (old) clearTimeout(old);
		if (!this.online) return; // persisted; replayOffline runs the writer/handler once
		this.likeTimers.set(
			key,
			setTimeout(() => void this.flushLike(key, job.id), LIKE_DEBOUNCE_MS)
		);
	}
	async flushLike(key: string, jobId?: number) {
		const write = this.likeWriters.get(key);
		const job = this.jobs.find((j) => j.lane === 'like' && j.key === key && j.state !== 'done');
		const id = jobId ?? job?.id;
		if (!write || id === undefined) return;
		this.patch(id, { state: 'active' });
		try {
			await write();
			this.patch(id, { state: 'done' });
		} catch {
			this.patch(id, { state: 'failed' });
		} finally {
			this.likeWriters.delete(key);
			this.likeTimers.delete(key);
		}
	}

	// --- ETC lane: serial FIFO mutations -----------------------------------------
	enqueue(
		kind: string,
		key: string,
		title: string,
		run: () => Promise<void>,
		opts: { artist?: string; payload?: Record<string, unknown>; dedupe?: boolean } = {}
	): Promise<void> {
		if (opts.dedupe) {
			const existing = this.jobs.find(
				(j) => j.kind === kind && j.key === key && (j.state === 'queued' || j.state === 'active' || j.state === 'offline-queued')
			);
			if (existing) return Promise.resolve();
		}
		const job: PipelineJob = {
			id: ++this.seq,
			lane: 'etc',
			kind,
			key,
			title,
			artist: opts.artist ?? '',
			state: this.online ? 'queued' : 'offline-queued',
			progress: null,
			createdAt: Date.now(),
			payload: opts.payload
		};
		this.upsert(job);
		if (!this.online && opts.payload) return Promise.resolve(); // replayed on reconnect
		return new Promise<void>((resolve) => {
			this.etcQueue.push(async () => {
				this.patch(job.id, { state: 'active' });
				try {
					await run();
					this.patch(job.id, { state: 'done' });
				} catch {
					this.patch(job.id, { state: 'failed' });
				}
				resolve();
			});
			void this.pumpEtc();
		});
	}
	private async pumpEtc() {
		if (this.etcRunning) return;
		this.etcRunning = true;
		try {
			let next: (() => Promise<void>) | undefined;
			while ((next = this.etcQueue.shift())) await next();
		} finally {
			this.etcRunning = false;
		}
	}

	/** Mirror an externally-owned queue (retag) as one visible job. */
	trackExternal(kind: string, key: string, title: string, state: PipelineState, progress: number | null = null) {
		const existing = this.jobs.find((j) => j.kind === kind && j.key === key && j.state !== 'done');
		if (existing) this.patch(existing.id, { state, progress, title });
		else
			this.upsert({
				id: ++this.seq,
				lane: 'etc',
				kind,
				key,
				title,
				artist: '',
				state,
				progress,
				createdAt: Date.now()
			});
	}

	// --- Offline replay ------------------------------------------------------------
	async replayOffline() {
		if (!this.online) return;
		for (const job of [...this.jobs].filter((j) => j.state === 'offline-queued')) {
			const handler = this.replayHandlers.get(job.kind);
			const likeWrite = job.lane === 'like' ? this.likeWriters.get(job.key) : undefined;
			if (!handler && !likeWrite) continue; // stays queued until its host registers
			this.patch(job.id, { state: 'active' });
			try {
				if (likeWrite) await likeWrite();
				else await handler!(job);
				this.patch(job.id, { state: 'done' });
				if (job.lane === 'like') this.likeWriters.delete(job.key);
			} catch {
				this.patch(job.id, { state: 'failed' }); // visible, retryable — never silent loss
			}
		}
		this.persist();
	}

	cancel(id: number) {
		const j = this.jobs.find((x) => x.id === id);
		if (!j) return;
		if (j.lane === 'play' && this.playJobId === id) {
			this.playController?.abort();
			this.playJobId = null;
			this.playPendingKey = null;
		}
		const timer = this.likeTimers.get(j.key);
		if (timer) clearTimeout(timer);
		this.patch(id, { state: 'cancelled', progress: null });
	}
	retry(id: number) {
		const j = this.jobs.find((x) => x.id === id);
		if (!j || j.state !== 'failed') return;
		this.patch(id, { state: 'offline-queued' });
		void this.replayOffline();
	}
	clearFinished() {
		this.jobs = this.jobs.filter(
			(j) => j.state === 'active' || j.state === 'queued' || j.state === 'offline-queued'
		);
		this.persist();
	}
	/** Test seam. */
	resetForTest() {
		this.jobs = [];
		this.playController = null;
		this.playJobId = null;
		this.playPendingKey = null;
		this.likeTimers.forEach(clearTimeout);
		this.likeTimers.clear();
		this.likeWriters.clear();
		this.etcQueue = [];
		this.online = true;
	}
}

export const actionPipeline = new ActionPipeline();
export { ActionPipeline };
