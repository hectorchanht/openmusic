import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { COVER_RACE_TIERS, PLAYBACK_ORDER } from './sources/source-order';

// DOCS-DRIFT — the claims and shared-code rules that had silently rotted when the first drift
// sweep ran (2026-12-22). Each check reads the real files, so the next drift turns a test red
// instead of waiting for another sweep.
//
// Two kinds of known debt, both self-cleaning:
//  - `it.fails` = drift that exists today. Fixing it turns the test red: make it a plain `it` then.
//  - an exact list = today's exceptions. A new entry is red (reuse the owner / add the gate), and
//    so is a stale one (delete it from the list once fixed).
//
// Second sweep: 2026-12-29 at a86626c1. Duplicate-code count then: 577 clones, 9043 duplicated lines
// (592 clones at the first sweep, 986a8883). The next sweep compares with these.
// Dead-code candidates for the next sweep: `node scripts/drift-scan.mjs`.
const read = (p: string) => readFileSync(p, 'utf-8');
/** Tracked files, not files on disk: an ignored local copy must not hide a link dead for everyone else. */
const tracked = (...paths: string[]) =>
	execFileSync('git', ['ls-files', '--', ...paths], { encoding: 'utf-8' }).split('\n').filter(Boolean);
const sources = () => tracked('src').filter((f) => /\.(ts|svelte)$/.test(f) && existsSync(f));

