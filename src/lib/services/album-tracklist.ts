// An album's ordered track list when all we have is its artist and title: a chart album, a shared
// link, a discography row without an id.
//
// Last.fm used to answer this alone and refuses our key since 2026-12-01, so those pages were empty.
// Order: Deezer (one album search on the edge, through the isCoverOf identity gate, then the list by
// id), then the iTunes store, then Last.fm. Measured 2026-12-31 on the first 15 Apple chart albums of
// us / hk / tw / jp: Deezer alone had 39 of 60; it lacks most Cantopop and J-pop.
//
// iTunes is read from the browser, never the edge: it refuses the shared Workers address (spike 012).
// Never throws: a miss everywhere is [].
import { cached } from './ttl-cache';
import { memoFetch } from './fetch-cache';
import { combinedSignal } from './abort-signal';
import { deezerAlbum, deezerAlbumTracks } from './deezer';
import { buildItunesSearchUrl, storeFor } from './itunes-cover';
import { getAlbumTracklist } from './lastfm';
import { versionedMatchKey } from './dedupe';
import { isCoverOf } from './song-variant';
import { ensureFoldReady } from './zh-convert';

export interface AlbumTrackRow {
	artist: string;
	title: string;
}

const TIMEOUT_MS = 6000;
const TTL_MS = 24 * 60 * 60 * 1000;
const ITUNES_LOOKUP = 'https://itunes.apple.com/lookup';

interface ItunesRow {
	wrapperType?: string;
	kind?: string;
	collectionId?: number;
	collectionName?: string;
	artistName?: string;
	trackName?: string;
}

async function itunesRows(url: string): Promise<ItunesRow[]> {
	const res = await memoFetch(url, { signal: combinedSignal(TIMEOUT_MS) });
	if (!res.ok) throw new Error(String(res.status));
	const data = (await res.json()) as { results?: ItunesRow[] };
	return Array.isArray(data?.results) ? data.results : [];
}

/** Stores to ask, best first. A Han name can be a Japanese artist (藤井 風), and a Latin one can be
 *  sold only in Japan (Snow Man), so Japan is the second try for both. */
function storesFor(term: string): string[] {
	const store = storeFor(term);
	return store === 'JP' ? ['JP'] : [store ?? 'US', 'JP'];
}

async function itunesTracklist(album: string, artist: string): Promise<AlbumTrackRow[]> {
	const term = `${artist} ${album}`;
	await ensureFoldReady();
	for (const country of storesFor(term)) {
		const found = (await itunesRows(`${buildItunesSearchUrl(term, 'album', undefined, 10)}&country=${country}`)).filter(
			(r) => r.collectionId && isCoverOf({ artist, title: album }, { artist: r.artistName, title: r.collectionName })
		);
		// The gate accepts a live or remastered pressing; the exact title wins when it is there.
		const exact = versionedMatchKey('', album);
		const hit = found.find((r) => versionedMatchKey('', r.collectionName ?? '') === exact) ?? found[0];
		if (!hit) continue;
		const rows = await itunesRows(`${ITUNES_LOOKUP}?id=${hit.collectionId}&entity=song&limit=200&country=${country}`);
		const tracks = rows
			.filter((r) => r.wrapperType === 'track' && r.kind === 'song' && r.artistName && r.trackName)
			.map((r) => ({ artist: r.artistName!, title: r.trackName! }));
		if (tracks.length) return tracks;
	}
	return [];
}

/** The album's ordered tracks, or [] when no source knows it. */
export async function albumTracklistByName(album: string, artist: string): Promise<AlbumTrackRow[]> {
	const name = (album ?? '').trim();
	const by = (artist ?? '').trim();
	if (!name || !by) return [];

	const id = (await deezerAlbum(name, by))?.id;
	const deezer = id ? await deezerAlbumTracks(id) : [];
	if (deezer.length) return deezer.map(({ artist, title }) => ({ artist, title }));

	const itunes = await cached(
		`it:albumtracks:${by}|${name}`,
		TTL_MS,
		() => itunesTracklist(name, by),
		(rows) => rows.length > 0
	).catch(() => []);
	return itunes.length ? itunes : getAlbumTracklist(name, by).catch(() => []);
}
