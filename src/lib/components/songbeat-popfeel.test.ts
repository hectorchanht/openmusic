import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

// quick-261213-popfeel (Hector 2026-12-13): judgment feedback flashed too briefly —
// every skin/mode pop holds longer and fades out rising, never a 0.7s blink.
describe('judgment pop feel', () => {
	const files = readdirSync('src/lib/components').filter((f) => f.startsWith('SongBeat') && f.endsWith('.svelte'));
	it('all skins/modes use the shared Feel kit 1.4s hold + fade-out pop', () => {
		// quick-261223-feel: the pop lives ONCE in SongBeatFeel; skins render it.
		const feel = readFileSync('src/lib/components/SongBeatFeel.svelte', 'utf-8');
		expect(feel).toContain('animation: popfade 1.4s');
		expect(feel).not.toContain('popfade 0.7s');
		expect(feel).toContain('55% { opacity: 1');
		const skins = files.filter((f) => f !== 'SongBeatPadIcon.svelte' && f !== 'SongBeatFeel.svelte');
		expect(skins.length).toBeGreaterThanOrEqual(12);
		for (const f of skins) expect(readFileSync(`src/lib/components/${f}`, 'utf-8'), f).toContain('SongBeatFeel');
	});
});
