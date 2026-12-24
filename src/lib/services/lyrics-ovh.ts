// Lyrics.ovh client service (quick-261206-lovh — top-picks API #1). PURE + never-throw, the
// musicbrainz.ts / itunes-cover.ts posture: a transient failure REJECTS inside cached() so it is
// never pinned for the TTL, and maps to null OUTSIDE so the caller falls back ("No lyrics").
//
// ROLE: the LAST rung of catalog.ts lyricWalk — asked only after every lyric-capable CN/JOOX
// source came back dry, and only via the off-critical-path backfill (player.backfillLyrics), so a
// slow Lyrics.ovh never delays playback. Metadata only: it can never hand back an audio URL.
import { cached } from '$lib/services/ttl-cache';
import { apiFetch } from '$lib/services/api-base';
import { combinedSignal } from '$lib/services/abort-signal';
import { estimateLines, serializeEditorLines } from '$lib/services/lyrics-editor';

const PATH = '/api/lyrics-ovh';

/** Edge deadline (8s, a miss alone is ~5.6s upstream) + headroom for the hop to the edge. */
const FETCH_TIMEOUT_MS = 9000;

/** Hits and misses are both stable for a session; the edge holds them 24h / 6h. */
const TTL_MS = 6 * 60 * 60 * 1000;

/** Plain (unsynced) lyrics for artist/title, or null on a miss / failure / abort. Never throws. */
export async function lyricsOvhPlain(
	artist: string,
	title: string,
	signal?: AbortSignal
): Promise<string | null> {
	// 2026-12-24: query by PRIMARY artist + bare title. "Kendrick Lamar · Rihanna" /
	// "LOYALTY. (Clean)" as-is misses or mismatches upstream, which keys on the plain
	// recording. The cache key keeps the version tag, so Clean and Explicit never share
	// an entry even though they query the same bare title.
	const a = (artist ?? '').split(/[·,&]|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
	const rawTitle = (title ?? '').trim();
	const t = rawTitle
		.replace(/[（(【\[].*?[)）\]】]/g, ' ')
		.replace(/\s+(?:feat\.?|ft\.)\s.*$/i, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!a || !t || signal?.aborted) return null;
	const version = /\bclean\b/i.test(rawTitle) ? 'clean' : /\bexplicit\b/i.test(rawTitle) ? 'explicit' : '';
	return cached(`lovh:${a.toLowerCase()}|${t.toLowerCase()}|${version}`, TTL_MS, async () => {
		const qs = new URLSearchParams({ artist: a, title: t }).toString();
		const res = await apiFetch(`${PATH}?${qs}`, { signal: combinedSignal(FETCH_TIMEOUT_MS, signal) });
		if (!res.ok) throw new Error(String(res.status)); // transient → not cached
		const body = (await res.json()) as { lyrics?: unknown } | null;
		return typeof body?.lyrics === 'string' && body.lyrics.trim() ? body.lyrics : null;
	}).catch(() => null);
}

/**
 * Plain text → an ESTIMATED LRC the shared display parser (parseLRC) can render: every non-blank
 * line spread evenly over the track duration (estimateLines — the same shape the lyrics editor
 * gives a plain-text paste), serialized in the [start][end] form. PURE, exported for testing.
 * Returns '' when the text has no singable line.
 */
export function plainToEstimatedLrc(plain: string, durationSec = 0): string {
	const lines = (plain ?? '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (!lines.length) return '';
	return serializeEditorLines(estimateLines(lines, durationSec));
}

/** The lyricWalk rung: Lyrics.ovh → estimated LRC, or null. Never throws. */
export async function lyricsOvhLrc(
	artist: string,
	title: string,
	durationSec = 0,
	signal?: AbortSignal
): Promise<string | null> {
	const plain = await lyricsOvhPlain(artist, title, signal);
	if (!plain || signal?.aborted) return null;
	return plainToEstimatedLrc(plain, durationSec) || null;
}
