// traffic/shared.ts — THE one provider-traffic ledger instance for the whole app
// (openmusic-download-centre addendum 3: "two conductors = no conductor").
//
// Downloads (the Download Conductor, stores/downloads.svelte.ts) and playback resolution
// (player.svelte.ts → playbackSlot) both acquire their slots from this single instance, so the
// per-provider picture — active jobs, soft caps, breaker state, health — is never split in two.
// Module-scope singleton, pure (no runes / no window), safe under SSR and node tests.
import { createLedger, type Lane, type Outcome } from './ledger';

export const trafficLedger = createLedger();

/**
 * Bracket one provider call in the shared ledger and record its outcome. Playback uses this for
 * its resolve so a play counts against the same capacity the downloads see (playback reserve:
 * downloads yield the last slot to it) and feeds the same health memory. Never blocks: a play is
 * never queued behind downloads — playback outranks downloads by construction.
 */
export async function withProviderSlot<T>(
	provider: string,
	lane: Lane,
	run: () => Promise<T>,
	judge: (value: T) => Outcome = () => ({ ok: true }),
	/** Aborted for a reason that is NOT the provider's fault (skip, supersede): no health penalty.
	 *  A watchdog abort is the caller's to report as a failure — it returns false here then. */
	callerAborted: () => boolean = () => false
): Promise<T> {
	const slot = trafficLedger.acquire(provider, lane);
	try {
		const v = await run();
		slot.release(judge(v));
		return v;
	} catch (e) {
		slot.release(callerAborted() ? { ok: false, notFound: true } : { ok: false });
		throw e;
	}
}
