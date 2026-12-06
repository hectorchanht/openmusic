// Lyrics.ovh edge helper (quick-261206-lovh — top-picks API #1, board todo
// openmusic-top-picks-api-2026-11-28). PURE + injectable fetch so the route's three outcomes are
// testable without the network.
//
// ROLE: a LAST-RUNG lyric METADATA fallback, never an audio source. The CN/JOOX lyric walk
// (catalog.ts lyricWalk) stays the main path; Lyrics.ovh only answers when every lyric-capable
// source came back dry. It returns UNSYNCED plain text — the client service turns that into an
// estimated LRC (the same even-spread estimator a plain-text paste gets in the lyrics editor).
//
// Upstream contract (measured 2026-12-06): GET https://api.lyrics.ovh/v1/{artist}/{title}, no key.
//   hit  → 200 {"lyrics":"…"}          (some hits open with a French "Paroles de la chanson … par …" header)
//   miss → 404 {"error":"No lyrics found"}   — a slow answer: ~5.6s from HK
// Anything else (5xx, 429, timeout, non-JSON) is a TRANSIENT error: the route must not cache it.

export const LYRICS_OVH_BASE = 'https://api.lyrics.ovh/v1';

/** Edge deadline. A miss alone takes ~5.6s, so anything tighter turns real misses into errors. */
export const LYRICS_OVH_TIMEOUT_MS = 8000;

/** Upper bound on what we pass on — a real song's lyrics are a few KB; anything huge is junk. */
export const LYRICS_OVH_MAX_CHARS = 20000;

export type LyricsOvhResult = { kind: 'hit'; lyrics: string } | { kind: 'miss' } | { kind: 'error' };

/** The upstream URL. Artist/title go in as encoded PATH SEGMENTS of the fixed host — never host/path. */
export function lyricsOvhUrl(artist: string, title: string): string {
	return `${LYRICS_OVH_BASE}/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
}

/**
 * Clean the upstream text: CRLF → LF, drop the French "Paroles de la chanson … par …" lead line,
 * trim every line's trailing space, collapse runs of 3+ newlines to one blank line, trim the ends.
 * Returns '' when nothing singable is left.
 */
export function normalizeLyricsOvh(raw: string): string {
	let txt = (raw ?? '').replace(/\r\n?/g, '\n');
	txt = txt.replace(/^\s*Paroles de la chanson [^\n]*\n/i, '');
	txt = txt
		.split('\n')
		.map((l) => l.replace(/\s+$/, ''))
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return txt;
}

/**
 * One Lyrics.ovh lookup. Never throws: a 404 or an empty body is a `miss` (cacheable — the song
 * genuinely has no lyrics there); every other failure is an `error` (do not cache, retry later).
 */
export async function fetchLyricsOvh(
	artist: string,
	title: string,
	fetchImpl: typeof fetch = fetch,
	timeoutMs = LYRICS_OVH_TIMEOUT_MS
): Promise<LyricsOvhResult> {
	const a = (artist ?? '').trim();
	const t = (title ?? '').trim();
	if (!a || !t) return { kind: 'miss' };
	try {
		const res = await fetchImpl(lyricsOvhUrl(a, t), {
			headers: { accept: 'application/json' },
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (res.status === 404) return { kind: 'miss' };
		if (!res.ok) return { kind: 'error' };
		const body = (await res.json()) as { lyrics?: unknown } | null;
		const lyrics = typeof body?.lyrics === 'string' ? normalizeLyricsOvh(body.lyrics) : '';
		if (!lyrics) return { kind: 'miss' };
		if (lyrics.length > LYRICS_OVH_MAX_CHARS) return { kind: 'miss' };
		return { kind: 'hit', lyrics };
	} catch {
		return { kind: 'error' };
	}
}
