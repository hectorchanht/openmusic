// Circuit breaker for the Last.fm reads. Once one of our routes answers `refused: true` (see
// $lib/proxy/lastfm-refused), the next reads are not sent at all; after RETRY_MS one goes out again,
// so a key that starts working (Last.fm Pro) is picked up with no code change.
const RETRY_MS = 60 * 60 * 1000;
let closedUntil = 0;

/** True while Last.fm is known to refuse our key: skip the call, use the fallback. */
export function lastfmRefused(): boolean {
	return Date.now() < closedUntil;
}

/** Read a route's body; opens the breaker when it says the key was refused. */
export function noteLastfm(body: unknown): void {
	if ((body as { refused?: unknown } | null)?.refused === true) closedUntil = Date.now() + RETRY_MS;
}

/** Tests only. */
export function resetLastfmGate(): void {
	closedUntil = 0;
}
