// tv-nav — the 10-foot (TV) foundation's pure core (dawn-tv-big-screen, route 2 "Foundation").
//
// Hector 2026-11-19: Dawn's next screen is the big one — every smart TV. The route map
// (Muse) puts a TV-mode web UI at the centre, reused by every shell (Android TV APK,
// Tizen / webOS packaging, a TV browser). A TV has no touch and no pointer: the whole
// interface is driven by a remote's D-pad, OK and Back keys. Everything here is PURE so
// node Vitest guards it (no DOM): which key means what, where focus goes next, and
// whether a user agent is a TV.
//
// Kept dependency-free and product-agnostic on purpose: OpenMovies' /tv uses the same
// module (copied verbatim until a shared @dawn-studio TV package exists — see the
// Platform Sync note in the agent-board result for dawn-tv-big-screen).

export type TvAction =
	| 'up'
	| 'down'
	| 'left'
	| 'right'
	| 'select'
	| 'back'
	| 'playpause'
	| 'play'
	| 'pause'
	| 'next'
	| 'prev'
	| 'forward'
	| 'rewind';

/** Key names (KeyboardEvent.key) every modern TV browser / WebView emits. */
const KEY_ACTIONS: Record<string, TvAction> = {
	ArrowUp: 'up',
	ArrowDown: 'down',
	ArrowLeft: 'left',
	ArrowRight: 'right',
	Up: 'up',
	Down: 'down',
	Left: 'left',
	Right: 'right',
	Enter: 'select',
	' ': 'select',
	Escape: 'back',
	Backspace: 'back',
	BrowserBack: 'back',
	GoBack: 'back',
	MediaPlayPause: 'playpause',
	MediaPlay: 'play',
	MediaPause: 'pause',
	MediaTrackNext: 'next',
	MediaTrackPrevious: 'prev',
	MediaFastForward: 'forward',
	MediaRewind: 'rewind'
};

/** Legacy keyCodes for remotes whose `key` is "Unidentified" (Tizen, webOS, Fire TV, HbbTV). */
const CODE_ACTIONS: Record<number, TvAction> = {
	37: 'left',
	38: 'up',
	39: 'right',
	40: 'down',
	13: 'select',
	27: 'back',
	8: 'back',
	461: 'back', // LG webOS Back
	10009: 'back', // Samsung Tizen Return
	4: 'back', // Android KEYCODE_BACK (some WebViews surface it)
	179: 'playpause',
	10252: 'playpause', // Tizen MediaPlayPause
	415: 'play', // Tizen / webOS / HbbTV Play
	19: 'pause', // Tizen / webOS Pause
	176: 'next',
	177: 'prev',
	417: 'forward', // Tizen / webOS FastForward
	412: 'rewind', // Tizen / webOS Rewind
	228: 'forward', // Fire TV fast-forward
	227: 'rewind' // Fire TV rewind
};

/**
 * Map a remote / keyboard event to a TV action, or null when the key means nothing here.
 * `key` wins (modern platforms); `keyCode` covers remotes that report "Unidentified".
 * Typing in a text field must keep its own keys: `inText` drops Space / Backspace and
 * the horizontal arrows (cursor movement) so the search box stays usable.
 */
export function keyToAction(
	ev: { key?: string; keyCode?: number },
	inText = false
): TvAction | null {
	const key = ev.key ?? '';
	let action: TvAction | null = null;
	if (key && key !== 'Unidentified' && key in KEY_ACTIONS) action = KEY_ACTIONS[key];
	else if (typeof ev.keyCode === 'number' && ev.keyCode in CODE_ACTIONS) action = CODE_ACTIONS[ev.keyCode];
	if (!action) return null;
	if (inText) {
		if (key === ' ' || key === 'Backspace' || ev.keyCode === 8) return null;
		if (action === 'left' || action === 'right') return null;
	}
	return action;
}

export interface TvRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export type TvDirection = 'up' | 'down' | 'left' | 'right';

