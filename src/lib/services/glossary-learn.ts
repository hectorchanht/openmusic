// openmusic-academy-tap-to-define — the "words I have met" record + its review schedule. PURE.
//
// Giants: Ebbinghaus / Cepeda et al. 2006 (spacing), Leitner boxes (the schedule), Roediger &
// Karpicke 2006 (being tested teaches more than re-reading). So tapping a word only MEETS it; it
// counts as learned after a passed check, and each pass at its due time doubles-ish the gap.
import { isTermId, type TermId } from '$lib/data/glossary';

export const GLOSSARY_LEARN_KEY = 'openmusic:glossary-learn:v1';
export const DAY_MS = 86_400_000;
/** Days until the next check after reaching box 1, 2, 3… */
export const BOX_DAYS = [1, 3, 7, 16, 35] as const;

export interface LearnedWord {
	/** First tap. */
	metAt: number;
	/** Last tap or check: the newer record wins a merge. */
	at: number;
	/** 0 = met, never passed. 1..5 = Leitner box. */
	box: number;
	dueAt: number;
}
export type LearnRecord = { v: 1; words: Partial<Record<TermId, LearnedWord>> };

export const emptyRecord = (): LearnRecord => ({ v: 1, words: {} });

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Storage / sync payload → record. Unknown words and broken rows are dropped; null = not ours. */
export function cleanRecord(raw: unknown): LearnRecord | null {
	if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const { v, words } = raw as { v?: unknown; words?: unknown };
	if (v !== 1 || words == null || typeof words !== 'object' || Array.isArray(words)) return null;
	const out = emptyRecord();
	for (const [id, w] of Object.entries(words as Record<string, Partial<LearnedWord> | null>)) {
		if (!isTermId(id) || !w || !num(w.metAt) || !num(w.at) || !num(w.box) || !num(w.dueAt)) continue;
		out.words[id] = { metAt: w.metAt, at: w.at, box: Math.min(BOX_DAYS.length, Math.floor(w.box)), dueAt: w.dueAt };
	}
	return out;
}

export function meet(r: LearnRecord, id: TermId, now: number): LearnRecord {
	if (r.words[id]) return r; // looking a word up again must not postpone its check
	return { v: 1, words: { ...r.words, [id]: { metAt: now, at: now, box: 0, dueAt: now + DAY_MS } } };
}

/** Grade a check. An early pass (practice) counts for a new word but never lengthens a later gap. */
export function grade(r: LearnRecord, id: TermId, passed: boolean, now: number): LearnRecord {
	const w = meet(r, id, now).words[id] as LearnedWord;
	let box = w.box;
	let dueAt = w.dueAt;
	if (!passed) {
		box = 0;
		dueAt = now + DAY_MS;
	} else if (w.box === 0 || now >= w.dueAt) {
		box = Math.min(BOX_DAYS.length, w.box + 1);
		dueAt = now + BOX_DAYS[box - 1] * DAY_MS;
	}
	return { v: 1, words: { ...r.words, [id]: { metAt: w.metAt, at: now, box, dueAt } } };
}

export type WordStatus = 'met' | 'due' | 'learned';
export function wordStatus(w: LearnedWord, now: number): WordStatus {
	if (now >= w.dueAt) return 'due';
	return w.box > 0 ? 'learned' : 'met';
}

/** Words to check now: due first (longest overdue), then met-but-never-passed. */
export function checkList(r: LearnRecord, now: number): TermId[] {
	const rows = Object.entries(r.words) as [TermId, LearnedWord][];
	return rows
		.filter(([, w]) => wordStatus(w, now) !== 'learned')
		.sort(([, a], [, b]) => a.dueAt - b.dueAt)
		.map(([id]) => id);
}

/** Two devices: per word the newer record wins, the first meeting is kept. Never drops a word. */
export function mergeLearn(a: unknown, b: unknown): LearnRecord {
	const x = cleanRecord(a) ?? emptyRecord();
	const y = cleanRecord(b) ?? emptyRecord();
	const out: LearnRecord = { v: 1, words: { ...x.words } };
	for (const [id, w] of Object.entries(y.words) as [TermId, LearnedWord][]) {
		const mine = out.words[id];
		out.words[id] = mine ? { ...(w.at > mine.at ? w : mine), metAt: Math.min(w.metAt, mine.metAt) } : w;
	}
	return out;
}
