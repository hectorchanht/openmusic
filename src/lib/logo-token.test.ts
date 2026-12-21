import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// design-lint T32 (canon conv-589, Dawn-App-Playbook §E): the logo renders at the surface's
// logo token maximum (--logo-max), with object-fit: contain and no border/frame. One owner:
// the token lives once in app.css; the Logo component reads it and takes no size prop.
// Live judge: `node ~/agent-board/tools/design-lint/lint.js url https://openmusic.lol/ --only T32,T4`.
const read = (p: string) => readFileSync(p, 'utf-8');

describe('LOGO-TOKEN — header logo at --logo-max', () => {
	it('app.css declares --logo-max exactly once, >= 40px floor', () => {
		const css = read('src/app.css');
		const m = [...css.matchAll(/--logo-max:\s*(\d+)px/g)];
		expect(m.length).toBe(1);
		expect(Number(m[0][1])).toBeGreaterThanOrEqual(40);
	});

	it('Logo.svelte sizes from the token, contain-fit, no hardcoded size or frame', () => {
		const logo = read('src/lib/components/Logo.svelte');
		expect(logo).toMatch(/\.logo\s*\{[^}]*height:\s*var\(--logo-max\)/);
		expect(logo).toMatch(/\.logo\s*\{[^}]*object-fit:\s*contain/);
		expect(logo).not.toMatch(/<svg[^>]*\s(width|height)=/);
		expect(logo).not.toMatch(/\$props\(\)/);
		expect(logo).not.toMatch(/\.logo\s*\{[^}]*(border|outline|box-shadow)\s*:/);
	});

	it('no caller passes a per-call logo size', () => {
		expect(read('src/routes/(app)/+page.svelte')).not.toMatch(/<Logo\s+size=/);
	});
});
