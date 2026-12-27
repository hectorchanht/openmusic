import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

// DOCS-DRIFT — the claims and shared-code rules that had silently rotted when the first drift
// sweep ran (2026-12-22). Each check reads the real files, so the next drift turns a test red
// instead of waiting for another sweep.
//
// Two kinds of known debt, both self-cleaning:
//  - `it.fails` = drift that exists today. Fixing it turns the test red: make it a plain `it` then.
//  - an exact list = today's exceptions. A new entry is red (reuse the owner / add the gate), and
//    so is a stale one (delete it from the list once fixed).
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
});
