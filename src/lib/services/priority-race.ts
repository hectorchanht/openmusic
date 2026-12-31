// priority-race — THE way to ask several sources at once (conv-669, Hector: a source that is fast
// but wrong is meaningless). Used by the playback fallback race
// (fallback.ts), the name walk (catalog.ts), the by-name search (discovery.ts) and the cover race
// (cover-backfill.ts); a new multi-source fetch belongs here too, never on a bare Promise.race /
// Promise.any over sources (first response wins).
//
// Everything launches in parallel, or with `staggerMs` the way RFC 8305 (Happy Eyeballs) does it:
// each source gets a head start and the next one starts when it misses or the head start runs out,
// so a healthy first source costs one call and a stalled one never blocks the rest.
// When a result lands:
//   - nothing still in flight could beat it → settle NOW (a fast correct answer pays no wait);
//   - something could → hold it for a bounded window, then take the best result so far.
// "Beat" = a clean result over a degraded one, then the higher `score`, then the earlier place in `order`.
// Pure: no source names, no fetch, no store.

export interface RaceHit<T> {
	value: T;
	/** Playable but probably not what was asked for (a live take, a clip): any clean result beats it. */
	degraded?: boolean;
	/** Which of two results in hand is better when both are clean or both degraded (default 0). It
	 *  never makes the race wait: only cleanliness and place in `order` do. */
	score?: number;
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
	/** Latest moment, from the start, that a degraded result may still be held (default: no cap). */
	degradedCapMs?: number;
	/** Head start each source gets before the next one starts (default 0: all at once). A miss starts
	 *  the next at once; a degraded result starts all the rest. */
	staggerMs?: number;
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
	const { degradedCapMs = Infinity, staggerMs = 0 } = opts;
	if (signal?.aborted || order.length === 0) {
		return Promise.resolve({ winner: null, complete: order.length === 0 });
	}
	return new Promise((resolve) => {
		const ac = new AbortController();
		const startedAt = Date.now();
		let next = 0; // the first rank not launched yet
		let staggerTimer: ReturnType<typeof setTimeout> | undefined;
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
			clearTimeout(staggerTimer);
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
		const beats = (hit: RaceHit<T>, rank: number, held: { rank: number; hit: RaceHit<T> }) => {
			if (Boolean(hit.degraded) !== Boolean(held.hit.degraded)) return !hit.degraded;
			const gain = (hit.score ?? 0) - (held.hit.score ?? 0);
			return gain !== 0 ? gain > 0 : rank < held.rank;
		};
		const landed = (rank: number, hit: RaceHit<T> | null) => {
			if (done) return;
			inFlight.delete(rank);
			if (hit) {
				if (!best || beats(hit, rank, best)) best = { rank, hit };
				// A window only ever gets shorter: a clean result cuts a degraded one's long wait.
				const heldFor = Math.max(0, startedAt + degradedCapMs - Date.now());
				const wait = hit.degraded ? Math.min(degradedWindowMs, heldFor) : windowMs;
				if (Date.now() + wait < deadline) {
					deadline = Date.now() + wait;
					clearTimeout(windowTimer);
					windowTimer = setTimeout(settle, wait);
				}
			}
			if (!beatable()) settle();
			else if (best?.hit.degraded) while (!done && next < order.length) launch();
			else if (!best) launch();
		};
		const launch = () => {
			clearTimeout(staggerTimer);
			if (done || next >= order.length) return;
			const rank = next++;
			// The async wrapper turns a synchronous throw into a miss too.
			(async () => run(order[rank], ac.signal))().then(
				(hit) => landed(rank, hit),
				() => landed(rank, null)
			);
			if (staggerMs > 0 && next < order.length) staggerTimer = setTimeout(launch, staggerMs);
		};

		signal?.addEventListener('abort', onAbort, { once: true });
		if (boundMs !== undefined) boundTimer = setTimeout(settle, boundMs);
		launch();
		if (staggerMs <= 0) while (!done && next < order.length) launch();
	});
}
