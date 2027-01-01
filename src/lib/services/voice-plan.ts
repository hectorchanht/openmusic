// AI voice button — pure proposal helpers (quick-261122-voice). The store does the I/O
// (search, library reads); the shaping decisions live here so they are node-testable.
import type { Track } from '$lib/sources/types';
import { CONTROL_KINDS, type ControlAction, type VoiceIntentKind } from '$lib/services/voice-intent';
import { consensusArtist, flatName } from '$lib/services/voice-confidence';

export type ListSource = 'artist' | 'genre' | 'liked' | 'history';

/** What a sentence turned into. The first group runs at once (toast + Undo); the second needs the
 *  listener to pick one of several real things; the third only says something. */
export type VoiceProposal =
	| { kind: 'play-song'; track: Track }
	| { kind: 'play-list'; source: ListSource; label: string; tracks: Track[] }
	| { kind: 'control'; action: ControlAction }
	| { kind: 'like' | 'download'; track: Track }
	| { kind: 'playlist-added'; track: Track }
	| { kind: 'choose'; why: 'unsure' | 'several'; label: string; tracks: Track[] }
	| { kind: 'choose-playlist'; track: Track }
	| { kind: 'answer'; text: string }
	| { kind: 'none'; reason: 'not-found' | 'not-understood' | 'no-liked' | 'no-history' | 'nothing-playing' | 'no-volume'; query: string };

export const LIST_CAP = 40;
/** Rows in the choice list: what a phone shows without hunting. */
export const CHOICES = 6;

/**
 * The artist's own songs: rows whose artist field contains the spoken name (either way round, so
 * "张学友" matches "张学友 / 梅艳芳" duets). None by that name (it came back romanised) → the songs of
 * the artist the search agrees on, so the queue never wanders to strangers. Neither → the raw list,
 * which voice-confidence scores low and the sheet then offers as choices.
 */
export function pickArtistTracks(list: Track[], artist: string, cap = LIST_CAP): Track[] {
	const by = (name: string) =>
		list.filter((t) => {
			const a = flatName(t.artist);
			return !!a && !!name && (a.includes(name) || name.includes(a));
		});
	const own = by(flatName(artist));
	const agreed = own.length ? null : consensusArtist(list);
	return (own.length ? own : agreed ? by(agreed) : list).slice(0, cap);
}

/** The control a command intent maps to. */
export function controlFor(kind: VoiceIntentKind): ControlAction | null {
	return (CONTROL_KINDS as readonly string[]).includes(kind) ? (kind as ControlAction) : null;
}
