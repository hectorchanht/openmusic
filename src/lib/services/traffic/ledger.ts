// traffic/ledger.ts — THE per-provider capacity + health ledger behind the provider-traffic
// conductor (openmusic-download-centre, Phase A; Hector 2026-11-20 addenda 1/3/6).
//
// ONE ledger for ALL provider traffic. Downloads and playback resolution both acquire slots here,
// so neither lane can believe it owns a provider's headroom on its own ("two conductors = no
// conductor", addendum 3). PURE + in-memory: no runes, no window, no store import — `now` and
// `random` are injected, so every rule below is pinned by node tests (ledger.test.ts).
//
// The rules, each from addendum 6 (research report conductor-best-practices-20261120):
//  - BULKHEADS (#per-provider caps): every provider has a SOFT cap (ceiling 2) far below its pain
//    point; the conductor treats the soft cap as full. Named bulkheads on purpose — do not
//    "simplify" them into one global pool, that is exactly how one choking source took 8 of 10
//    rows down on the Billy Choi page.
//  - PLAYBACK RESERVE (#8): playback may use the whole cap; downloads only up to cap − 1 TOTAL
//    in-flight calls (plays included), so a playing provider always keeps a free slot. Queue priority
//    alone is not a guarantee, a partition is. An AGED download (waited ≥ 5 min, #9) may take the
//    reserve slot — never preempting an in-flight play, because admission only counts free slots.
//  - DUAL EWMA (#1): latency EWMA and error-rate EWMA kept SEPARATE (α 0.2). Errors never feed the
//    latency average — a source failing in 1 ms must not look like the fastest source.
//  - BREAKER sized to our scale (#4): trip on ≥3 consecutive failures OR ≥50 % of the last 10
//    (once ≥6 samples exist); a slow call (> 2× the provider's own latency baseline) is a failure;
//    open 60 s doubling per re-trip, cap 15 min, ±20 % per-client jitter (#6); half-open = exactly
//    ONE probe; probe success → probation (cap 1) until 5 consecutive successes.
//  - AIMD (#7): a failure while the error EWMA is degraded halves the soft cap (floor 1); 10
//    consecutive successes restore +1 up to the ceiling.
//  - ANTI-HERD (#2): among healthy candidates within a small score epsilon of the best (top 3),
//    pick at random — otherwise every client herds onto the same "best" source.
//  - PANIC (#3): when every candidate's breaker is open, route to the least-bad anyway — ejecting
//    everything means nothing plays, which violates 包羅萬有.
//
// A "not found" outcome (the provider answered cleanly that it lacks the song) is content
// absence, not provider ill-health: it releases the slot and touches no health stat.

export type Lane = 'playback' | 'download';
export type BreakerState = 'closed' | 'open' | 'half-open' | 'probation';

export interface Outcome {
	ok: boolean;
	/** Wall-clock duration of the call. Only an ok call feeds the latency EWMA. */
	latencyMs?: number;
	/** Clean "provider lacks this song" — neither a success nor a failure for health. */
	notFound?: boolean;
}

export interface ProviderSnapshot {
	provider: string;
	breaker: BreakerState;
	softCap: number;
	active: { playback: number; download: number };
	errEwma: number;
	latEwma: number | null;
	openUntil: number;
}

export interface Slot {
	provider: string;
	lane: Lane;
	/** Release the slot and record its outcome. Idempotent — a second call is a no-op. */
	release(outcome: Outcome): void;
}

export const CEILING = 2;
export const PLAYBACK_RESERVE = 1;
export const ALPHA = 0.2;
export const CONSEC_TRIP = 3;
export const WINDOW = 10;
export const WINDOW_MIN = 6;
export const OPEN_BASE_MS = 60_000;
export const OPEN_MAX_MS = 15 * 60_000;
export const PROBATION_OK = 5;
export const AIMD_RESTORE_OK = 10;
/** Error EWMA above which a further failure halves the soft cap. */
export const DEGRADED_ERR = 0.25;
/** A call slower than this multiple of the provider's own baseline counts as a failure. */
export const SLOW_FACTOR = 2;
/** Candidates within this score distance of the best are interchangeable (anti-herd). */
export const HERD_EPSILON = 0.1;
export const HERD_TOP = 3;

interface Stats {
	latEwma: number | null;
	errEwma: number;
	consecFail: number;
	okStreak: number;
	/** When the breaker last tripped: a call that STARTED before it says nothing about the probe. */
	trippedAt: number | null;
	window: boolean[]; // true = failure
	breaker: BreakerState;
	openUntil: number;
	trips: number;
	softCap: number;
	active: { playback: number; download: number };
}

