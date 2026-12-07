import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// openmusic-pilot-fixes-2026-11-30 #6 (pilot run 4, malik): a marquee title's still frame showed a
// glyph cut in half at the left edge and no ellipsis at the right. The clip element must mask its
// edges in step with the scroll, also under the app's reduce-motion setting.
const css = readFileSync('src/app.css', 'utf-8');

describe('marquee edges fade instead of hard-clipping a glyph', () => {
	it('the clip element (.marquee-on) carries an edge mask driven by two registered lengths', () => {
		expect(css).toMatch(/@property --mq-fade-l \{[^}]*syntax: '<length>'/);
		expect(css).toMatch(/@property --mq-fade-r \{[^}]*syntax: '<length>'/);
		const rule = css.match(/\n\.marquee-on \{([^}]*)\}/)?.[1] ?? '';
		expect(rule).toMatch(/mask-image: var\(--mq-mask\)/);
		expect(rule).toMatch(/-webkit-mask-image: var\(--mq-mask\)/);
		expect(rule).toMatch(/--mq-mask: linear-gradient\(to right, transparent 0, #000 var\(--mq-fade-l\), #000 calc\(100% - var\(--mq-fade-r\)\), transparent 100%\)/);
	});
	it('the fade runs on the same clock as the scroll (same duration var, linear, alternate)', () => {
		expect(css).toMatch(/\n\.marquee-on \{[^}]*animation: marquee-fade var\(--marquee-dur, 8s\) linear infinite alternate;/);
		expect(css).toMatch(/\.marquee-on \.marquee-inner \{[^}]*animation: marquee-scroll var\(--marquee-dur, 8s\) linear infinite alternate;/);
	});
	it('holding at the start fades only the trailing edge; at the end only the leading edge', () => {
		const kf = css.match(/@keyframes marquee-fade \{([\s\S]*?)\n\}/)?.[1] ?? '';
		expect(kf).toMatch(/0%, 25% \{ --mq-fade-l: 0px; --mq-fade-r: 16px; \}/);
		expect(kf).toMatch(/75%, 100% \{ --mq-fade-l: 16px; --mq-fade-r: 0px; \}/);
	});
	it('RTL mirrors the mask; reduce-motion keeps the fade running with the scroll', () => {
		expect(css).toMatch(/:root\[dir='rtl'\] \.marquee-on \{\s*--mq-mask: linear-gradient\(to left/);
		const blanket = css.indexOf(':root[data-reduce-motion] *:not(.motion-always),');
		const reassert = css.indexOf(':root[data-reduce-motion] .marquee-on {');
		expect(blanket).toBeGreaterThan(0);
		expect(reassert).toBeGreaterThan(blanket);
	});
});
