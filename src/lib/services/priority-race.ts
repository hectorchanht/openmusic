// priority-race — THE way to ask several sources at once (conv-669, Hector: a source that is fast
// but wrong is meaningless). Used by the playback fallback race and the authentic hunt
// (fallback.ts) and by the cover race (cover-backfill.ts); a new multi-source fetch belongs here
// too, never on Promise.race / Promise.any (first response wins).
//
// Everything launches in parallel. When a result lands:
//   - nothing still in flight could beat it → settle NOW (a fast correct answer pays no wait);
//   - something could → hold it for a bounded window, then take the best result so far.
// "Beat" = a clean result over a degraded one, then the earlier place in `order`.
// Pure: no source names, no fetch, no store.

export interface RaceHit<T> {
	value: T;
	/** Playable but probably not what was asked for (a live take, a clip): any clean result beats it. */
	degraded?: boolean;
}

export interface PriorityRaceOpts<K, T> {
	/** Highest priority first. */
	order: readonly K[];
	/** One source's attempt; null = nothing usable. A throw counts as null. The signal aborts when
	 *  the race settles, so losers stop. */
	run: (key: K, signal: AbortSignal) => Promise<RaceHit<T> | null>;
	/** How long a clean result waits for a higher-priority source still in flight. */
	windowMs: number;
	/** How long a degraded result waits for anything better (default: windowMs). */
	degradedWindowMs?: number;
	/** Hard cap on the whole race, hit or no hit. */
	boundMs?: number;
	signal?: AbortSignal;
}

export interface PriorityRaceOutcome<K, T> {
	/** null when every source missed, the bound ran out empty-handed, or `signal` aborted. */
	winner: { key: K; value: T } | null;
	/** Every source answered before the race settled. */
	complete: boolean;
}

export function priorityRace<K, T>(opts: PriorityRaceOpts<K, T>): Promise<PriorityRaceOutcome<K, T>> {
	const { order, run, windowMs, degradedWindowMs = windowMs, boundMs, signal } = opts;
	if (signal?.aborted || order.length === 0) {
		return Promise.resolve({ winner: null, complete: order.length === 0 });
	}
	return new Promise((resolve) => {
		const ac = new AbortController();
		const inFlight = new Set(order.keys());
		let best: { rank: number; hit: RaceHit<T> } | null = null;
		let done = false;
		let deadline = Infinity;
		let windowTimer: ReturnType<typeof setTimeout> | undefined;
		let boundTimer: ReturnType<typeof setTimeout> | undefined;

		const settle = (aborted = false) => {
			if (done) return;
			done = true;
			clearTimeout(windowTimer);
			clearTimeout(boundTimer);
			signal?.removeEventListener('abort', onAbort);
			ac.abort();
			resolve({
				winner: best && !aborted ? { key: order[best.rank], value: best.hit.value } : null,
				complete: inFlight.size === 0
			});
		};
		const onAbort = () => settle(true);

		/** Could a source still in flight replace the current best? */
		const beatable = () => {
			if (!best) return inFlight.size > 0;
			if (best.hit.degraded) return inFlight.size > 0;
			for (const rank of inFlight) if (rank < best.rank) return true;
			return false;
		};
		const landed = (rank: number, hit: RaceHit<T> | null) => {
			if (done) return;
			inFlight.delete(rank);
			if (hit) {
				const better =
					!best ||
					(best.hit.degraded && !hit.degraded) ||
					(Boolean(best.hit.degraded) === Boolean(hit.degraded) && rank < best.rank);
				if (better) best = { rank, hit };
				// A window only ever gets shorter: a clean result cuts a degraded one's long wait.
				const wait = hit.degraded ? degradedWindowMs : windowMs;
				if (Date.now() + wait < deadline) {
					deadline = Date.now() + wait;
					clearTimeout(windowTimer);
					windowTimer = setTimeout(settle, wait);
				}
			}
			if (!beatable()) settle();
		};

		signal?.addEventListener('abort', onAbort, { once: true });
		if (boundMs !== undefined) boundTimer = setTimeout(settle, boundMs);
		order.forEach((key, rank) => {
			// The async wrapper turns a synchronous throw into a miss too.
			(async () => run(key, ac.signal))().then(
				(hit) => landed(rank, hit),
				() => landed(rank, null)
			);
		});
	});
}
