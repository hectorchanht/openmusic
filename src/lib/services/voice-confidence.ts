// How sure are we? Decides between doing it at once and listing real choices (Hector 2026-11-23).
//
//   score = 0.2 × heard + 0.3 × understood + 0.5 × found        (each 0..1)
//
//  heard      — the recogniser's own confidence. Many browsers report 0 or nothing: that counts as
//               HEARD_UNKNOWN, not as "misheard". Typed words are certain (1).
//  understood — who read the sentence: see `understoodScore`.
//  found      — does the best search hit carry the name that was asked for? It weighs most, because
//               a misheard name rarely matches a real singer or title exactly.
//
// At or above VOICE_DEFAULTS.autoApply (config/defaults.ts) it plays; below, the listener picks.
import type { Track } from '$lib/sources/types';
import type { VoiceIntent } from '$lib/services/voice-intent';
import { fuzzyArtistMatchesQuery } from '$lib/services/score-match';
import { foldScript } from '$lib/services/zh-convert';
import { VOICE_DEFAULTS } from '$lib/config/defaults';

const HEARD_UNKNOWN = 0.9;
export const flatName = (s: string) =>
	foldScript(s ?? '').toLowerCase().replace(/[（(【[].*?[)）\]】]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

export function understoodScore(intent: VoiceIntent, rules: VoiceIntent, via: 'rules' | 'ai'): number {
	if (via === 'rules') return 0.75; // the AI was not there; the rules guess song vs singer
	return intent.kind === rules.kind ? 1 : 0.85;
}

/** The artist who owns most of the first five hits, when the search clearly settled on one. */
export function consensusArtist(tracks: Track[]): string | null {
	const top = tracks.slice(0, 5).map((t) => flatName(t.artist));
	const lead = top.find((a) => a && top.filter((x) => x === a).length >= 3);
	return lead ?? null;
}

/** 1 = the hit is named like the request · 0.6 = not by name (an alias, a lyric line), but the hits agree · 0.1 = neither. */
export function foundScore(intent: VoiceIntent, tracks: Track[]): number {
	const hit = tracks[0];
	if (!hit) return 0;
	if (intent.kind !== 'play_song' && intent.kind !== 'play_artist') return 1;
	const q = flatName(intent.query);
	const artist = flatName(hit.artist);
	const title = flatName(hit.title);
	const named = (name: string) => name.length >= 2 && q.length >= 2 && (name.includes(q) || q.includes(name));
	const tokens = intent.query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	if (named(artist) || fuzzyArtistMatchesQuery(hit.artist, tokens)) return 1;
	if (intent.kind === 'play_song' && (named(title) || fuzzyArtistMatchesQuery(hit.title, tokens))) return 1;
	const sameTitle = tracks.slice(0, 5).filter((t) => flatName(t.title) === title).length;
	return consensusArtist(tracks) || (intent.kind === 'play_song' && sameTitle >= 3) ? 0.6 : 0.1;
}

export function confidence(heard: number | undefined, understood: number, found: number): number {
	return 0.2 * (heard || HEARD_UNKNOWN) + 0.3 * understood + 0.5 * found;
}

export function isSure(score: number, threshold: number = VOICE_DEFAULTS.autoApply): boolean {
	return score >= threshold;
}
