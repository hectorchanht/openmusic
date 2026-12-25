// openmusic-academy-tap-to-define — find glossary words inside running text. PURE.
import { GLOSSARY, type TermId } from '$lib/data/glossary';

export type TextPiece = { text: string; id?: TermId };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** Longest alias first, so "pre-chorus" wins over "chorus". Spaced scripts need word edges. */
function build(names: Partial<Record<TermId, string>>) {
	const words = new Map<string, TermId>();
	for (const g of GLOSSARY) for (const a of g.aliases) words.set(a, g.id);
	// The name on screen wins over another language's alias: in French and German "refrain" IS the chorus.
	for (const g of GLOSSARY) {
		const name = (names[g.id] ?? '').trim().toLowerCase();
		if (name && (!g.everyday || CJK.test(name))) words.set(name, g.id);
	}
	const alt = [...words.keys()]
		.sort((a, b) => b.length - a.length)
		.map((w) => (CJK.test(w) ? esc(w) : `(?<![\\p{L}\\p{M}\\p{N}])${esc(w)}(?![\\p{L}\\p{M}\\p{N}])`));
	return { words, re: new RegExp(alt.join('|'), 'giu') };
}

/**
 * Split `text` into plain runs and glossary words; joined back together the pieces are `text`
 * exactly. `names` = the localized names on screen. `except` = the word being explained (a
 * definition does not link to itself). An everyday word ("bridge") counts only beside an
 * unmistakable music word; in the app's own copy (`own`) it never does, unless in Han script.
 */
export function splitGlossary(
	text: string,
	opts: { names?: Partial<Record<TermId, string>>; except?: TermId; own?: boolean } = {}
): TextPiece[] {
	const { words, re } = build(opts.names ?? {});
	const hits = [...text.matchAll(re)].map((m) => ({ at: m.index, text: m[0], id: words.get(m[0].toLowerCase()) as TermId }));
	const everyday = new Set(GLOSSARY.filter((g) => g.everyday).map((g) => g.id));
	const loose = (h: TextPiece) => everyday.has(h.id as TermId) && !CJK.test(h.text);
	const sure = !opts.own && hits.some((h) => !loose(h));
	const out: TextPiece[] = [];
	let pos = 0;
	for (const h of hits) {
		if (h.id === opts.except || (!sure && loose(h))) continue;
		if (h.at > pos) out.push({ text: text.slice(pos, h.at) });
		out.push({ text: h.text, id: h.id });
		pos = h.at + h.text.length;
	}
	if (pos < text.length) out.push({ text: text.slice(pos) });
	return out;
}