export interface LedgerOptions {
	now?: () => number;
	random?: () => number;
	ceiling?: number;
}

export interface Ledger {
	/** Could `lane` start one more call on `provider` right now? `aged` = a download that waited ≥5 min. */
	canAdmit(provider: string, lane: Lane, opts?: { aged?: boolean; panic?: boolean }): boolean;
	/** Take a slot unconditionally (callers check canAdmit first; playback may overrun on purpose). */
	acquire(provider: string, lane: Lane): Slot;
	/** Record a sample without holding a slot (e.g. a call made outside the ledger). */
	record(provider: string, outcome: Outcome): void;
	/** Order candidate providers best-first for `lane`: health, load, anti-herd, panic tail. */
	rank(providers: readonly string[], lane: Lane): string[];
	isOpen(provider: string): boolean;
	snapshot(): ProviderSnapshot[];
	/** Total in-flight calls on a provider across both lanes. */
	activeOn(provider: string): number;
	__reset(): void;
}

export function createLedger(o: LedgerOptions = {}): Ledger {
	const now = o.now ?? (() => Date.now());
	const random = o.random ?? Math.random;
	const ceiling = o.ceiling ?? CEILING;
	const stats = new Map<string, Stats>();

	const get = (p: string): Stats => {
		let s = stats.get(p);
		if (!s) {
			s = {
				latEwma: null,
				errEwma: 0,
				consecFail: 0,
				okStreak: 0,
				trippedAt: null,
				window: [],
				breaker: 'closed',
				openUntil: 0,
				trips: 0,
				softCap: ceiling,
				active: { playback: 0, download: 0 }
			};
			stats.set(p, s);
		}
		return s;
	};

	/** Advance a time-based breaker transition (open → half-open once the wait has elapsed). */
	const tick = (s: Stats) => {
		if (s.breaker === 'open' && now() >= s.openUntil) s.breaker = 'half-open';
	};

	const effectiveCap = (s: Stats): number => {
		tick(s);
		if (s.breaker === 'open') return 0;
		if (s.breaker === 'half-open' || s.breaker === 'probation') return 1;
		return s.softCap;
	};

	const trip = (s: Stats) => {
		s.trips++;
		const base = Math.min(OPEN_MAX_MS, OPEN_BASE_MS * 2 ** (s.trips - 1));
		// ±20 % per-client jitter so every client's breaker does not re-open in lockstep (#6).
		const jitter = 1 + (random() * 0.4 - 0.2);
		s.breaker = 'open';
		s.trippedAt = now();
		s.openUntil = now() + Math.round(base * jitter);
		s.okStreak = 0;
	};

	const sample = (s: Stats, outcome: Outcome) => {
		if (outcome.notFound) return;
		let failed = !outcome.ok;
		if (outcome.ok && outcome.latencyMs != null && s.latEwma != null && outcome.latencyMs > SLOW_FACTOR * s.latEwma) {
			failed = true; // slow call = failure for the breaker (#4) — and NOT fed into the latency average
		} else if (outcome.ok && outcome.latencyMs != null) {
			s.latEwma = s.latEwma == null ? outcome.latencyMs : ALPHA * outcome.latencyMs + (1 - ALPHA) * s.latEwma;
		}
		s.errEwma = ALPHA * (failed ? 1 : 0) + (1 - ALPHA) * s.errEwma;
		s.window.push(failed);
		if (s.window.length > WINDOW) s.window.shift();
		tick(s);

		if (failed) {
			s.consecFail++;
			s.okStreak = 0;
			if (s.breaker === 'half-open' || s.breaker === 'probation') {
				trip(s); // the one probe (or a probationary call) failed → open again, doubled
				return;
			}
			if (s.errEwma > DEGRADED_ERR) s.softCap = Math.max(1, Math.floor(s.softCap / 2)); // AIMD decrease
			const fails = s.window.filter(Boolean).length;
			if (s.breaker === 'closed' && (s.consecFail >= CONSEC_TRIP || (s.window.length >= WINDOW_MIN && fails * 2 >= s.window.length))) {
				trip(s);
			}
			return;
		}

		s.consecFail = 0;
		s.okStreak++;
		if (s.breaker === 'half-open') {
			s.breaker = 'probation';
			s.okStreak = 1;
			return;
		}
		if (s.breaker === 'probation') {
			if (s.okStreak >= PROBATION_OK) {
				s.breaker = 'closed';
				s.trips = 0;
				s.window = [];
				s.softCap = 1;
				s.okStreak = 0;
			}
			return;
		}
		if (s.okStreak >= AIMD_RESTORE_OK && s.softCap < ceiling) {
			s.softCap++; // AIMD increase
			s.okStreak = 0;
		}
	};

	const score = (s: Stats): number => {
		const lat = s.latEwma == null ? 0.15 : Math.min(1, s.latEwma / 4000) * 0.3;
		const cap = Math.max(1, effectiveCap(s));
		const load = (s.active.playback + s.active.download) / cap;
		return s.errEwma + lat + load * 0.5;
	};

	function canAdmit(provider: string, lane: Lane, opts: { aged?: boolean; panic?: boolean } = {}): boolean {
		const s = get(provider);
		let cap = effectiveCap(s);
		if (cap === 0) {
			if (!opts.panic) return false;
			cap = 1; // panic mode: a breaker-open provider still gets one call (#3)
		}
		const total = s.active.playback + s.active.download;
		if (total >= cap) return false;
		if (lane === 'playback') return true;
		// A recovering provider (half-open probe / probation, cap 1) still takes download traffic —
		// otherwise nothing would ever probe it while nobody plays from it. A CLOSED provider whose AIMD
		// cap fell to 1 keeps that one slot for playback; downloads go elsewhere (or wait to age).
		const allowance = opts.aged ? cap : Math.max(cap - PLAYBACK_RESERVE, s.breaker === 'closed' ? 0 : 1);
		// Count ALL in-flight calls, not just downloads: the reserve must stay FREE for the next play
		// (addendum 3 "spare capacity in reserve at all times"), so a play in flight makes downloads
		// yield that provider rather than eat the slot a second play would need.
		return total < allowance;
	}

	return {
		canAdmit,

		acquire(provider, lane) {
			const s = get(provider);
			s.active[lane]++;
			const started = now();
			let done = false;
			return {
				provider,
				lane,
				release(outcome) {
					if (done) return;
					done = true;
					s.active[lane] = Math.max(0, s.active[lane] - 1);
					// A call in flight across a trip is stale evidence: it neither probes the half-open
					// breaker nor advances the AIMD streak (review 2026-12-10 #8).
					if (s.trippedAt != null && started <= s.trippedAt) return;
					// Latency is only measured for PLAYBACK (a resolve). A download's duration is the
					// whole transfer — a big file is not a slow provider (review #4).
					sample(s, lane === 'playback' ? { latencyMs: now() - started, ...outcome } : outcome);
				}
			};
		},

		record(provider, outcome) {
			sample(get(provider), outcome);
		},

		rank(providers, lane) {
			const uniq = [...new Set(providers)];
			const healthy: { p: string; sc: number }[] = [];
			const open: { p: string; s: Stats }[] = [];
			for (const p of uniq) {
				const s = get(p);
				tick(s);
				if (s.breaker === 'open') open.push({ p, s });
				else healthy.push({ p, sc: score(s) + (lane === 'download' && !canAdmit(p, lane) ? 1 : 0) });
			}
			healthy.sort((a, b) => a.sc - b.sc);
			// Anti-herd: shuffle the near-best band (top HERD_TOP within HERD_EPSILON of the best).
			if (healthy.length > 1) {
				const best = healthy[0].sc;
				let band = 1;
				while (band < Math.min(HERD_TOP, healthy.length) && healthy[band].sc - best <= HERD_EPSILON) band++;
				if (band > 1) {
					const pick = Math.floor(random() * band);
					const [chosen] = healthy.splice(pick, 1);
					healthy.unshift(chosen);
				}
			}
			// Panic tail: open providers last, least-bad (soonest to re-open, lowest error) first.
			open.sort((a, b) => a.s.openUntil - b.s.openUntil || a.s.errEwma - b.s.errEwma);
			return [...healthy.map((h) => h.p), ...open.map((x) => x.p)];
		},

		isOpen(provider) {
			const s = get(provider);
			tick(s);
			return s.breaker === 'open';
		},

		activeOn(provider) {
			const s = get(provider);
			return s.active.playback + s.active.download;
		},

		snapshot() {
			return [...stats.entries()].map(([provider, s]) => {
				tick(s);
				return {
					provider,
					breaker: s.breaker,
					softCap: s.softCap,
					active: { ...s.active },
					errEwma: s.errEwma,
					latEwma: s.latEwma,
					openUntil: s.openUntil
				};
			});
		},

		__reset() {
			stats.clear();
		}
	};
}
