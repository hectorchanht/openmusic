// quick-261214-fans (Hector 2026-12-14): the Fans chart — artists ranked by Deezer
// fan count (nb_fan) — with a home shelf entrance like the other charts. Data rides
// the EXISTING /api/deezer/chart proxy + governed apiFetch + ttl-cache (deezerChart);
// no new key, no new fan-out. Last good ranking persists to localStorage so the
// shelf renders stale-but-honest offline instead of hanging/blanking.
import { deezerChart, deezerArtist, type DeezerChartArtist } from '$lib/services/deezer';
import { mapWithConcurrency } from '$lib/services/discovery';

export interface FansArtist {
	name: string;
	image: string | null;
	fans: number | null;
}

const STORE_KEY = 'openmusic:fans-chart:v1';

/** Pure ranking: dedupe by normalised name (keep the highest fan count), sort by
 *  fans desc with unknown counts last in chart order. */
export function rankByFans(artists: readonly DeezerChartArtist[]): FansArtist[] {
	const byName = new Map<string, FansArtist>();
	for (const a of artists) {
		const name = (a.name ?? '').trim();
		if (!name) continue;
		const key = name.toLowerCase();
		const fans = typeof a.fans === 'number' && Number.isFinite(a.fans) ? a.fans : null;
		const prev = byName.get(key);
		if (!prev || (fans ?? -1) > (prev.fans ?? -1)) {
			byName.set(key, { name, image: a.image ?? prev?.image ?? null, fans });
		}
	}
	return [...byName.values()]
		.map((a, i) => ({ a, i }))
		.sort((x, y) => (y.a.fans ?? -1) - (x.a.fans ?? -1) || x.i - y.i)
		.map(({ a }) => a);
}

/** Compact fan count for tiles/rows: 24.1M / 128K / 913. */
export function formatFans(fans: number | null): string {
	if (fans == null) return '';
	if (fans >= 1_000_000) return `${(fans / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
	if (fans >= 1_000) return `${(fans / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
	return String(fans);
}

export function readCachedFansChart(): FansArtist[] {
	try {
		const raw = localStorage.getItem(STORE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as FansArtist[];
		return Array.isArray(parsed) ? parsed.filter((a) => a && typeof a.name === 'string') : [];
	} catch {
		return [];
	}
}

/** Fetch + rank; on empty/failure fall back to the last cached ranking (offline). */
export async function fetchFansChart(signal?: AbortSignal): Promise<FansArtist[]> {
	const chart = await deezerChart(50, signal);
	// Live-verified 2026-12-14: Deezer /chart artists carry NO nb_fan (fans:null), so the
	// counts come from the existing per-artist enrichment (deezerArtist, 7-day cached,
	// governed) for the top slice only — bounded fan-out, repeat visits are cache hits.
	const enriched = await mapWithConcurrency(chart.artists.slice(0, 24), 4, async (a) => {
		if (a.fans != null) return a;
		const info = await deezerArtist(a.name, signal);
		return { ...a, fans: info?.fans ?? null, image: a.image ?? info?.picture ?? null };
	});
	const ranked = rankByFans(enriched);
	if (ranked.length) {
		try {
			localStorage.setItem(STORE_KEY, JSON.stringify(ranked));
		} catch {
			/* quota — non-fatal */
		}
		return ranked;
	}
	return readCachedFansChart();
}