/**
 * Spatial navigation: the index of the candidate the D-pad should move to from `from`,
 * or -1 when nothing lies that way (focus stays put — never wraps, the TV convention).
 *
 * A candidate qualifies only if it lies entirely past `from`'s leading edge in the
 * direction pressed. Among those, the score favours the one in LINE with `from`
 * (overlap on the cross axis), then the nearest along the axis, then the one whose
 * leading edge lines up — so Down from a tile lands on the tile below it, not on a
 * nearer one off to the side, and Down from a full-width header lands on the first tile.
 */
export function pickNext(from: TvRect, candidates: TvRect[], dir: TvDirection): number {
	const fx1 = from.left;
	const fx2 = from.left + from.width;
	const fy1 = from.top;
	const fy2 = from.top + from.height;
	const EPS = 1; // sub-pixel layout rounding

	let best = -1;
	let bestScore = Infinity;
	candidates.forEach((c, i) => {
		const cx1 = c.left;
		const cx2 = c.left + c.width;
		const cy1 = c.top;
		const cy2 = c.top + c.height;
		if (c.width <= 0 || c.height <= 0) return; // hidden
		let along: number;
		let overlap: number;
		let lead: number; // distance between the leading edges on the cross axis (tie-break)
		if (dir === 'down') {
			if (cy1 < fy2 - EPS) return;
			along = cy1 - fy2;
			overlap = Math.min(fx2, cx2) - Math.max(fx1, cx1);
			lead = Math.abs(cx1 - fx1);
		} else if (dir === 'up') {
			if (cy2 > fy1 + EPS) return;
			along = fy1 - cy2;
			overlap = Math.min(fx2, cx2) - Math.max(fx1, cx1);
			lead = Math.abs(cx1 - fx1);
		} else if (dir === 'right') {
			if (cx1 < fx2 - EPS) return;
			along = cx1 - fx2;
			overlap = Math.min(fy2, cy2) - Math.max(fy1, cy1);
			lead = Math.abs(cy1 - fy1);
		} else {
			if (cx2 > fx1 + EPS) return;
			along = fx1 - cx2;
			overlap = Math.min(fy2, cy2) - Math.max(fy1, cy1);
			lead = Math.abs(cy1 - fy1);
		}
		// In-line candidates (any cross-axis overlap) always beat off-line ones; an off-line
		// one pays for its cross-axis gap. Ties (e.g. a wide header over a row of tiles)
		// go to the one whose leading edge lines up — the first tile, not the middle one.
		const gap = overlap > 0 ? 0 : -overlap;
		const score = (overlap > 0 ? 0 : 1e6) + Math.max(0, along) + gap * 2 + lead * 0.001;
		if (score < bestScore) {
			bestScore = score;
			best = i;
		}
	});
	return best;
}

/**
 * Is this user agent a TV? Used to land TV browsers / the Android TV APK on /tv.
 * Matches the platform tokens the big TV OSes put in their UA strings. Roku has no
 * browser at all (route 1 = AirPlay from the phone; route 4 = a native channel), so
 * it never reaches this check.
 */
export function isTvUserAgent(ua: string | null | undefined): boolean {
	if (!ua) return false;
	return /OpenMusicTV|DawnTV|SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|HbbTV|Android TV|GoogleTV|Google TV|BRAVIA|AFT[A-Z0-9]|CrKey|AppleTV|Apple TV|PhilipsTV|Hisense|VIDAA|Roku|Viera|AQUOS|\bTV Safari\b/i.test(
		ua
	);
}

/** Opt-out flag key: a TV user who chose the phone layout stays on it. */
export const TV_OPTOUT_KEY = 'openmusic:tv-optout:v1';

/**
 * Should the app send this visit to /tv? Only from the home path, only on a TV, and
 * never after the user chose the phone layout (or passed ?tv=0).
 */
export function shouldEnterTv(input: {
	ua: string | null | undefined;
	pathname: string;
	optedOut: boolean;
	query: string | null;
}): boolean {
	if (input.query === '0') return false;
	if (input.query === '1') return input.pathname === '/';
	if (input.pathname !== '/') return false;
	if (input.optedOut) return false;
	return isTvUserAgent(input.ua);
}
