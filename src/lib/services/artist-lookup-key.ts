// quick-261122-artisthyphen — which string the /artist/{name} page RESOLVES against.
//
// The problem: OG-PATH-01's share encoder (`encodePathSegment`) writes every space as '-', so a
// carrier-free share of "Post Malone" arrives as `/artist/Post-Malone`. The loader decodes that for
// the CARD (`decodePathSegment` → "Post Malone"), but the page used the raw param as its lookup key,
// so the page's own data resolved off "Post-Malone". A blind decode is NOT safe either: the in-app
// nav emits the literal name (`/artist/Jay-Z` via encodeURIComponent), and a genuine hyphen must
// keep resolving — and keep keying favourites / records — as itself.
//
// Deezer's artist search ignores the hyphen, so one lookup finds the profile, and the Wikidata entry
// of that profile says which spelling is real: "Post Malone", but "Jay-Z" (Deezer itself writes "JAY
// Z"). The decoded form is used only when it IS that name; anything else, a failed lookup included,
// keeps the raw literal (ART-HYPHEN-01). Until 2026-12-31 this compared Last.fm listener counts,
// which Last.fm no longer gives us.

import { decodePathSegment } from '$lib/services/share';

/**
 * The two candidate lookup keys for a route param, or null when the param is unambiguous.
 *
 * Unambiguous (use the param verbatim): no '-' at all, OR the param already contains whitespace —
 * `encodePathSegment` collapses ALL whitespace to '-', so a param with a space can only have come
 * from the in-app nav (`encodeURIComponent`), whose hyphens are therefore genuine.
 */
export function artistLookupCandidates(param: string): { raw: string; decoded: string } | null {
	const raw = (param ?? '').trim();
	if (!raw.includes('-') || /\s/.test(raw)) return null;
	const decoded = decodePathSegment(raw);
	if (!decoded || decoded === raw) return null; // e.g. a bare '-' (encodePathSegment's empty token)
	return { raw, decoded };
}

/**
 * Resolve the lookup key for an /artist/{param} route. Never throws: any failure keeps the raw
 * literal. `nameOf` gives the artist's own spelling; injected for testability.
 */
export async function resolveArtistLookupKey(
	param: string,
	nameOf: (name: string) => Promise<string | null | undefined>
): Promise<string> {
	const c = artistLookupCandidates(param);
	if (!c) return (param ?? '').trim();
	const own = await nameOf(c.raw).catch(() => null);
	return own?.trim().toLowerCase() === c.decoded.toLowerCase() ? c.decoded : c.raw;
}
