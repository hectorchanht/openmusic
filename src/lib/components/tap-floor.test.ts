import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// openmusic-pilot-fixes-2026-11-30 #1 + #2 (mobile-agent-testers pilot run 4, persona malik,
// Pixel 7): 23 Home targets measured under 48dp, and the floating mic covered row kebabs, result
// rows and the Settings text-size slider. Both are CSS facts, so this pins them at the source:
// break one and this file fails.
const read = (p: string) => readFileSync(p, 'utf-8');

/** The declaration block of the FIRST rule whose selector list starts with `selector`. */
function block(css: string, selector: string): string {
	const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const m = css.match(new RegExp(`(^|\\n)\\s*${esc}\\s*(,[^{]*)?\\{([^}]*)\\}`));
	if (!m) throw new Error(`no rule for ${selector} — selector moved? update this test`);
	return m[3];
}

describe('#1 Android 48dp touch floor — the element BOX meets it (a11y node bounds)', () => {
	it('app.css owns the one --tap-min token at 48px', () => {
		expect(read('src/app.css')).toMatch(/--tap-min:\s*48px;/);
	});

	const cases: [string, string, string[]][] = [
		['src/routes/(app)/+page.svelte', 'Home: Randomize, See-all header', ['.more', '.subhead-nav']],
		['src/lib/components/HomeHeader.svelte', 'Home header: Settings gear', ['.gear']],
		['src/lib/components/SponsoredStrip.svelte', 'Home: Tip jar pill', ['.tip-btn']],
		['src/lib/components/CompactRow.svelte', 'Home shelf rows + ⋮ Options', ['.crow-wrap', '.crow', '.opt']],
		['src/routes/(app)/+layout.svelte', 'bottom tab bar tabs', ['.tab']],
		['src/lib/components/VoiceButton.svelte', 'docked voice button', ['.voice-fab']]
	];
	for (const [file, what, selectors] of cases) {
		for (const sel of selectors) {
			it(`${what}: ${sel} sizes to var(--tap-min)`, () => {
				const b = block(read(file), sel);
				expect(b, `${sel} in ${file}`).toMatch(/(min-)?(height|width):\s*var\(--tap-min\)/);
				// no hard-coded sub-48 box left behind
				expect(b).not.toMatch(/(^|[^-])(min-)?height:\s*(3\d|4[0-7])px/);
			});
		}
	}

	it('visual size stays: background-clip comes AFTER any background shorthand (which resets it)', () => {
		// .gear and .more take their paint, clip included, from the one button source (buttons.css).
		const home = read('src/routes/(app)/+page.svelte');
		const header = read('src/lib/components/HomeHeader.svelte');
		expect(header).toMatch(/class="gear btn-bare"/);
		expect(home).toMatch(/class="more btn-ring"/);
		for (const [src, sel] of [[header, '.gear'], [home, '.more']]) expect(block(src, sel), `${sel} repaints over its clip`).not.toMatch(/background:/);
		for (const [file, sel] of [['src/lib/components/SponsoredStrip.svelte', '.tip-btn'], ['src/lib/buttons.css', '.btn-bare'], ['src/lib/buttons.css', '.btn-ring']]) {
			const b = block(read(file), sel);
			const clip = b.lastIndexOf('background-clip: padding-box');
			expect(clip, `${sel} keeps background-clip`).toBeGreaterThan(-1);
			expect(b.lastIndexOf('background:'), `${sel}: background shorthand after background-clip`).toBeLessThan(clip);
		}
	});

	it('no ::after halo stands in for the hit box on the fixed Home targets any more', () => {
		const home = read('src/routes/(app)/+page.svelte');
		expect(read('src/lib/components/HomeHeader.svelte')).not.toMatch(/\.gear::after/);
		expect(home).not.toMatch(/\.more::after/);
		expect(read('src/lib/components/SponsoredStrip.svelte')).not.toMatch(/\.tip-btn::after/);
	});
});

describe('#2 the voice button never floats over the page', () => {
	it('VoiceButton is not position:fixed', () => {
		expect(block(read('src/lib/components/VoiceButton.svelte'), '.voice-fab')).not.toMatch(/position:\s*fixed/);
	});
	it('the layout mounts it INSIDE <nav class="tabbar">, and nowhere else', () => {
		const layout = read('src/routes/(app)/+layout.svelte');
		const nav = layout.slice(layout.indexOf('<nav class="tabbar"'), layout.indexOf('</nav>'));
		expect(nav).toContain('<VoiceButton />');
		expect(layout.split('<VoiceButton />').length - 1).toBe(1);
	});
});
