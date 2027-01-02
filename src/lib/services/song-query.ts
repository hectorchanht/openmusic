// song-query — what to type into ONE source's search box for a known song (conv-756, Hector
// 2026-11-03: '車匙 - Car-Key' → search 車匙 alone; the full string only where it is supported).
// Every by-name lookup builds its query here. A query the user typed is never rewritten.
import { cjkSearchQuery, cjkTitleOf } from '$lib/services/dedupe';
import { searchesFullTitle } from '$lib/sources/source-order';
import type { SourceId } from '$lib/sources/types';

const full = (artist: string, title: string) => `${artist} ${title}`.trim();

/** The search string for `{artist, title}` on `source`. */
export function songQuery(source: SourceId, artist: string, title: string): string {
	return (searchesFullTitle(source) ? null : cjkSearchQuery(artist, title)) ?? full(artist, title);
}

/**
 * The second and last string worth asking after songQuery missed, or null. cjkSearchQuery drops a
 * Latin credit (the strict engines miss with it), but a short CJK title alone can bury the song
 * below the pool: '泡沫' has hundreds of rows, 'G.E.M. 泡沫' has the one. The title stays CJK-only.
 */
export function songQueryRetry(source: SourceId, artist: string, title: string): string | null {
	const cjk = searchesFullTitle(source) ? null : cjkTitleOf(title);
	if (!cjk) return null;
	const q = full(artist, cjk);
	return q === songQuery(source, artist, title) ? null : q;
}
