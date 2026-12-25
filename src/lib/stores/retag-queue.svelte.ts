// retag-queue — the PERSISTENT background retag queue.
//
// WHY THIS EXISTS. `retagDownloads` was a foreground loop: the user tapped, confirmed, and waited
// on the settings page while every file was rewritten. Background the tab (or close it) and the
// job died mid-list with no resume. Hector (2026-10-06) authorised the change: the tap+confirm
// opt-in STAYS, but after that the job persists and runs in the background — resuming on every app
// start until the queue is empty ("run till end on start").
//
// DESIGN
// - The queue is a plain array of RetagEntry persisted to localStorage
//   (`openmusic:retag-queue:v1`). The entries are a point-in-time snapshot built by the caller —
//   lyrics included (`getPinnedLyrics(uid) ?? d.lrc`), so the background pass writes lyrics to the
//   offline files exactly like the foreground one did.
// - `enqueue(entries)` REPLACES the queue with a fresh snapshot and starts the runner. The settings
//   page is the only caller.
// - `resume()` is the app-boot hook ((app)/+layout.svelte onMount). It picks up whatever a previous
//   session left behind. No-op when the queue is empty or a run is already in flight.
// - The runner is SEQUENTIAL via `retagOne` — the per-file isolation (36-D-19) and verify-before-
//   write live there, untouched. Each entry's outcome is terminal: it is dropped from the persisted
//   queue BEFORE the progress counter moves, so a crash between the two can never re-tag it.
// - Between files the loop yields via `setTimeout(0)` — that is the "background" part on the web:
//   the UI thread breathes, the user keeps using the app, and a backgrounded tab keeps grinding
//   (throttled) instead of dying. A killed tab resumes on the next start.
// - GENERATION GUARD (the house idiom, cf. device-import): `enqueue`/`cancel` bump `gen`; the pump
//   bails at the next checkpoint when superseded, and the `finally` restarts the pump for the newer
//   gen — so overlapping pumps are impossible.
//
// quick-261020-rtg — THE CONSENT GATE. `resume()` used to pump leftover entries — including
// imported `device:` files — with NO batch write-consent: the batch ask only lived in the Settings
// tap flow. After an APK update (app restart) with a non-empty persisted queue, every remaining
// device file fell through to `writeInPlace`'s per-file consent rung: one system "Allow OpenMusic
// to modify this audio file?" dialog PER FILE (531 of them), with no way to stop. The pump now
// gates on `requestDeviceWriteConsent` at EVERY start (enqueue + boot-resume + manual resume),
// and a mid-run `'denied'` pauses the queue and re-batches ONCE instead of marching on to the
// next file's dialog. A denied batch drops the device entries (counted in the report's
// `denied-batch` bucket) and the rest of the queue still runs — never a per-file fallthrough.
//
// quick-261020-rtg — PAUSE. `phase` is now `'idle' | 'running' | 'paused'`. `pause()` stops after
// the current file and KEEPS the persisted queue (unlike `cancel()`, which wipes it); `resume()`
// continues from where it left off, re-running the consent gate because the grant may have lapsed
// while paused. The mid-run `'denied'` branch also parks in `'paused'` while it re-asks —
// `pausedByUser` (not `phase`) is what tells the pump's `finally` whether a superseding gen should
// restart, so the re-ask park can never swallow a real supersede.
//
// conv-663 — STOP AND RESUME LOSE NOTHING. The persisted record is `{ entries, total, tagged,
// skipped, paused }`, written in ONE setItem, so the files left and the counts can never disagree
// after a kill (an older build's bare array still loads). Three rules follow:
//  - The file in hand when the user stops is FINISHED, so its outcome is settled (dropped +
//    counted) even though the pump then bails. It used to bail first and re-process that file.
//    Only a new batch or a cancel (`run` replaced) makes the pump walk away from its result.
//  - A resumed run reports the WHOLE run: counts carry over a pause, a kill and an app restart.
//  - A run the user stopped stays stopped over a restart: the boot hook restores it as 'paused'.
//    A run that was killed while running still resumes by itself (Hector, 2026-10-06).
// A kill after the bytes landed but before the settle re-opens that one file; retagOne's
// already-tagged compare (conv-665) makes that a read, never a second write.
//
// REACTIVE CONTRACT. `phase`/`done`/`total`/`lastReport` are the UI surface (the downloads page
// renders progress from here, surviving navigation). Everything else is plain fields. This store
// emits no localized text — the page maps `lastReport` through `t()`.

