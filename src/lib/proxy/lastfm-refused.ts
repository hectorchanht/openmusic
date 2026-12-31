// Last.fm error codes that mean the KEY is refused, so every other read would fail the same way:
// 10 invalid key, 26 suspended key, 33 the key's owner needs Last.fm Pro (since 2026-12-01).
// A miss (6) or a rate limit (29) is about one call or one moment and does not belong here.
const REFUSED = new Set([10, 26, 33]);

/** `{ refused: true }` to spread into a route's empty body, or nothing. It travels in the body, not
 *  in a header, because the native app reads these routes cross-origin. */
export function refusedFlag(code: unknown): { refused?: true } {
	return REFUSED.has(Number(code)) ? { refused: true } : {};
}