// README.md is Traditional Chinese (the default a visitor sees), README.en.md English; both make the same claims.
describe.each(['README.md', 'README.en.md'])('DOCS-DRIFT: %s matches the repo', (README) => {
	it.fails('names a Node version that package.json engines accepts', () => {
		const min = Number(JSON.parse(read('package.json')).engines.node.match(/>=(\d+)/)[1]);
		const claimed = Number(read(README).match(/\*\*Node (\d+)\*\*/)?.[1]);
		expect(claimed).toBeGreaterThanOrEqual(min);
	});

	it.fails('every relative link points at a tracked file', () => {
		const links = [...read(README).matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)].map((m) => m[1]);
		expect(links.length).toBeGreaterThan(0);
		expect([...new Set(links)].filter((l) => tracked(l).length === 0)).toEqual([]);
	});

	it.fails('names only the licence that LICENSE carries', () => {
		expect(read('LICENSE')).toContain('PolyForm Noncommercial');
		expect(read(README)).not.toMatch(/Apache/);
	});

	// ccMixter has an adapter and a Settings switch but no mention in either README.
	it.fails('names every music source the app ships', () => {
		const shown: Record<string, string> = {
			gdnetease: 'GD音乐台', suyin: '溯音', fivesing: '5sing', archive: 'Internet Archive', ytmusic: 'YouTube Music'
		};
		const text = read(README).toLowerCase();
		expect(PLAYBACK_ORDER.filter((id) => !text.includes((shown[id] ?? id).toLowerCase()))).toEqual([]);
	});

	// The README says Deezer, then iTunes; the cover race has asked iTunes first since 2026-11-02.
	it.fails('gives the cover sources in the order the cover race asks them', () => {
		const line = read(README).split('\n').find((l) => l.includes('Deezer') && l.includes('iTunes'))!;
		expect(COVER_RACE_TIERS.indexOf('itunes')).toBeLessThan(COVER_RACE_TIERS.indexOf('deezer'));
		expect(line.indexOf('iTunes')).toBeLessThan(line.indexOf('Deezer'));
	});

	// Bilibili and ccMixter play through our own relay too, so YouTube Music is not the one exception.
	it.fails('names every source whose audio plays through our own relay', () => {
		const relayed = PLAYBACK_ORDER.filter((id) =>
			/audioUrl = (?:stream|apiUrl\(`\/api\/\w+\/stream)/.test(read(`src/lib/sources/${id}.ts`))
		);
		expect(relayed).toEqual(expect.arrayContaining(['bilibili', 'ccmixter']));
		const text = read(README);
		const at = text.indexOf('metadata', text.indexOf('- **', text.indexOf('SvelteKit 2')));
		const claim = text.slice(at, text.indexOf('\n- **', at)).toLowerCase();
		expect(claim).toContain('youtube music');
		expect(relayed.filter((id) => !claim.includes(id))).toEqual([]);
	});
});

describe('DOCS-DRIFT: shared primitives and gates', () => {
	it('the placeholder gradient formula lives in cover-gradient.ts (plus three known copies)', () => {
		const FORMULA = 'hsl(${h} 55% 32%)';
		const copies = sources().filter((f) => !f.includes('.test.') && read(f).includes(FORMULA));
		expect(copies.sort()).toEqual([
			'src/lib/components/CompactRow.svelte',
			'src/lib/services/cover-gradient.ts',
			'src/routes/(app)/charts/top/+page.svelte',
			'src/routes/(app)/search/+page.svelte'
		]);
	});

	// combinedSignal() keeps the timeout where AbortSignal.any is missing; the description and voice
	// copies drop it there, so an old WebView waits for ever. A new hand-rolled copy is red.
	it('a caller signal joined to a timeout goes through abort-signal.ts (bar three known copies)', () => {
		const copies = sources().filter((f) => !f.includes('.test.') && f !== 'src/lib/services/abort-signal.ts' && read(f).includes('AbortSignal.any('));
		expect(copies.sort()).toEqual([
			'src/lib/services/description.ts',
			'src/lib/sources/joox.ts',
			'src/lib/stores/voice.svelte.ts'
		]);
	});

	// Fixed once (dc8f57c3), back since 65cd94e6 flipped the defaults: a comment that repeats the value rots.
	it('no adapter comment states the opposite enabledByDefault (bar two known ones)', () => {
		const wrong = PLAYBACK_ORDER.filter((id) => {
			const text = read(`src/lib/sources/${id}.ts`);
			const value = text.match(/^\tenabledByDefault: (true|false)/m)![1];
			return [...text.matchAll(/^\s*(?:\/\/|\*).*enabledByDefault: (true|false)/gm)].some((m) => m[1] !== value);
		});
		expect([...wrong].sort()).toEqual(['fivesing', 'jamendo']);
	});

	it('every test suite named *-GATE runs in the deploy gate (test:gate), bar the known gaps', () => {
		const manifest: string = JSON.parse(read('package.json')).scripts['test:gate'];
		const names = manifest.match(/-t '([^']+)'/)![1].split('|');
		const gates = new Set<string>();
		for (const f of sources().filter((f) => f.endsWith('.test.ts'))) {
			for (const m of read(f).matchAll(/describe\(\s*['"`]([A-Z][A-Z-]*-GATE)\b/g)) gates.add(m[1]);
		}
		expect(gates.size).toBeGreaterThan(5);
		expect([...gates].filter((g) => !names.includes(g)).sort()).toEqual([
			'ALBCOVER-GATE',
			'PIPELINE-GATE',
			'SCRIM-GATE',
			'URL-STUB-GATE',
			'VIRTUAL-GATE'
		]);
	});

	// CLAUDE.md, AGENTS.md and most of docs/ left the public tree in c4dacc1b (2026-11-20), but comments
	// still send the reader there for the reason behind a rule. New code must state the reason itself.
	it('comments that cite a rule file this repo does not carry only get fewer', () => {
		expect(tracked('CLAUDE.md', 'AGENTS.md')).toEqual([]);
		const citing = tracked('src', 'scripts', '.github').filter(
			(f) => /\.(ts|svelte|mjs|yml)$/.test(f) && f !== 'src/lib/docs-drift.test.ts' && existsSync(f) && /(CLAUDE|AGENTS)\.md/.test(read(f))
		);
		expect(citing.length).toBeGreaterThan(0);
		expect(citing.length).toBeLessThanOrEqual(29);
	});

	it('every docs/*.md path named in code is tracked, bar the known dead one', () => {
		const dead = new Set<string>();
		for (const f of tracked('src', 'scripts', '.github').filter((f) => /\.(ts|svelte|mjs|yml)$/.test(f) && existsSync(f))) {
			if (f === 'src/lib/docs-drift.test.ts') continue;
			for (const m of read(f).matchAll(/(?<![\w/-])docs\/[\w./-]+\.md/g)) if (tracked(m[0]).length === 0) dead.add(`${f} -> ${m[0]}`);
		}
		expect([...dead]).toEqual(['scripts/yt-doctor.mjs -> docs/spikes/tubehaus-2026-12-06.md']);
	});

	// The names check above is not enough: `test:gate` also lists files, and a suite in an unlisted file
	// never runs in the gate although its name is there.
	it('every file with a gated *-GATE suite is listed in test:gate, bar the known gaps', () => {
		const manifest: string = JSON.parse(read('package.json')).scripts['test:gate'];
		const names = manifest.match(/-t '([^']+)'/)![1].split('|');
		const listed = manifest.split(/\s+/);
		const missing = sources().filter(
			(f) =>
				f.endsWith('.test.ts') &&
				!listed.includes(f) &&
				[...read(f).matchAll(/describe\(\s*['"`]([A-Z][A-Z-]*-GATE)\b/g)].some((m) => names.includes(m[1]))
		);
		expect(missing.sort()).toEqual([
			'src/lib/services/glossary-listen.svelte.test.ts',
			'src/routes/api/ai-models/server.test.ts'
		]);
	});
});
