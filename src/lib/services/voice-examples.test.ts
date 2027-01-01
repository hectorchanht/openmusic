// VOICE-DIRECT-GATE: the sheet never shows a sentence the app cannot do.
import { describe, expect, it } from 'vitest';
import { VOICE_EXAMPLES, examplesFor } from './voice-examples';
import { CONTROL_KINDS, SONG_ACTION_KINDS, VOICE_LANGS, isCompleteCommand, parseIntentLocal } from './voice-intent';

const all = VOICE_LANGS.flatMap((lang) => VOICE_EXAMPLES[lang].flat().map((x) => ({ lang, ...x })));

describe('VOICE-DIRECT-GATE examples', () => {
	it.each(all)('$lang "$text" is understood as $kind, and as a finished sentence', ({ text, kind }) => {
		expect(parseIntentLocal(text).kind).toBe(kind);
		expect(isCompleteCommand(text)).toBe(true);
	});

	it.each(VOICE_LANGS)('%s teaches one line of each group, and only what works now', (lang) => {
		const can = { song: true, volume: true, liked: true };
		for (let turn = 0; turn < 8; turn++) expect(examplesFor(lang, can, turn)).toHaveLength(3);
		const cold = Array.from({ length: 8 }, (_, turn) => examplesFor(lang, { song: false, volume: false, liked: false }, turn)).flat();
		const needsASong = new Set<string>([...CONTROL_KINDS, ...SONG_ACTION_KINDS, 'play_liked']);
		expect(cold.filter((x) => needsASong.has(x.kind))).toEqual([]);
		expect(cold.length).toBeGreaterThan(0);
	});

	it('an iPhone, where the page cannot change the volume, is not told to ask for it', () => {
		const shown = Array.from({ length: 12 }, (_, turn) => examplesFor('en', { song: true, volume: false, liked: true }, turn)).flat();
		expect(shown.some((x) => x.kind.startsWith('volume'))).toBe(false);
	});
});
