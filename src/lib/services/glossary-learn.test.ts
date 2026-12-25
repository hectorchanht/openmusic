import { describe, it, expect } from 'vitest';
import { mergeEnvelopes } from '$lib/sync/merge-logic';
import { BOX_DAYS, DAY_MS, GLOSSARY_LEARN_KEY, checkList, cleanRecord, emptyRecord, grade, meet, mergeLearn, wordStatus } from './glossary-learn';

const T = 1_700_000_000_000;

describe('GLOSSARY-GATE: a tapped word is met, a passed check makes it learned', () => {
	it('meeting lists the word once and a second look does not postpone its check', () => {
		const a = meet(emptyRecord(), 'chorus', T);
		expect(wordStatus(a.words.chorus!, T)).toBe('met');
		expect(meet(a, 'chorus', T + 5 * DAY_MS)).toBe(a);
		expect(wordStatus(a.words.chorus!, T + DAY_MS)).toBe('due');
	});

	it('passes climb the boxes only when due; a miss goes back to the start', () => {
		let r = grade(meet(emptyRecord(), 'verse', T), 'verse', true, T);
		expect(r.words.verse).toMatchObject({ box: 1, dueAt: T + BOX_DAYS[0] * DAY_MS });
		r = grade(r, 'verse', true, T + 1000); // practice, not due
		expect(r.words.verse?.box).toBe(1);
		r = grade(r, 'verse', true, T + DAY_MS);
		expect(r.words.verse).toMatchObject({ box: 2, dueAt: T + DAY_MS + BOX_DAYS[1] * DAY_MS });
		r = grade(r, 'verse', false, T + 5 * DAY_MS);
		expect(r.words.verse?.box).toBe(0);
	});

	it('checkList: overdue first, then never-passed; learned words rest', () => {
		let r = meet(emptyRecord(), 'hook', T);
		r = meet(r, 'chorus', T - 3 * DAY_MS);
		r = grade(r, 'solo', true, T);
		expect(checkList(r, T)).toEqual(['chorus', 'hook']);
	});

	it('merge keeps every word, the newer progress and the first meeting', () => {
		const phone = grade(meet(emptyRecord(), 'chorus', T), 'chorus', true, T + 10);
		const laptop = meet(meet(emptyRecord(), 'chorus', T - 10), 'bridge', T);
		for (const m of [mergeLearn(phone, laptop), mergeLearn(laptop, phone)]) {
			expect(Object.keys(m.words).sort()).toEqual(['bridge', 'chorus']);
			expect(m.words.chorus).toMatchObject({ box: 1, metAt: T - 10 });
		}
		expect(mergeLearn(phone, undefined)).toEqual(phone);
	});

	it('cleanRecord refuses foreign shapes and drops unknown words', () => {
		expect(cleanRecord([])).toBeNull();
		expect(cleanRecord({ v: 2, words: {} })).toBeNull();
		const w = { metAt: 1, at: 1, box: 99, dueAt: 1 };
		expect(cleanRecord({ v: 1, words: { chorus: w, nonsense: w, verse: { box: 'x' } } })).toEqual({ v: 1, words: { chorus: { ...w, box: 5 } } });
	});

	it('a sync pull unions the words, and a cloud copy from before this feature does not wipe them', () => {
		const env = (keys: Record<string, unknown>) => ({ app: 'openmusic', format: 1, exportedAt: 1, keys }) as never;
		const mine = meet(emptyRecord(), 'chorus', T);
		const theirs = meet(emptyRecord(), 'bridge', T);
		const words = (r: unknown) => Object.keys((r as { keys: Record<string, typeof mine> }).keys[GLOSSARY_LEARN_KEY].words).sort();
		expect(words(mergeEnvelopes(env({ [GLOSSARY_LEARN_KEY]: mine }), env({ [GLOSSARY_LEARN_KEY]: theirs }), null, null))).toEqual(['bridge', 'chorus']);
		expect(words(mergeEnvelopes(env({ [GLOSSARY_LEARN_KEY]: mine }), env({}), null, null))).toEqual(['chorus']);
	});
});
