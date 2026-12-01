// /api/boost/chart — the ONE global Boost Chart (openmusic-boost-chart v1). Public, no session.
//   GET → 200 { ok, windowDays, waveDays, rows: ChartRow[], at, sources: { boosts, plays } }
//
// Two reads, composed by the pure $lib/services/boost-chart:
//   boosts — the immutable boost ledger (ACCOUNTS_DB boost_events), folded per canonical song;
//            only aggregates leave this route (no user id, no device hash, no region).
//   plays  — the SEED layer: anonymous play totals (ANALYTICS_DB metric_counters, action 'play').
// Either binding may be absent (local dev / tests): the chart degrades to whatever layer exists,
// and `sources` says honestly which layers answered. Never 5xx — Cloudflare rewrites 5xx bodies.
//
// THIS FILE MAY EXPORT ONLY HTTP-VERB HANDLERS.

import type { RequestHandler } from './$types';
import type { Env } from '$lib/proxy/proxy-types';
import { jsonResponse } from '$lib/proxy/http';
import { ledgerChart, withBoostSchema, type LedgerRow } from '$lib/services/boost-ledger';
import { composeChart, waveDays, type PlayBucket } from '$lib/services/boost-chart';

const PLAY_BUCKET_CAP = 4000;

export const GET: RequestHandler = async ({ request, platform }) => {
	const origin = request.headers.get('origin');
	const env = platform?.env as Env | undefined;
	const now = Date.now();
	let ledger: LedgerRow[] = [];
	let plays: PlayBucket[] = [];
	const sources = { boosts: false, plays: false };

	const accounts = env?.ACCOUNTS_DB;
	if (accounts) {
		try {
			ledger = await withBoostSchema(accounts, () => ledgerChart(accounts, now));
			sources.boosts = true;
		} catch {
			/* degrade: seed layer only */
		}
	}
	const analytics = env?.ANALYTICS_DB;
	if (analytics) {
		try {
			const res = await analytics
				.prepare(
					`SELECT title, artist, day, SUM(count) AS n FROM metric_counters
					 WHERE action = 'play' AND day >= ? AND title <> ''
					 GROUP BY title, artist, day ORDER BY n DESC LIMIT ${PLAY_BUCKET_CAP}`
				)
				.bind(waveDays(now)[0])
				.all<PlayBucket>();
			plays = res.results ?? [];
			sources.plays = true;
		} catch {
			/* degrade: boost layer only */
		}
	}
	const chart = composeChart(ledger, plays, now);
	return jsonResponse({ ok: true, ...chart, sources }, origin, { cacheControl: 'public, max-age=20' });
};
