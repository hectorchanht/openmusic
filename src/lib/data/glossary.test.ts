import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GLOSSARY, KNOWN_SONGS, TERM_IDS, termKey, type KnownSong } from './glossary';
import { loadAllLocales } from '$lib/i18n';
import { splitGlossary } from '$lib/services/glossary-text';
import { makeQuestion } from '$lib/services/glossary-quiz';
import { GET } from '../../routes/api/glossary/+server';
import { warmModuleGraph } from '$lib/testing/warm-imports';

warmModuleGraph(loadAllLocales); // 15 lazy dictionaries, outside the 5 s test budget

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('GLOSSARY-GATE: one glossary, shared by the sheet, the Academy and siblings', () => {
	it('every word has an example that exists: a listed part of a listed song, or the start', () => {
		expect(GLOSSARY.map((g) => g.id)).toEqual([...TERM_IDS]);
		for (const g of GLOSSARY) {
			const song: KnownSong = KNOWN_SONGS[g.example.song];
			if (g.example.from === 'part') expect(song.parts.map((p) => p.id), g.id).toContain(g.id);
			else expect(['intro', 'bpm', 'onset'], g.id).toContain(g.id);
		}
	});

	it('every word is written in all 15 languages', async () => {
		const dicts = Object.entries(await loadAllLocales());
		expect(dicts).toHaveLength(15);
		for (const [lang, d] of dicts)
			for (const id of TERM_IDS)
				for (const f of ['name', 'def', 'listen'] as const) expect(d[termKey(id, f)]?.trim(), `${lang} ${id}.${f}`).toBeTruthy();
	});

	it('the sheet, the lesson and the Academy list read the same keys and hold no text of their own', () => {
		for (const p of ['src/lib/components/GlossarySheet.svelte', 'src/routes/(app)/academy/+page.svelte', 'src/routes/(app)/academy/[term]/+page.svelte', 'src/lib/components/AcademyCheck.svelte']) {
			const s = read(p);
			expect(s, p).toContain("from '$lib/data/glossary'");
			expect(s, p).toMatch(/termKey\([\w.]+, 'def'\)/);
		}
		// No component may bypass termKey and hard-code one word's text key.
		const files = readdirSync(join(process.cwd(), 'src'), { recursive: true }) as string[];
		for (const f of files.filter((x) => x.endsWith('.svelte'))) expect(read(join('src', f)), f).not.toMatch(/glossary\.\w+\.(name|def|listen)/);
	});

	it('GET /api/glossary serves exactly that text', async () => {
		const res = await GET({ url: new URL('https://x.test/api/glossary') } as never);
		const body = (await res.json()) as { terms: { id: string; lesson: string; text: Record<string, { def: string }> }[] };
		const all = await loadAllLocales();
		expect(body.terms.map((x) => x.id)).toEqual([...TERM_IDS]);
		for (const x of body.terms) expect(x.text['zh-Hant'].def).toBe(all['zh-Hant'][termKey(x.id as never, 'def')]);
		expect(body.terms[0].lesson).toBe('https://x.test/academy/intro');
	});
});

describe('GLOSSARY-GATE: words found in running text', () => {
	const found = (s: string, o = {}) => splitGlossary(s, o).filter((p) => p.id).map((p) => p.id);
	it('keeps the text exactly and prefers the longest word', () => {
		const s = 'The pre-chorus lifts into the Chorus，然後間奏。';
		expect(splitGlossary(s).map((p) => p.text).join('')).toBe(s);
		expect(found(s)).toEqual(['prechorus', 'chorus', 'interlude']);
	});
	it('leaves everyday words alone unless a real music word is beside them', () => {
		expect(found('They met on the bridge, by hook or by crook')).toEqual([]);
		expect(found('After the second verse the bridge arrives')).toEqual(['verse', 'bridge']);
		expect(found('Marca la estrofa, solo cuando')).toEqual(['verse']);
		expect(found('inverse universe')).toEqual([]);
	});
	it('a definition does not link to itself', () => expect(found('chorus and verse', { except: 'chorus' })).toEqual(['verse']));
	it('the section-label descriptions link verse and chorus in every language', async () => {
		for (const [lang, d] of Object.entries(await loadAllLocales())) {
			const names = Object.fromEntries(TERM_IDS.map((id) => [id, d[termKey(id, 'name')]]));
			expect([...new Set(found(d['lyricsSettings.sectionLabelsDesc'], { names, own: true }))].sort(), lang).toEqual(['chorus', 'verse']);
		}
	});
});

describe('GLOSSARY-GATE: check questions', () => {
	it('asks meaning first, then by ear, always with the answer and never a look-alike by ear', () => {
		for (const g of GLOSSARY)
			for (let n = 0; n < 40; n++) {
				expect(makeQuestion(g.id, 0).kind).toBe('meaning');
				const q = makeQuestion(g.id, 1);
				expect(q.kind).toBe(g.kind === 'part' ? 'ear' : 'meaning');
				expect(new Set(q.options).size).toBe(3);
				expect(q.options).toContain(g.id);
				if (g.id === 'chorus') expect(q.options).not.toEqual(expect.arrayContaining(['hook']));
				if (g.id === 'solo') expect(q.options).not.toEqual(expect.arrayContaining(['interlude']));
			}
	});
});
