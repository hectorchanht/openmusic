// VOICE-DIRECT-GATE: sure enough → plays at once; not sure → real choices. These rows pin the boundary.
import { beforeAll, describe, expect, it } from 'vitest';
import { ensureFoldReady } from '$lib/services/zh-convert';
import type { Track } from '$lib/sources/types';
import { VOICE_DEFAULTS } from '$lib/config/defaults';
import { confidence, foundScore, isSure, understoodScore } from './voice-confidence';
import type { VoiceIntent, VoiceIntentKind } from './voice-intent';

const tr = (title: string, artist: string) => ({ uid: title + artist, title, artist }) as Track;
const ask = (kind: VoiceIntentKind, query: string): VoiceIntent => ({ kind, query, answer: '' });

describe('VOICE-DIRECT-GATE confidence', () => {
	beforeAll(() => ensureFoldReady());
	it.each([
		['the singer by name', ask('play_artist', '方大同'), [tr('三人遊', '方大同')], 1],
		['the other script', ask('play_artist', '张学友'), [tr('吻別', '張學友')], 1],
		['singer plus title', ask('play_song', 'hello adele'), [tr('Hello', 'Adele')], 1],
		['a small typo', ask('play_artist', 'beatels'), [tr('Yesterday', 'Beatles')], 1],
		['an alias the search agrees on', ask('play_artist', 'Jacky Cheung'), [1, 2, 3].map((n) => tr(`s${n}`, '張學友')), 0.6],
		['a lyric line', ask('play_song', '落花滿天蔽月光'), ['a', 'b', 'c'].map((a) => tr('帝女花', a)), 0.6],
		['unrelated hits', ask('play_song', 'zzz qqq'), [tr('Hello', 'Adele'), tr('Yellow', 'Coldplay')], 0.1],
		['nothing', ask('play_song', 'x'), [], 0]
	])('found: %s', (_name, intent, tracks, want) => {
		expect(foundScore(intent as VoiceIntent, tracks as Track[])).toBe(want);
	});

	it('the AI agreeing with the rules is surer than the rules alone', () => {
		const song = ask('play_song', 'a');
		expect(understoodScore(song, song, 'ai')).toBeGreaterThan(understoodScore(ask('play_artist', 'a'), song, 'ai'));
		expect(understoodScore(song, song, 'rules')).toBeLessThan(understoodScore(ask('play_artist', 'a'), song, 'ai'));
	});

	it('a named hit plays even when the microphone was unsure; unrelated hits never do', () => {
		expect(isSure(confidence(0.3, 0.75, 1))).toBe(true);
		expect(isSure(confidence(undefined, 1, 0.1))).toBe(false);
		expect(isSure(confidence(1, 1, 0.1))).toBe(false); // typed, understood, but nothing by that name
		expect(isSure(confidence(undefined, 0.75, 0.6))).toBe(true);
		expect(isSure(confidence(0.3, 0.75, 0.6))).toBe(false);
	});

	it('the threshold is the one in defaults, inclusive, and can be moved', () => {
		expect(isSure(VOICE_DEFAULTS.autoApply)).toBe(true);
		expect(isSure(VOICE_DEFAULTS.autoApply - 0.001)).toBe(false);
		expect(isSure(0.7, 0.8)).toBe(false);
	});
});
