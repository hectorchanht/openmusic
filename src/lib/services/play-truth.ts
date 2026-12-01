/**
 * PLAY-TRUTH (Hector 2026-11-30 20:51, openmusic-no-stop-ever-downloads-and-background-retry):
 * "the play/pause button have to be real to status, sometimes stopped music shows playing button".
 *
 * The ⏸ glyph (NowPlaying + Nowbar) and the Media Session `playbackState` all read ONE value,
 * `player.playing`, and the player derives it ONLY through this pure function. The rule, pinned:
 *
 *   ⏸ is shown ONLY while sound is really coming out — the CURRENT src has received a real
 *   `playing` event (not just `play`, which fires the instant `paused` flips false, before a
 *   single byte loads), the element is not paused/ended/errored, and the playhead has moved
 *   within the last PLAY_TRUTH_STALL_MS. Everything else — a load that has not produced audio
 *   yet, a load failure, a stall that outlived the window, the retrying / interlude gap — is ▶.
 *
 * `paused === false` alone is only the element's INTENT to play; that intent outliving a dead or
 * starved src is exactly how a stopped song kept showing ⏸ (the reverse of the 2026-11-22 聽海
 * bug, where a playing song showed ▶). Pure + total: no DOM, no clock, never throws.
 */

/** How long the playhead may stand still on an unpaused element before ⏸ becomes a lie. Short
 *  enough that a dead song flips to ▶ within a few seconds, long enough that an ordinary
 *  mid-song buffer dip (`waiting` for a second or two) does not make the icon flicker. */
export const PLAY_TRUTH_STALL_MS = 4000;

export interface PlayTruthInput {
	/** An <audio> element is attached. */
	hasElement: boolean;
	paused: boolean;
	ended: boolean;
	/** The current src received a real `playing` event (reset on every new src and on `error`). */
	audibleSinceSrc: boolean;
	/** Milliseconds since the playhead last moved (or since the last `playing`/resume grace). */
	msSinceProgress: number;
}

export function isAudiblyPlaying(i: PlayTruthInput): boolean {
	if (!i.hasElement || i.paused || i.ended) return false;
	if (!i.audibleSinceSrc) return false;
	if (!(i.msSinceProgress < PLAY_TRUTH_STALL_MS)) return false; // NaN-safe: unknown progress ⇒ not playing
	return true;
}
