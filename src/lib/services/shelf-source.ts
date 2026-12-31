// Where the per-tag and per-country shelves (and their see-all pages) get their songs.
//
// Since 2026-12-01 Last.fm answers every read call with error 33 unless the owner of the API key
// pays for Pro, so tag.getTopTracks / geo.getTopTracks came back empty and the shelves vanished.
// The free charts the app already reads cover almost the whole pool, so they come first and Last.fm
// is asked only for what they do not cover (China, lo-fi, workout, a typed-in tag).
//
// Never throws: every source below maps its own failures to [].
import { sourceChart, appleSongs, ytTracks } from './charts';
import { fuseCharts } from './chart-parse';
import { COUNTRY_REGION, TAG_CHART } from './home-layout';
import { getGeoTopTracks, getTagTopTracks, type DiscoveryTrack } from './lastfm';

/** Every chart here holds at most 100 rows. */
const POOL = 100;

/** One page of a chart, duplicates dropped (rows are keyed by artist + title). A chart is a fixed
 *  pool, so a page past its end wraps round instead of blanking the shelf on Randomize. */
function pageOf(rows: DiscoveryTrack[], limit: number, page: number): DiscoveryTrack[] {
	const pool = fuseCharts([rows], 60, POOL);
	const pages = Math.max(1, Math.ceil(pool.length / limit));
	const start = ((page - 1) % pages) * limit;
	return pool.slice(start, start + limit);
}

/** Top songs for a genre / mood tag. */
export async function tagSongs(tag: string, limit = 30, page = 1): Promise<DiscoveryTrack[]> {
	const spec = Object.hasOwn(TAG_CHART, tag) ? TAG_CHART[tag] : undefined;
	const rows = spec ? await sourceChart(spec) : [];
	return rows.length ? pageOf(rows, limit, page) : getTagTopTracks(tag, limit, page);
}

/** Top songs for a country, by its ISO 3166-1 NAME (the DISCOVERY_COUNTRIES spelling). */
export async function countrySongs(country: string, limit = 30, page = 1): Promise<DiscoveryTrack[]> {
	const cc = Object.hasOwn(COUNTRY_REGION, country) ? COUNTRY_REGION[country] : undefined;
	if (cc) {
		const apple = await appleSongs(cc);
		const rows = apple.length ? apple : await ytTracks(cc);
		if (rows.length) return pageOf(rows, limit, page);
	}
	return getGeoTopTracks(country, limit, page);
}
