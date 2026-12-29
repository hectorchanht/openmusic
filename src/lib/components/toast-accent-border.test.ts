// Toast border = the app's accent (Hector 2026-11-23 03:05, Dawn-wide). NO SILENT BREAKAGE:
// these pins FAIL if the shared `.toast-accent` rule stops drawing a visible border in the
// live accent, if either toast surface stops wearing it, or if a toast draws its own edge.
// Runs before every deploy: src/lib/deploy-gate-wiring.test.ts imports this file and `pnpm test:gate`
// selects the DEPLOY-GATE names below. Keep both. (Until 2026-12-28 only the full suite ran it.)
// The runtime half (applyTheme() writes --color-primary) is pinned in stores/settings-persist.svelte.test.ts.
import { describe, it, expect } from 'vitest';
import { globSync, readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf-8');
const host = readFileSync('src/lib/components/ToastHost.svelte', 'utf-8');
const layout = readFileSync('src/routes/(app)/+layout.svelte', 'utf-8');

const rule = (src: string, sel: string) => {
	const m = new RegExp(`(?:^|\\n)\\s*${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(src);
	return m ? m[1] : null;
};

describe('DEPLOY-GATE TOAST-ACCENT: toast border is the accent colour, defined once', () => {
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

// Ways the edge could vanish with the pins above still green (found by mutation, 2026-12-28):
// a border longhand, a later declaration in the same rule, a variant selector such as
// .notice-toast.sticky, or a new toast surface that never wears the class.
const rules = (style: string) =>
	[...style.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
/** Border declarations that change the edge (border-radius does not). */
const edges = (body: string) => body.match(/(?<![\w-])border(?!-radius|-[\w-]*-radius)[\w-]*\s*:[^;]*/g) ?? [];
/** The toast box itself is what the selector styles, not a child such as `.toast .act`. */
const stylesToast = (sel: string) =>
	sel.split(',').some((one) => /\.([\w-]+-)?toast(-accent)?(?![\w-])/.test(one.trim().split(/[\s>+~]+/).pop() ?? ''));

describe('DEPLOY-GATE TOAST-ACCENT: toast border cannot be undone another way', () => {
	const files = globSync('src/**/*.svelte').map((file) => ({ file, src: readFileSync(file, 'utf-8') }));

	it('.toast-accent has one border declaration and nothing after it overrides it', () => {
		expect(edges(rule(css, '.toast-accent') ?? '')).toHaveLength(1);
	});
	it('no other toast rule, variant or longhand sets a border, in app.css or any component', () => {
		const sheets = [{ file: 'src/app.css', style: css }, ...files.map(({ file, src }) => ({ file, style: src.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '' }))];
		const seen = sheets.flatMap(({ file, style }) =>
			rules(style).filter((r) => stylesToast(r.sel) && !(file === 'src/app.css' && r.sel === '.toast-accent')).map((r) => ({ file, ...r }))
		);
		expect(seen.map((r) => r.sel)).toEqual(expect.arrayContaining(['.toast', '.notice-toast', '.notice-toast.sticky']));
		expect(seen.filter((r) => edges(r.body).length).map((r) => `${r.file} ${r.sel}`)).toEqual([]);
	});
	it('every element with a toast class wears toast-accent', () => {
		const worn = files.flatMap(({ file, src }) =>
			[...src.matchAll(/\sclass="([^"]*)"/g)]
				.map((m) => m[1].split(/\s+/))
				.filter((c) => c.some((name) => /^([\w-]+-)?toast$/.test(name)))
				.map((c) => ({ file, c }))
		);
		expect(worn.length).toBeGreaterThanOrEqual(2);
		expect(worn.filter(({ c }) => !c.includes('toast-accent')).map(({ file, c }) => `${file} ${c.join(' ')}`)).toEqual([]);
	});
});