import { browser } from '$app/environment';
import { retagOne, type RetagEntry, type RetagReport } from '$lib/services/retag';
import { isDeviceUid } from '$lib/services/device-track';
import { gateRetagEntries } from '$lib/services/retag-gate';
import { requestDeviceWriteConsent } from '$lib/services/media-store';
import { actionPipeline } from '$lib/stores/action-pipeline.svelte';

const QUEUE_KEY = 'openmusic:retag-queue:v1';

export type RetagPhase = 'idle' | 'running' | 'paused';

/** One batch, from enqueue to report. `entries` is what is left; the counts cover the whole run. */
interface RetagRun extends RetagReport {
	entries: RetagEntry[];
	paused?: boolean;
}

const newRun = (entries: RetagEntry[]): RetagRun => ({ entries, total: entries.length, tagged: 0, skipped: {} });

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

function loadPersisted(): RetagRun | null {
	if (!browser) return null;
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? 'null');
		const raw: unknown = Array.isArray(saved) ? saved : (saved as RetagRun | null)?.entries;
		if (!Array.isArray(raw)) return null;
		const entries = raw.filter(
			(e): e is RetagEntry => !!e && typeof (e as RetagEntry).uid === 'string' && !!(e as RetagEntry).uid
		);
		if (entries.length === 0) return null;
		const run = newRun(entries);
		if (Array.isArray(saved)) return run; // pre-conv-663 shape: entries only
		const { total, tagged, skipped, paused } = saved as RetagRun;
		run.paused = paused === true;
		// Counts that cannot be right are dropped, never shown; the files left are what matters.
		if (!isCount(total) || !isCount(tagged) || total < entries.length + tagged) return run;
		run.total = total;
		run.tagged = tagged;
		for (const [k, n] of Object.entries(skipped ?? {}))
			if (isCount(n)) run.skipped[k as keyof RetagReport['skipped']] = n;
		return run;
	} catch {
		return null;
	}
}

function persist(run: RetagRun): void {
	if (!browser) return;
	try {
		localStorage.setItem(QUEUE_KEY, run.entries.length > 0 ? JSON.stringify(run) : '[]');
	} catch {
		// Quota or private mode — the in-memory queue still completes this session; the next
		// start simply has nothing to resume.
	}
}

class RetagQueue {
	phase = $state<RetagPhase>('idle');
	done = $state(0);
	total = $state(0);
	lastReport = $state<RetagReport | null>(null);

	/** Plain fields — the UI never reads these reactively (house convention). */
	private gen = 0;
	/** The current batch. A NEW object per batch: identity is how a pump knows its result still counts. */
	private run: RetagRun = newRun([]);
	private pumping = false;
	/**
	 * quick-261020-rtg: set by pause(), cleared by resume()/enqueue()/cancel(). The pump's
	 * `finally` restarts a superseding gen — but NEVER a user pause. (Checked instead of `phase`
	 * because the mid-run 'denied' branch also parks in 'paused' while it re-asks, and that park
	 * must not swallow a supersede.)
	 */
	private pausedByUser = false;
	/**
	 * quick-261020-rtg: a batch consent dialog is showing. Defense-in-depth against two
	 * concurrent batch asks; a second asker stands down (its device entries are dropped, never
	 * written unconsented) rather than stacking a second system dialog.
	 */
	private consentInFlight = false;
	/**
	 * quick-261020-rtg: set by enqueue({ consentBypass: true }), consumed once at pump start.
	 * The Settings page passes it after its OWN up-front batch ask, so the queue doesn't pop a
	 * second dialog for the same files. Boot-resume and manual resume NEVER bypass.
	 */
	private consentBypassOnce = false;

