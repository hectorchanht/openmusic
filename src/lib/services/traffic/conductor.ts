// traffic/conductor.ts — the Download Conductor（指揮家）scheduler (openmusic-download-centre,
// Phase A; Hector 2026-11-20 addendum 1, sharpened by addendum 6 and the 2026-11-23 escalation).
//
// ONE queue, ONE path. Every download — a single tap, an album, a pack, heal-all, the silent player
// repair — enqueues here. The conductor alone decides WHEN a job runs, on WHICH provider and WHICH
// version, and fights the failover battle so the user's one tap never lands as a red row while an
// untried candidate remains. PURE: no runes, no DOM, no store import; the executor (what an attempt
// actually does), the ledger, the clock, the randomness and the timers are all injected, so the
// whole state machine is pinned by node tests (conductor.test.ts).
//
// Rules, each traceable to the item:
//  - SET TEMPO: global concurrency GLOBAL_CAP (3); per-provider caps live in the shared ledger
//    (bulkheads + playback reserve), so a burst spreads across sources instead of hammering one.
//  - ASSIGNMENT AT DISPATCH: when a job leaves the queue its provider+version is chosen from its
//    rung list by `ledger.rank` (health, load, anti-herd) and recorded on the job (the centre shows
//    song → source → version). A job starts with its own source's rung; its donor rungs are
//    expanded lazily — when its own provider is full/open (so a burst spreads to ≥2 sources) or
//    when a rung fails (so the ladder never runs dry early).
//  - FAILOVER LADDER with FULL-JITTER backoff (#6): a failed rung → next rung after
//    random(0, min(30 s, 1 s × 2^attempt)), parked in a separate DELAYED lane keyed by next-attempt
//    time, never in the main queue (#9). Failed only once every rung — own + expanded — is spent.
//  - SAME QUALITY FIRST (conv-757): a rung measured off the wanted tier steps aside for every rung
//    that is not, so spreading a burst over sources never costs quality while a match remains.
//  - LANE AGING (#9): a download waiting ≥ AGE_RESERVE_MS may use the playback reserve slot;
//    ≥ AGE_PROMOTE_MS it is promoted ahead of newer user jobs.
//  - PRIORITY: 'user' (a tap) runs before 'bulk' (album/pack/heal/repair).
//  - NO DUPLICATE WORK: one job per song key; a second enqueue returns the existing job.
//  - CANCEL: an in-flight attempt is aborted through its AbortSignal; the job shows 'cancelled'.

import type { Ledger } from './ledger';

export type JobState = 'queued' | 'downloading' | 'retrying' | 'done' | 'failed' | 'cancelled';
export type Priority = 'user' | 'bulk';
/** 'off-tier' = the file is there but not in the wanted quality; nothing was saved (conv-757). */
export type AttemptResult = 'saved' | 'failed' | 'no-audio' | 'rate-limited' | 'off-tier';
export type FinalResult = 'saved' | 'failed' | 'no-audio' | 'cancelled';

/** One candidate: a provider, the version (quality/format label) and an opaque executor payload. */
export interface Rung<R = unknown> {
	provider: string;
	version: string | null;
	ref: R;
	/** conv-757: measured off-tier. Set by the executor with its quality rank; taken, best first, only
	 *  once every other rung is spent, and then saved as it is. */
	offTier?: number;
}

export interface Job {
	id: number;
	key: string;
	title: string;
	artist: string;
	priority: Priority;
	state: JobState;
	/** 0..1, or null while indeterminate (resolving, no Content-Length). */
	progress: number | null;
	provider: string | null;
	version: string | null;
	attempts: number;
	enqueuedAt: number;
	nextAt: number | null;
	/** Why it failed, for the centre ('no-audio' = no source has the song). */
	reason: FinalResult | null;
}

export interface Executor<Req, R = unknown> {
	/** The job's own-source rung (its starting point), synchronous. */
	ownRung(req: Req): Rung<R>;
	/** Every OTHER candidate for the same recording (donors), best-effort; [] on any failure. */
	expand(req: Req, signal: AbortSignal): Promise<Rung<R>[]>;
	/** Run one attempt on one rung. Must honour `signal` and never throw. */
	attempt(
		req: Req,
		rung: Rung<R>,
		ctx: { signal: AbortSignal; onProgress: (f: number) => void; onVersion?: (v: string | null) => void }
	): Promise<AttemptResult>;
}

