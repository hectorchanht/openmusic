// Toast border = the app's accent (Hector 2026-11-23 03:05, Dawn-wide). NO SILENT BREAKAGE:
// these pins FAIL if the shared `.toast-accent` rule stops drawing a visible border in the
// live accent, if either toast surface stops wearing it, or if a toast draws its own edge.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf-8');
const host = readFileSync('src/lib/components/ToastHost.svelte', 'utf-8');
const layout = readFileSync('src/routes/(app)/+layout.svelte', 'utf-8');

const rule = (src: string, sel: string) => {
	const m = new RegExp(`(?:^|\\n)\\s*${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(src);
	return m ? m[1] : null;
};

describe('toast border is the accent colour, defined once', () => {
	it('app.css defines .toast-accent with a visible solid border in --color-primary', () => {
		const body = rule(css, '.toast-accent');
		expect(body).not.toBeNull();
		expect(body).toMatch(/border:\s*[1-9][\d.]*px\s+solid\s+var\(--color-primary\)/);
	});
	it('exactly one definition of .toast-accent', () => {
		expect(css.match(/\.toast-accent\s*\{/g)?.length).toBe(1);
	});
	it('ToastHost toast wears it', () => {
		expect(host).toMatch(/class="toast toast-accent"/);
	});
	it('+layout notice toast wears it', () => {
		expect(layout).toMatch(/class="notice-toast toast-accent"/);
	});
	it('no toast draws its own border', () => {
		for (const [src, sel] of [[host, '.toast'], [layout, '.notice-toast']] as const) {
			const body = rule(src, sel) ?? '';
			expect(body).not.toMatch(/border(-color)?\s*:/);
		}
	});
});
