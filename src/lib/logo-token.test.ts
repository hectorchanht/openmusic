import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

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

// Canon conv-686/687 (design-lint T38): an app icon is one field to the edge. No clear or dark corners,
// the launcher cuts its own shape. Rebuild the PNGs with `pnpm icons`.
/** Top-left pixel of an 8-bit PNG: every row filter leaves it as stored, so no decoder is needed. */
function firstPixel(file: string) {
	const png = readFileSync(file);
	expect(png[24], `${file} bit depth`).toBe(8);
	const channels = ({ 2: 3, 6: 4 } as Record<number, number>)[png[25]];
	expect(channels, `${file} is RGB or RGBA`).toBeDefined();
	const idat: Buffer[] = [];
	for (let at = 8; at < png.length; ) {
		const len = png.readUInt32BE(at);
		if (png.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
		at += len + 12;
	}
	const px = [...inflateSync(Buffer.concat(idat)).subarray(1, 1 + channels)];
	return { rgb: px.slice(0, 3), alpha: px[3] ?? 255 };
}

describe('LOGO-TOKEN — app icons have one field to the edge', () => {
	it.each(['static/favicon.svg', 'static/icon-maskable.svg'])('%s fills its viewBox with square corners', (file) => {
		const svg = read(file);
		const size = svg.match(/viewBox="0 0 (\d+) \1"/)?.[1];
		const rect = svg.match(/<rect[^>]*>/)?.[0] ?? '';
		expect(rect).toContain(`width="${size}" height="${size}"`);
		expect(rect).not.toMatch(/\s(rx|ry|x|y)=/);
	});

	it.each(['icon-192', 'icon-512', 'icon-maskable-192', 'icon-maskable-512'])('%s.png has the teal field in its corner', (name) => {
		const { rgb, alpha } = firstPixel(`static/icons/${name}.png`);
		expect(alpha).toBe(255);
		[0x0a, 0xba, 0xb5].forEach((want, i) => expect(Math.abs(rgb[i] - want), `channel ${i}: ${rgb}`).toBeLessThanOrEqual(8));
	});

	it('the boot splash rounds the square favicon itself', () => {
		expect(read('src/app.html')).toMatch(/#om-splash img \{[^}]*border-radius: 25%/);
	});
});