export interface Timers {
	set(fn: () => void, ms: number): unknown;
	clear(handle: unknown): void;
}

export interface ConductorOptions<Req, R> {
	ledger: Ledger;
	executor: Executor<Req, R>;
	now?: () => number;
	random?: () => number;
	timers?: Timers;
	globalCap?: number;
	/** Fired after every change. 'progress' = a whole-percent tick (the store throttles those);
	 *  'state' = a lifecycle transition (the store repaints at once, so no surface ever reads a
	 *  stale phase). */
	onChange?: (kind: 'state' | 'progress') => void;
}

/** Re-pump cadence while jobs wait on capacity that no event announces. */
export const WAKE_MS = 1_000;
/** A variant lookup that has not answered by then counts as "no more candidates". */
export const EXPAND_TIMEOUT_MS = 20_000;
export const GLOBAL_CAP = 3;
export const MAX_EXPANSIONS = 2;
export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
export const AGE_RESERVE_MS = 5 * 60_000;
export const AGE_PROMOTE_MS = 30 * 60_000;

/** Full jitter (addendum 6 #6): random(0, min(30 s, 1 s × 2^attempt)). */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
	return Math.floor(random() * Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt));
}

/** Terminal = the job will never change state again on its own. */
export const isTerminal = (s: JobState): boolean => s === 'done' || s === 'failed' || s === 'cancelled';
/** Active = the centre's monitor must be visible for it. */
export const isActive = (s: JobState): boolean => s === 'queued' || s === 'downloading' || s === 'retrying';

/**
 * THE monitor visibility rule (item step 2): completely hidden when idle; visible while any job is
 * active, and while a FAILED job is still listed — a failure surfaces in the centre only, so the
 * chip must stay until the user clears it, or the failure would be silent. Done/cancelled alone =
 * idle (hidden).
 */
export function monitorVisible(jobs: readonly Pick<Job, 'state'>[]): boolean {
	return jobs.some((j) => isActive(j.state) || j.state === 'failed');
}

interface Internal<Req, R> {
	job: Job;
	req: Req;
	rungs: Rung<R>[];
	tried: Set<string>;
	expanded: boolean;
	expanding: boolean;
	ctrl: AbortController | null;
	timer: unknown;
	resolve: (r: FinalResult) => void;
	promise: Promise<FinalResult>;
}

const rungKey = (r: Rung) => `${r.provider}|${r.version ?? ''}`;

export interface Conductor<Req> {
	enqueue(key: string, req: Req, meta: { title: string; artist: string; priority?: Priority; force?: boolean }): { job: Job; promise: Promise<FinalResult> };
	cancel(id: number): void;
	/** Drop every terminal job from the list (the centre's clear-finished action). */
	clearFinished(): void;
	jobs(): Job[];
	byKey(key: string): Job | null;
	__activeCount(): number;
}

