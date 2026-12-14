import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

// quick-261213-popfeel (Hector 2026-12-13): judgment feedback flashed too briefly —
// every skin/mode pop holds longer and fades out rising, never a 0.7s blink.
describe('judgment pop feel', () => {
	const files = readdirSync('src/lib/components').filter((f) => f.startsWith('SongBeat') && f.endsWith('.svelte'));
	it('all skins/modes use the 1.4s hold + fade-out pop', () => {
		const withPop = files.filter((f) => readFileSync(`src/lib/components/${f}`, 'utf-8').includes('popfade'));
		expect(withPop.length).toBeGreaterThanOrEqual(12);
		for (const f of withPop) {
			const src = readFileSync(`src/lib/components/${f}`, 'utf-8');
			expect(src, f).toContain('animation: popfade 1.4s');
			expect(src, f).not.toContain('popfade 0.7s');
			expect(src, f).toContain('55% { opacity: 1');
		}
	});
});
