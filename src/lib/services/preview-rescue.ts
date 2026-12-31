// PREVIEW RESCUE (Hector 2026-11-19, canon H7): a preview or junk cut is never what plays by default.
//
// The case: a share link pinned a qq id whose file is a 60 s paywall preview. A tapped row, a queue
// row or a pinned id is resolved and played as it is, so none of the arbitration that ranks sources
// ever saw it, and the song ended at 1:00. The full cut existed on kuwo and on qq under another id.
//
// The earliest moment anything knows is right after the resolve (qq reports the length only then),
// so the player asks here before it attaches the src. The full cut comes from the SAME name walk
// every other automatic path uses: evidence first, same artist, bounded, remembered.
//
// The cut is not removed. It stays in the version picker, and a pick there (`Track.explicitVersion`)
// plays as picked. When no longer cut is proven (a real one-minute intro), the chosen track plays.
import { resolveNameStub, NAME_STUB_HUNT_CEILING_MS } from '$lib/services/catalog';
import { isDeviceUid } from '$lib/services/device-track';
import { isJunkTitle, isOfficialTitle, isPreviewSuspect, junklessTitle } from '$lib/services/song-variant';
import type { Track } from '$lib/sources/types';

/** A preview runs at least this much shorter than the song it is cut from. */
const MIN_GAIN_SEC = 30;

/** Could `resolved` be a cut of the song and not the song? Sync and free: ordinary plays stop here. */
export function isCutSuspect(resolved: Track): boolean {
	if (!resolved.audioUrl || resolved.explicitVersion || isDeviceUid(resolved.uid)) return false;
	return isPreviewSuspect(resolved) || isJunkTitle(resolved.title);
}

/** The proven full version of a suspect track, or null: play the track as it is. Never throws. */
export async function findFullVersion(chosen: Track, signal?: AbortSignal): Promise<Track | null> {
	if (!isCutSuspect(chosen)) return null;
	const bound = AbortSignal.timeout(NAME_STUB_HUNT_CEILING_MS);
	const sig = signal ? AbortSignal.any([signal, bound]) : bound;
	const full = await resolveNameStub(chosen.artist, junklessTitle(chosen.title), sig).catch(() => null);
	if (!full?.audioUrl || full.uid === chosen.uid) return null;
	if (!isOfficialTitle(full.title) || isPreviewSuspect(full)) return null;
	// A junk title is proof by itself. A short length is proof only against a known longer one.
	if (isJunkTitle(chosen.title)) return full;
	return (full.duration ?? 0) >= (chosen.duration ?? 0) + MIN_GAIN_SEC ? full : null;
}
