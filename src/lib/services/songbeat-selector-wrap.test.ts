import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// quick-261224-selector-wrap (Hector 2026-12-24 iPad fullscreen screenshot:
// selector panel edge-to-edge, single squeezed row, controls clipped).
// Root cause: .selectors was missing from the immersive max-width family
// (hud/lyric/skin capped, selectors not), controls were 28px, sliders
// fixed 110px. Pin: grouped wrapping rows, centred cap, 44px targets,
// flexible sliders — content never overflows the panel (NO STRETCH).

const game = readFileSync('src/lib/components/NpGame.svelte', 'utf8');
const css = game.slice(game.indexOf('<style>'));
const rule = (sel: string) => {
	const m = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}'));
	return m?.[1] ?? '';
};

describe('SONGBEAT-SELECTOR-WRAP-GATE (quick-261224-selector-wrap)', () => {
	it('selector controls are grouped into logical wrapping rows', () => {
		for (const g of ['mode', 'play', 'tune']) expect(game).toContain(`data-sel-group="${g}"`);
		expect(rule('.toolbar')).toContain('flex-direction: column');
		expect(rule('.sel-group')).toContain('flex-wrap: wrap');
		expect(rule('.sel-group')).toContain('min-width: 0');
	});

	it('panel is width-capped and centred, never edge-to-edge', () => {
		const sel = rule('.selectors');
		expect(sel).toContain('max-width: min(880px, 100%)');
		expect(sel).toContain('margin-inline: auto');
		expect(sel).toContain('box-sizing: border-box');
	});

	it('every selector control keeps a 44px touch target', () => {
		expect(rule('.seg button')).toContain('min-height: 44px');
		expect(rule('.toggle')).toContain('min-height: 44px');
		expect(css).toMatch(/\.seg button\.icon-btn[^{]*\{[^}]*min-width: 44px; min-height: 44px/);
		expect(rule('.selectors-toggle')).toContain('width: 44px; height: 44px');
	});

	it('sliders flex with a usable floor instead of a fixed squeezed width', () => {
		expect(rule('.slider')).toContain('flex: 1 1 200px');
		expect(rule('.slider')).toContain('min-width: 0');
		expect(rule('.slider input')).toContain('min-width: 110px');
		expect(rule('.slider input')).not.toMatch(/(^|;)\s*width: 110px/);
	});

	it('no hidden horizontal scroll escape hatch on the panel', () => {
		expect(rule('.selectors')).not.toContain('overflow-x');
		expect(rule('.toolbar')).not.toContain('overflow-x');
	});
});
