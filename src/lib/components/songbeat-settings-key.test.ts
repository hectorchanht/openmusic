import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SONGBEAT_SETTINGS_KEY } from '$lib/services/songbeat';

// gapfinder 2026-12-05: SONGBEAT_SETTINGS_KEY was exported but NpGame hand-typed the same string
// twice. One owner per fact: NpGame persists through the constant, and the value never changes
// (a new key would orphan every player's saved settings).
describe('SongBeat settings key has one owner', () => {
	it('keeps the persisted key stable', () => {
		expect(SONGBEAT_SETTINGS_KEY).toBe('openmusic:songbeat:v1');
	});
	it('NpGame reads and writes settings through the constant, never a literal', () => {
		const src = readFileSync(resolve(__dirname, 'NpGame.svelte'), 'utf8');
		expect(src).not.toMatch(/['"]openmusic:songbeat:v1['"]/);
		expect(src).toMatch(/lsGet\(SONGBEAT_SETTINGS_KEY\)/);
		expect(src).toMatch(/lsSet\(SONGBEAT_SETTINGS_KEY,/);
	});
});
