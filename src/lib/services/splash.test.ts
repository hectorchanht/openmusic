import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dismissSplash, SPLASH_ID } from './splash';

// openmusic-pilot-fixes-2026-11-30 #3: cold start showed ~5s of blank dark screen (pilot run 4,
// malik, Pixel 7). The boot splash must paint before ANY script and leave once the shell mounts.
const html = readFileSync('src/app.html', 'utf-8');

describe('boot splash in app.html', () => {
	it('is markup that sits BEFORE the SvelteKit body placeholder (paints on the first frame)', () => {
		const at = html.indexOf(`id="${SPLASH_ID}"`);
		expect(at).toBeGreaterThan(html.indexOf('<body'));
		expect(at).toBeLessThan(html.indexOf('<div style="display: contents">'));
	});
	it('styles itself inline — no stylesheet or script needed to show it', () => {
		const block = html.slice(html.indexOf(`id="${SPLASH_ID}"`), html.indexOf('<div style="display: contents">'));
		expect(block).toMatch(/#om-splash\s*\{[^}]*position:\s*fixed/);
		expect(block).not.toMatch(/<script/);
		expect(block).toMatch(/prefers-reduced-motion/);
	});
	it('the root layout retires it on mount', () => {
		const root = readFileSync('src/routes/+layout.svelte', 'utf-8');
		expect(root).toMatch(/import \{ dismissSplash \} from "\$lib\/services\/splash"/);
		expect(root).toMatch(/onMount\(\(\) => \{\s*dismissSplash\(\);/);
	});
});

describe('dismissSplash', () => {
	it('fades then removes the node', () => {
		const calls: string[] = [];
		const el = { classList: { add: (c: string) => calls.push('add:' + c) }, remove: () => calls.push('remove') };
		let pending: (() => void) | null = null;
		const ok = dismissSplash({ getElementById: (id) => (id === SPLASH_ID ? el : null) }, (fn) => (pending = fn));
		expect(ok).toBe(true);
		expect(calls).toEqual(['add:om-splash-out']);
		pending!();
		expect(calls).toEqual(['add:om-splash-out', 'remove']);
	});
	it('is a no-op when the splash is already gone or there is no document', () => {
		expect(dismissSplash({ getElementById: () => null })).toBe(false);
		expect(dismissSplash(undefined)).toBe(false);
	});
});
