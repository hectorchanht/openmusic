import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

// Canon conv-676 (one shared button source, every button looks like one) and conv-677 (no action
// behind a gesture only). Fleet judge: `node ~/agent-board/tools/design-lint/lint.js check <repo>`,
// rules T36 / T37 — this is the in-repo half, so a second button style fails before it ships.
const read = (p: string) => readFileSync(p, 'utf-8');
const css = read('src/lib/buttons.css').replace(/\/\*[\s\S]*?\*\//g, '');
const pages = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.svelte')).map((f) => `src/${f}`);

const PAINT = /(?:^|;)\s*(?:background(?:-color|-image)?|border(?:-(?:top|right|bottom|left|color))?|box-shadow)\s*:(?!\s*(?:none|0|transparent|inherit)\s*(?:;|$))/;
// components with a rule set of their own (design-lint keeps the same list)
const OTHER = /card|tile|row|item|tab|chip|pill|switch|toggle|option|cell|thumb|swatch|link|track|slider|backdrop|overlay|scrim/;
const STATE = /:(?:hover|focus|active|disabled|before|after|not|:)|\[/;

/** Class lists of a file's buttons. Attribute values may hold `>` (arrow functions), so quotes/braces are skipped. */
function buttons(src: string): string[][] {
	const markup = src.replace(/<style[\s\S]*<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '');
	return [...markup.matchAll(/<button\b((?:"[^"]*"|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|[^>"{])*)>/g)].map((m) =>
		(m[1].match(/\bclass="([^"]*)"/)?.[1] ?? '').replace(/\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean)
	);
}

function painted(src: string): string[] {
	const style = (src.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? '').replace(/\/\*(?!\s*design-lint: skip T36)[\s\S]*?\*\//g, '');
	const worn = buttons(src);
	const out: string[] = [];
	for (const [, selectors, body] of style.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
		if (body.includes('design-lint: skip T36') || !PAINT.test(body)) continue;
		for (const sel of selectors.split(',')) {
			const last = sel.trim().split(/[\s>+~]+/).pop() ?? '';
			if (STATE.test(last)) continue;
			const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
			if (classes.some((c) => OTHER.test(c))) continue;
			if (classes.length ? worn.some((w) => classes.every((c) => w.includes(c))) : last === 'button') out.push(sel.trim());
		}
	}
	return out;
}

describe('AFFORDANCE T36 — one button source', () => {
	it('the scanner sees a bespoke button style', () => {
		expect(painted('<button class="x" onclick={() => go()}>a</button><style>.x { color: red; background: var(--a); }</style>')).toEqual(['.x']);
		expect(painted('<button>a</button><style>.bar button { border: 1px solid red; }</style>')).toEqual(['.bar button']);
		expect(painted('<button class="x">a</button><style>.x { background: none; border: none; } .x:hover { background: red; }</style>')).toEqual([]);
	});

	it('no component paints a button outside buttons.css', () => {
		expect(pages.length).toBeGreaterThan(80);
		expect(pages.flatMap((p) => painted(read(p)).map((s) => `${p} ${s}`))).toEqual([]);
	});

	it('every btn-* class in use has a rule, and every look is in use', () => {
		const defined = new Set([...css.matchAll(/\.(btn-[\w-]+)/g)].map((m) => m[1]));
		const used = new Set(pages.flatMap((p) => [...read(p).replace(/<style[\s\S]*<\/style>/, '').matchAll(/(?:class="[^"]*?|class:|\s)(btn-[\w-]+)/g)].map((m) => m[1])));
		used.delete('btn-ax'); // layout hook on an Astryx Button, not a look
		expect([...used].filter((c) => !defined.has(c))).toEqual([]);
		expect([...defined].filter((c) => !used.has(c))).toEqual([]);
	});

	it('the root layout loads it', () => {
		expect(read('src/routes/+layout.svelte')).toContain('import "$lib/buttons.css"');
	});
});

describe('AFFORDANCE T37 — no hidden-only action', () => {
	const C = 'src/lib/components/';
	it('Up Next, Related and the player bar draw a menu button beside the long-press', () => {
		expect(read(C + 'NpUpNext.svelte')).toMatch(/<button class="row-menu" aria-label=\{t\('menu\.options'\)\}[^>]*onclick=\{\(\) => rowMenu\(track\)\}/);
		expect(read(C + 'NpRelated.svelte')).toMatch(/<button class="row-menu" aria-label=\{t\('menu\.options'\)\}[^>]*onclick=\{\(\) => onMenu\(track\)\}/);
		expect(read(C + 'Nowbar.svelte')).toMatch(/class="np-more"\s+aria-label=\{t\("menu\.options"\)\}\s+aria-haspopup="dialog"\s+onclick=\{openBarMenu\}/);
	});

	it('swipe-left "remove" is a button in the Up Next row menu, never for the playing song', () => {
		expect(read(C + 'NpUpNext.svelte')).toContain('onMenu(track, track.uid === player.current?.uid ? undefined : () => queueSwipeRemove(track))');
		expect(read(C + 'NowPlaying.svelte')).toMatch(/<TrackMenu track=\{menuTrack\}[^\n]*onremove=\{menuRemove\}/);
		expect(read(C + 'TrackMenu.svelte')).toMatch(/\{#if onremove\}[\s\S]{0,120}onclick=\{removeFromUpNext\}>\{t\('menu\.removeFromQueue'\)\}/);
	});
});