export function createConductor<Req, R = unknown>(o: ConductorOptions<Req, R>): Conductor<Req> {
	const now = o.now ?? (() => Date.now());
	const random = o.random ?? Math.random;
	const timers: Timers = o.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
	const globalCap = o.globalCap ?? GLOBAL_CAP;
	const { ledger, executor } = o;
	const all = new Map<number, Internal<Req, R>>();
	const keyIndex = new Map<string, number>();
	let nextId = 1;
	let running = 0;
	let expansions = 0;
	let pumping = false;

	const changed = (kind: 'state' | 'progress' = 'state') => {
		try {
			o.onChange?.(kind);
		} catch {
			// a broken listener must not wedge the queue
		}
	};

	const patch = (it: Internal<Req, R>, p: Partial<Job>) => {
		it.job = { ...it.job, ...p };
	};

	const finish = (it: Internal<Req, R>, state: 'done' | 'failed' | 'cancelled', reason: FinalResult) => {
		patch(it, { state, reason, nextAt: null, progress: state === 'done' ? 1 : it.job.progress });
		it.ctrl = null;
		if (it.timer != null) timers.clear(it.timer);
		it.timer = null;
		it.resolve(reason);
		changed(); // every terminal transition notifies, whichever path reached it (pump, ladder, cancel)
	};

	/** The rungs still worth a try; the off-tier ones only when nothing else is left. */
	const untried = (it: Internal<Req, R>) => {
		const left = it.rungs.filter((r) => !it.tried.has(rungKey(r)));
		const wanted = left.filter((r) => r.offTier === undefined);
		if (wanted.length || !it.expanded) return wanted;
		const best = Math.max(...left.map((r) => r.offTier ?? 0));
		return left.filter((r) => r.offTier === best);
	};

	const expand = (it: Internal<Req, R>) => {
		if (it.expanded || it.expanding) return;
		if (expansions >= MAX_EXPANSIONS) return;
		it.expanding = true;
		expansions++;
		const ctrl = new AbortController();
		// A hung variant lookup must never hold one of the MAX_EXPANSIONS seats forever (review #6):
		// it is cut off after EXPAND_TIMEOUT_MS and counts as "no more candidates".
		let settled = false;
		const settle = (more: Rung<R>[]) => {
			if (settled) return;
			settled = true;
			timers.clear(cut);
			expansions--;
			it.expanding = false;
			it.expanded = true;
			const seen = new Set(it.rungs.map(rungKey));
			for (const r of more) if (!seen.has(rungKey(r))) it.rungs.push(r);
			changed();
			pump();
		};
		const cut = timers.set(() => {
			ctrl.abort();
			settle([]);
		}, EXPAND_TIMEOUT_MS);
		executor
			.expand(it.req, ctrl.signal)
			.catch(() => [] as Rung<R>[])
			.then(settle);
	};

	const lastReason = new Map<number, FinalResult>();

	const order = (): Internal<Req, R>[] => {
		const t = now();
		return [...all.values()]
			.filter((it) => it.job.state === 'queued')
			.sort((a, b) => {
				const pa = a.job.priority === 'user' || t - a.job.enqueuedAt >= AGE_PROMOTE_MS ? 0 : 1;
				const pb = b.job.priority === 'user' || t - b.job.enqueuedAt >= AGE_PROMOTE_MS ? 0 : 1;
				return pa - pb || a.job.id - b.job.id;
			});
	};

	const launch = (it: Internal<Req, R>, rung: Rung<R>) => {
		const slot = ledger.acquire(rung.provider, 'download');
		const ctrl = new AbortController();
		it.ctrl = ctrl;
		running++;
		patch(it, { state: 'downloading', provider: rung.provider, version: rung.version, progress: null, attempts: it.job.attempts + 1, nextAt: null });
		changed();
		let lastPct = -1;
		executor
			.attempt(it.req, rung, {
				signal: ctrl.signal,
				// A donor's exact version is only known once it is measured — record it on the job.
				onVersion: (v) => {
					if (ctrl.signal.aborted || it.job.state !== 'downloading' || !v) return;
					patch(it, { version: v });
					changed();
				},
				onProgress: (f) => {
					if (ctrl.signal.aborted || it.job.state !== 'downloading') return;
					const pct = Math.floor(Math.min(1, Math.max(0, f)) * 100);
					if (pct === lastPct) return; // whole-percent coalescing — never a per-chunk repaint
					lastPct = pct;
					patch(it, { progress: pct / 100 });
					changed('progress');
				}
			})
			.catch((): AttemptResult => 'failed')
			.then((res) => {
				running--;
				if (ctrl.signal.aborted) {
					slot.release({ ok: false, notFound: true }); // a cancel says nothing about the provider
					if (it.job.state !== 'cancelled') finish(it, 'cancelled', 'cancelled');
				} else if (res === 'saved') {
					slot.release({ ok: true });
					finish(it, 'done', 'saved');
				} else if (res === 'off-tier') {
					slot.release({ ok: false, notFound: true }); // it answered; the quality is no fault of its health
					rung.offTier ??= 0; // whatever the executor measured, this rung waits its turn
					patch(it, { state: 'queued', progress: null });
				} else {
					slot.release(res === 'no-audio' ? { ok: false, notFound: true } : { ok: false });
					it.tried.add(rungKey(rung));
					// 'no-audio' only sticks as the reason if nothing ever got further than that.
					if (res !== 'no-audio' || !lastReason.has(it.job.id)) lastReason.set(it.job.id, res === 'no-audio' ? 'no-audio' : 'failed');
					ladder(it);
				}
				changed();
				pump();
			});
	};

	const ladder = (it: Internal<Req, R>) => {
		if (untried(it).length === 0 && it.expanded) {
			finish(it, 'failed', lastReason.get(it.job.id) ?? 'failed');
			return;
		}
		if (!it.expanded) expand(it);
		const wait = backoffMs(it.job.attempts, random);
		patch(it, { state: 'retrying', nextAt: now() + wait, progress: null });
		it.timer = timers.set(() => {
			it.timer = null;
			if (it.job.state !== 'retrying') return;
			patch(it, { state: 'queued', nextAt: null });
			changed();
			pump();
		}, wait);
	};

	function pump() {
		if (pumping) return;
		pumping = true;
		try {
			for (const it of order()) {
				if (running >= globalCap) break;
				const cands = untried(it);
				if (cands.length === 0) {
					if (it.expanded) finish(it, 'failed', lastReason.get(it.job.id) ?? 'failed');
					else expand(it);
					continue;
				}
				const aged = now() - it.job.enqueuedAt >= AGE_RESERVE_MS;
				const ranked = ledger.rank(
					cands.map((r) => r.provider),
					'download'
				);
				const allOpen = ranked.every((p) => ledger.isOpen(p));
				let picked: Rung<R> | null = null;
				for (const p of ranked) {
					if (!ledger.canAdmit(p, 'download', { aged, panic: allOpen && it.expanded })) continue;
					picked = cands.find((r) => r.provider === p) ?? null;
					if (picked) break;
				}
				if (!picked) {
					// Own provider full/open → look for other sources so the burst spreads (≥2 sources).
					if (!it.expanded) expand(it);
					continue;
				}
				launch(it, picked);
			}
		} finally {
			pumping = false;
		}
		armWake();
	}

	// WAKE-UP (review #3/#7): some things that free capacity fire no conductor event — a play's slot
	// released, a breaker's open → half-open time passing, a job crossing an aging threshold, an
	// enqueue re-entering a running pump. While anything is still queued after a pump, re-pump on a
	// slow tick; the tick stops by itself once nothing is queued.
	let wake: unknown = null;
	function armWake() {
		if (wake != null) return;
		if (![...all.values()].some((it) => it.job.state === 'queued')) return;
		wake = timers.set(() => {
			wake = null;
			pump();
		}, WAKE_MS);
	}

	return {
		enqueue(key, req, meta) {
			const existing = keyIndex.get(key);
			if (existing != null) {
				const it = all.get(existing);
				// An ACTIVE job for the key is the same job (no duplicate work) — unless the caller forces
				// a fresh one (an explicit "Download from…" pick): the old attempt is cancelled first.
				// A terminal job (done/failed/cancelled) never shadows a new request: the file may be gone
				// since (review 2026-12-10 #1/#2).
				if (it && !isTerminal(it.job.state)) {
					if (!meta.force) return { job: it.job, promise: it.promise };
					it.ctrl?.abort();
					finish(it, 'cancelled', 'cancelled');
				}
				if (it) {
					all.delete(existing);
					lastReason.delete(existing);
				}
			}
			let resolve!: (r: FinalResult) => void;
			const promise = new Promise<FinalResult>((r) => (resolve = r));
			const id = nextId++;
			const own = executor.ownRung(req);
			const it: Internal<Req, R> = {
				job: {
					id,
					key,
					title: meta.title,
					artist: meta.artist,
					priority: meta.priority ?? 'user',
					state: 'queued',
					progress: null,
					provider: own.provider,
					version: own.version,
					attempts: 0,
					enqueuedAt: now(),
					nextAt: null,
					reason: null
				},
				req,
				rungs: [own],
				tried: new Set(),
				expanded: false,
				expanding: false,
				ctrl: null,
				timer: null,
				resolve,
				promise
			};
			all.set(id, it);
			keyIndex.set(key, id);
			changed();
			pump();
			return { job: it.job, promise };
		},

		cancel(id) {
			const it = all.get(id);
			if (!it || isTerminal(it.job.state)) return;
			const wasRunning = it.job.state === 'downloading';
			it.ctrl?.abort();
			finish(it, 'cancelled', 'cancelled');
			changed();
			if (!wasRunning) pump();
		},

		clearFinished() {
			for (const [id, it] of all) {
				if (!isTerminal(it.job.state)) continue;
				all.delete(id);
				lastReason.delete(id);
				if (keyIndex.get(it.job.key) === id) keyIndex.delete(it.job.key);
			}
			changed();
		},

		jobs() {
			return [...all.values()].map((it) => it.job);
		},

		byKey(key) {
			const id = keyIndex.get(key);
			return id == null ? null : (all.get(id)?.job ?? null);
		},

		__activeCount() {
			return running;
		}
	};
}
