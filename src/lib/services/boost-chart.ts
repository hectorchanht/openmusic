// boost-chart — composes the ONE global Boost Chart (openmusic-boost-chart v1).
//
// DECISION (Hector 2026-11-21 03:54, NO-DOWNSIDE = AUTO-DO): the chart launches SEEDED with play
// data so it is alive before any boost exists — boosts are layer two on a living chart. The seed
// is the existing ANONYMOUS play totals (metric_counters, action 'play': day · song · count, no
// identity of any kind — the analytics doctrine), so no new tracking was added for it.
//
// Visual honesty rule: the two layers never blend into one number.
//   layer 'boost' — songs with ≥1 fan boost this window, ranked by boosts (plays break ties);
//                   the row's headline number is BOOSTS, its wave is daily boosts.
//   layer 'play'  — the seed: most-played songs not yet boosted, ranked by plays, BELOW every
//                   boosted song; the headline number is PLAYS and the row is labelled play data.
// Play rows are folded onto the canonical key (versionedMatchKey) exactly like boosts, so one
// song's qq + netease play counters seed ONE row and a boosted song never also appears as a seed.
//
// Pure: node-testable; the route owns the two D1 reads.

import { BOOST_WINDOW_DAYS, WAVE_DAYS, boostKey, isBoostableKey, type LedgerRow } from './boost-ledger';

export const CHART_LIMIT = 100;

export interface PlayBucket {
	title: string;
	artist: string;
	/** YYYY-MM-DD (metric_counters.day). */
	day: string;
	n: number;
}

export interface ChartRow {
	rank: number;
	key: string;
	title: string;
	artist: string;
	layer: 'boost' | 'play';
	boosts: number;
	plays: number;
	/** Daily buckets oldest → newest (boosts for the boost layer, plays for the seed layer). */
	wave: number[];
}

export interface BoostChart {
	windowDays: number;
	waveDays: number;
	rows: ChartRow[];
	at: number;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The YYYY-MM-DD strings of the wave window, oldest → newest. */
export function waveDays(now = Date.now()): string[] {
	const out: string[] = [];
	const today = Math.floor(now / 86_400_000) * 86_400_000;
	for (let i = WAVE_DAYS - 1; i >= 0; i--) out.push(isoDay(today - i * 86_400_000));
	return out;
}

interface PlayAgg {
	key: string;
	title: string;
	artist: string;
	plays: number;
	wave: number[];
}

/** Fold per-(song,day) play buckets onto canonical keys. Window plays = the last BOOST_WINDOW_DAYS. */
export function foldPlays(buckets: readonly PlayBucket[], now = Date.now()): Map<string, PlayAgg> {
	const days = waveDays(now);
	const idx = new Map(days.map((d, i) => [d, i]));
	const windowFirst = WAVE_DAYS - BOOST_WINDOW_DAYS;
	const by = new Map<string, PlayAgg>();
	for (const b of buckets) {
		const i = idx.get(b.day);
		if (i === undefined || !(b.n > 0)) continue;
		const key = boostKey(b.artist, b.title);
		if (!isBoostableKey(key)) continue;
		let a = by.get(key);
		if (!a) {
			a = { key, title: b.title, artist: b.artist, plays: 0, wave: new Array(WAVE_DAYS).fill(0) };
			by.set(key, a);
		}
		a.wave[i] += b.n;
		if (i >= windowFirst) a.plays += b.n;
	}
	return by;
}

export function composeChart(
	ledger: readonly LedgerRow[],
	playBuckets: readonly PlayBucket[],
	now = Date.now(),
	limit = CHART_LIMIT
): BoostChart {
	const plays = foldPlays(playBuckets, now);
	const boosted: ChartRow[] = ledger.map((r) => ({
		rank: 0,
		key: r.key,
		title: r.title,
		artist: r.artist,
		layer: 'boost',
		boosts: r.boosts,
		plays: plays.get(r.key)?.plays ?? 0,
		wave: [...r.wave]
	}));
	boosted.sort((a, b) => b.boosts - a.boosts || b.plays - a.plays || a.key.localeCompare(b.key));
	const boostedKeys = new Set(boosted.map((r) => r.key));
	const seeds: ChartRow[] = [...plays.values()]
		.filter((p) => !boostedKeys.has(p.key) && p.plays > 0)
		.map((p) => ({ rank: 0, key: p.key, title: p.title, artist: p.artist, layer: 'play' as const, boosts: 0, plays: p.plays, wave: p.wave }));
	seeds.sort((a, b) => b.plays - a.plays || a.key.localeCompare(b.key));
	const rows = [...boosted, ...seeds].slice(0, limit);
	rows.forEach((r, i) => (r.rank = i + 1));
	return { windowDays: BOOST_WINDOW_DAYS, waveDays: WAVE_DAYS, rows, at: now };
}
