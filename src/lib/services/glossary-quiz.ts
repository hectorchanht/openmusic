// openmusic-academy-tap-to-define — one check question for a word. PURE (the caller passes `rand`).
import { GLOSSARY, getTerm, type TermId } from '$lib/data/glossary';

/** Words an honest listener could also pick for the same passage: never offered side by side. */
const ALIKE: readonly (readonly TermId[])[] = [
	['chorus', 'hook', 'refrain'],
	['interlude', 'solo', 'intro', 'outro'],
	['verse', 'refrain', 'bridge'],
	['bpm', 'onset']
];

export interface Question {
	id: TermId;
	/** `ear`: play the part, name it. `meaning`: read the definition, name it. */
	kind: 'ear' | 'meaning';
	options: TermId[];
}

/** First check of a word asks its meaning; once passed, a song part is asked by ear. */
export function makeQuestion(id: TermId, box: number, rand: () => number = Math.random): Question {
	const kind = box > 0 && getTerm(id).kind === 'part' ? 'ear' : 'meaning';
	const alike = new Set(ALIKE.filter((g) => g.includes(id)).flat());
	const pool = GLOSSARY.map((g) => g.id).filter((x) => x !== id && (kind === 'meaning' || (!alike.has(x) && getTerm(x).kind === 'part')));
	const options = [id];
	while (options.length < 3) options.push(...pool.splice(Math.floor(rand() * pool.length), 1));
	return { id, kind, options: options.map((o) => [rand(), o] as const).sort((a, b) => a[0] - b[0]).map(([, o]) => o) };
}
