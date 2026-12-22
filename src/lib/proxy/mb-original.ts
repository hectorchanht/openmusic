// conv-524: the pure half of /api/musicbrainz/original (SvelteKit allows only HTTP verbs as
// +server exports, so the URL builder and the body reshape live here, unit-tested).
import { MB_WS } from '$lib/proxy/musicbrainz-shared';

export const MB_ORIGINAL_LIMIT = 100;
const MIN_SCORE = 80;
export const MAX_ARTISTS = 6;

export interface MbRecording {
	title?: string;
	score?: number;
	'first-release-date'?: string;
	'artist-credit'?: { name?: string; joinphrase?: string }[] | null;
}

/** One dated recording: credit phrase, its own title, first-release-date (YYYY[-MM[-DD]]). */
export interface MbOriginalRow {
	a: string;
	t: string;
	d: string;
}

export interface MbOriginalBody {
	recordings: MbOriginalRow[];
}

export const EMPTY_ORIGINAL: MbOriginalBody = { recordings: [] };

/** Lucene quoting hazards out, length-capped (same rule as recording-artists). */
export function cleanTerm(term: string): string {
	return term
		.replace(/["\\]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120);
}

/** Pure: the ws/2 search URL for a title + contender list. Exported for the endpoint test. */
export function originalSearchUrl(title: string, artists: string[]): string {
	const who = artists.map((a) => `artist:"${a}"`).join(' OR ');
	return `${MB_WS}/recording/?query=` + encodeURIComponent(`recording:"${title}" AND (${who})`) + `&fmt=json&limit=${MB_ORIGINAL_LIMIT}`;
}

/** Pure: MB search body → the dated, confident rows. */
export function toOriginalRows(data: { recordings?: MbRecording[] } | null): MbOriginalRow[] {
	const out: MbOriginalRow[] = [];
	for (const r of data?.recordings ?? []) {
		if ((r.score ?? 0) < MIN_SCORE) continue;
		const d = (r['first-release-date'] ?? '').trim();
		if (!/^\d{4}/.test(d)) continue;
		const a = (r['artist-credit'] ?? []).map((c) => `${c.name ?? ''}${c.joinphrase ?? ''}`).join('').trim();
		if (!a) continue;
		out.push({ a, t: (r.title ?? '').trim(), d });
	}
	return out;
}

