// game-deep-link — `?game=songbeat`: one click from the Dawn Games hub straight into Song Beat.
//
// quick-261207-sblink (Dawn games hub, Platform Sync gap 4): the /games card on dawnstudio.app used
// to open the bare app, and the player still had to play a song and tap Now Playing → Game. This
// link seats a song, opens Now Playing on the Game tab, and Song Beat's own AUTO-PIN (a live round
// starts with the scroll lock on — quick-261122-npfix) turns focus lock on. No new game state.
//
// Split like share-arrival: the PARSE is pure (the query string is untrusted, so it maps onto a
// closed enum — never a free string into the UI), and the SEAT step takes its collaborators as
// arguments so the whole chain runs under the node-only Vitest project with no runes store.
//
// Song choice, in order (first that seats wins):
//  1. the song already seated — `player.restore()` brings back the last played track on every boot;
//  2. the newest play-history entry (the restore blob was cleared but history was not);
//  3. the top of the Deezer chart, name-resolved — a brand-new visitor from the hub has neither.
// Every arrival goes through `arriveTrack` (cold → armed + paused, 38-D-06): a link never autoplays,
// the visitor's first tap on play is the gesture mobile autoplay policy needs.

/** The games a deep link may open. Closed enum — T-38-01's shape for anything read off a URL. */
export const GAME_LINKS = ['songbeat'] as const;
export type GameLink = (typeof GAME_LINKS)[number];

/** The query parameter. Exported so the landing-redirect guards test for the same name. */
export const GAME_PARAM = 'game';

/** `?game=songbeat` → 'songbeat'; anything else (absent, unknown, junk) → null. Case-insensitive. */
export function parseGameLink(search: string | null | undefined): GameLink | null {
	if (!search) return null;
	let raw: string | null;
	try {
		raw = new URLSearchParams(search).get(GAME_PARAM);
	} catch {
		return null;
	}
	const v = raw?.trim().toLowerCase();
	return (GAME_LINKS as readonly string[]).includes(v ?? '') ? (v as GameLink) : null;
}

/** The search string with the game param removed ('' when nothing is left), for replaceState. */
export function stripGameParam(search: string): string {
	const p = new URLSearchParams(search);
	p.delete(GAME_PARAM);
	const s = p.toString();
	return s ? `?${s}` : '';
}

/** Which rung of the song ladder seated the song, or 'none' when every rung missed. */
export type GameSeat = 'current' | 'history' | 'chart' | 'none';

interface NameStub {
	artist: string;
	title: string;
}

/** Collaborators, injected so the ladder is testable without the player store or the network. */
export interface GameSeatDeps<T> {
	/** Is a song already seated (restored last-played, or one the visitor started)? */
	hasCurrent(): boolean;
	/** Newest play-history entries, newest first. */
	history(): T[];
	/** Seat a known track; true when it is now current (armed or playing). */
	arrive(track: T): Promise<boolean>;
	/** Chart names to try for a brand-new visitor. Never throws (deezerChart's sentinel). */
	chart(): Promise<NameStub[]>;
	/** Name-resolve one chart entry to a playable track, or null. */
	resolve(stub: NameStub): Promise<T | null>;
}

/** How many chart names a cold visitor tries before giving up (each is one governed resolve). */
export const CHART_TRIES = 3;

/** Seat a song for the game. Never throws: a dead rung falls through to the next one. */
export async function seatGameSong<T>(d: GameSeatDeps<T>): Promise<GameSeat> {
	if (d.hasCurrent()) return 'current';
	const last = d.history()[0];
	if (last) {
		try {
			if (await d.arrive(last)) return 'history';
		} catch {
			/* fall through to the chart */
		}
	}
	let names: NameStub[] = [];
	try {
		names = await d.chart();
	} catch {
		names = [];
	}
	for (const stub of names.slice(0, CHART_TRIES)) {
		if (!stub?.artist || !stub?.title) continue;
		try {
			const t = await d.resolve(stub);
			if (t && (await d.arrive(t))) return 'chart';
		} catch {
			/* next chart entry */
		}
	}
	return 'none';
}