	/**
	 * Opt-in entry point. Replaces the queue with a fresh snapshot (built by the caller — titles
	 * already display-translated, lyrics already resolved) and starts the background runner.
	 *
	 * quick-261020-rtg: `opts.consentBypass` is for the Settings page ONLY — it already ran the
	 * batch ask up front (and dropped the device files on deny), so the pump's gate would pop a
	 * second dialog for nothing. Every other path goes through the gate.
	 */
	enqueue(entries: RetagEntry[], opts?: { consentBypass?: boolean }): void {
		const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.uid);
		this.gen++;
		this.run = newRun([...list]);
		this.pausedByUser = false;
		this.save();
		this.lastReport = null;
		this.consentBypassOnce = opts?.consentBypass === true;
		actionPipeline.trackExternal('retag', 'retag', `Retag ${list.length}`, list.length ? 'active' : 'done', 0);
		this.phase = list.length > 0 ? 'running' : 'idle';
		if (list.length > 0) void this.pump();
	}

	/**
	 * App-boot hook: resume whatever a previous session left behind. ALSO the user-resume path
	 * from a manual pause (phase 'paused'): the pending list is already in memory and persisted,
	 * so it just re-arms the pump. No-op when idle-with-nothing or already running.
	 */
	resume(): void {
		if (!browser || this.phase === 'running') return;
		if (this.phase === 'paused') {
			// quick-261020-rtg: manual resume. The grant may have lapsed while paused, so the
			// pump re-runs the consent gate (no bypass here) rather than assuming the old one.
			// Progress (done/total) is kept — this continues the same job, not a new one.
			this.pausedByUser = false;
			this.save();
			this.gen++;
			// Set here, not only in pump(): the old pump may still hold a file, and a second stop
			// tapped meanwhile must not be ignored as "not running".
			this.phase = 'running';
			void this.pump();
			return;
		}
		const saved = loadPersisted();
		if (!saved) return;
		this.gen++;
		this.run = saved;
		this.pausedByUser = saved.paused === true;
		this.publish();
		this.lastReport = null;
		if (this.pausedByUser) {
			this.phase = 'paused'; // the user stopped it; only the user starts it again
			return;
		}
		void this.pump();
	}

	/**
	 * quick-261020-rtg: stop after the current file, which is still finished and counted. The
	 * persisted queue is KEPT (unlike cancel) — resume() continues where this left off, also after
	 * an app restart. Bumps gen so the in-flight pump bails
	 * at its next checkpoint; the pump's `finally` does NOT restart it (pausedByUser).
	 */
	pause(): void {
		if (this.phase !== 'running') return;
		this.pausedByUser = true;
		this.save();
		this.gen++;
		this.phase = 'paused';
	}

	cancel(): void {
		this.gen++;
		this.run = newRun([]);
		this.pausedByUser = false;
		this.save();
		this.phase = 'idle';
	}

	/** Persist the run, then move the counters the UI reads (a crash between can never re-tag). */
	private save(): void {
		this.run.paused = this.pausedByUser;
		persist(this.run);
		this.publish();
	}

	private publish(): void {
		this.total = this.run.total;
		this.done = this.run.total - this.run.entries.length;
	}

	private skip(run: RetagRun, bucket: keyof RetagReport['skipped'], n = 1): void {
		if (n > 0) run.skipped[bucket] = (run.skipped[bucket] ?? 0) + n;
	}

	/** A denied batch: drop every device entry left, out of the total and into `denied-batch`. */
	private dropDeviceEntries(run: RetagRun): void {
		const kept = run.entries.filter((e) => !isDeviceUid(e.uid));
		const dropped = run.entries.length - kept.length;
		run.entries = kept;
		run.total -= dropped;
		this.skip(run, 'denied-batch', dropped);
		this.save();
	}

	/**
	 * quick-261020-rtg: the ONE batch-consent entry point. Serialized by consentInFlight; a
	 * superseding gen while the dialog is up discards the answer (the newer pump re-gates).
	 */
	private async askConsent(uids: string[], myGen: number): Promise<boolean> {
		if (this.consentInFlight) return false;
		this.consentInFlight = true;
		try {
			if (myGen !== this.gen) return false;
			return await requestDeviceWriteConsent(uids);
		} finally {
			this.consentInFlight = false;
		}
	}

	private async pump(): Promise<void> {
		if (this.pumping) return;
		this.pumping = true;
		const myGen = this.gen;
		const run = this.run;
		this.phase = 'running';
		try {
			// conv-523 METADATA GATE (Dawn-App-Playbook §F "Retag only with real metadata"). Runs
			// FIRST at every pump start — enqueue, boot-resume, manual resume — so whatever built the
			// list (or an older app version's persisted queue), a row with no metadata source record
			// never reaches retagOne. Dropped rows are counted in `no-metadata`, never guessed. It
			// sits before the consent gate so a no-source device file never earns a system dialog.
			const gated = gateRetagEntries(run.entries);
			if (gated.noMetadata.length > 0) {
				run.entries = gated.eligible;
				this.skip(run, 'no-metadata', gated.noMetadata.length);
				this.save();
			}
			// quick-261020-rtg: CONSENT GATE. Runs at EVERY pump start — enqueue, boot-resume
			// and manual resume alike. Before this gate, resume() pumped leftover device entries
			// with no batch grant and each one hit writeInPlace's per-file consent rung: one
			// system dialog PER FILE (531 after an APK update), unstoppable. A denied batch
			// drops the device entries (counted in `denied-batch`) and the REST of the queue
			// still runs — "skip the device files", never "ask per file".
			const bypass = this.consentBypassOnce;
			this.consentBypassOnce = false;
			if (!bypass) {
				const deviceUids = run.entries.filter((e) => isDeviceUid(e.uid)).map((e) => e.uid);
				if (deviceUids.length > 0) {
					const granted = await this.askConsent(deviceUids, myGen);
					if (myGen !== this.gen) return;
					if (!granted) this.dropDeviceEntries(run);
				}
			}
			while (run.entries.length > 0) {
				if (myGen !== this.gen) return; // superseded — the newer pump owns it now
				const result = await retagOne(run.entries[0]);
				if (run !== this.run) return; // a new batch or a cancel: this result is nobody's
				// Terminal outcome — settle it (drop + count, one write) even when the user has
				// stopped the run meanwhile: the file IS done, and resume must not do it again.
				run.entries.shift();
				if (result === 'tagged') run.tagged++;
				else this.skip(run, result);
				this.save();
				if (run.entries.length === 0) break; // complete, stopped or not
				if (myGen !== this.gen) return;
				if (result === 'denied') {
					// quick-261020-rtg: the batch grant never landed (or lapsed) for this file.
					// The queue must NEVER fall through to writeInPlace's per-file consent rung
					// — that fallthrough IS the 531-dialogs bug. Park visibly in 'paused' and
					// re-ask the batch ONCE for the remaining device files: granted → resume the
					// pump; denied → drop the remaining device entries and resume with the rest.
					// A superseding pause()/cancel()/enqueue() during the dialog wins via the
					// gen guard — the dialog's answer is then discarded, never acted on.
					this.phase = 'paused';
					const remaining = run.entries.filter((e) => isDeviceUid(e.uid)).map((e) => e.uid);
					let granted = false;
					if (remaining.length > 0) granted = await this.askConsent(remaining, myGen);
					if (myGen !== this.gen) return;
					if (!granted) this.dropDeviceEntries(run);
					this.phase = 'running';
					// Yield between files: the UI stays interactive while the queue drains.
					await new Promise((r) => setTimeout(r, 0));
					continue;
				}
				// Yield between files: the UI stays interactive while the queue drains.
				await new Promise((r) => setTimeout(r, 0));
				if (myGen !== this.gen) return;
			}
			this.pausedByUser = false;
			this.phase = 'idle';
			this.lastReport = { total: run.total, tagged: run.tagged, skipped: { ...run.skipped } };
			this.save();
		} finally {
			this.pumping = false;
			// A superseding enqueue/cancel landed while we were pumping — its pump() call
			// early-returned on the flag above, so kick the newer gen now that we're out.
			// quick-261020-rtg: NOT after a user pause — a paused queue stays paused until
			// resume(). (pausedByUser, not phase: the mid-run 'denied' branch also parks in
			// 'paused' while it re-asks, and that park must not swallow a supersede.)
			if (myGen !== this.gen && this.run.entries.length > 0 && !this.pausedByUser) void this.pump();
		}
	}
}

export const retagQueue = new RetagQueue();
