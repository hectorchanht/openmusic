import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	parseSongBeatSettings,
	serializeSongBeatSettings,
	DEFAULT_SONGBEAT_SETTINGS
} from './songbeat';

// quick-261223-upnext (Hector 2026-12-23: "Allow to hide up next list so the
// game field can take more space and centered"): on split layouts the Up Next
// column hides while the game tab is open; the playfield expands + centres.
// Shown state restores the previous layout exactly; preference persists in the
// existing SongBeat settings record; default OFF = today's layout.

const np = readFileSync('src/lib/components/NowPlaying.svelte', 'utf8');
const game = readFileSync('src/lib/components/NpGame.svelte', 'utf8');

describe('SONGBEAT-HIDE-UPNEXT-GATE (quick-261223-upnext)', () => {
	it('preference persists in SongBeat settings, default shown, garbage falls back', () => {
		expect(DEFAULT_SONGBEAT_SETTINGS.hideUpNext).toBe(false);
		const s = parseSongBeatSettings(
			serializeSongBeatSettings({ ...DEFAULT_SONGBEAT_SETTINGS, hideUpNext: true })
		);
		expect(s.hideUpNext).toBe(true);
		expect(parseSongBeatSettings(JSON.stringify({ hideUpNext: 'yes' })).hideUpNext).toBe(false);
		expect(parseSongBeatSettings(null).hideUpNext).toBe(false);
		// Old stored records (pre-field) keep the shown layout.
		expect(parseSongBeatSettings(JSON.stringify({ skin: 'round' })).hideUpNext).toBe(false);
	});

	it('toggle lives in the game HUD top area, 44px, state one-to-one, split only', () => {
		expect(game).toContain('class="upnext-toggle"');
		expect(game).toContain('{#if canHideUpNext}');
		expect(game).toContain('aria-pressed={beat.hideUpNext}');
		expect(game).toContain("beat.hideUpNext ? 'songbeat.showUpNext' : 'songbeat.hideUpNext'");
		expect(game).toContain('PanelLeftOpen');
		expect(game).toContain('PanelLeftClose');
		expect(game).toMatch(/\.upnext-toggle \{ width: 44px; height: 44px;/);
		// Preference reports up to the layout owner, same seam as the scroll lock.
		expect(game).toContain('onUpNextHiddenChange?.(beat.hideUpNext)');
	});

	it('hidden: Up Next column unmounts, game field expands and centres', () => {
		// Only bites on split layouts in the game tab — other tabs untouched.
		expect(np).toContain("const gameFocus = $derived(split && tab === 'game' && gameUpNextHidden);");
		expect(np).toContain('canHideUpNext={split}');
		// Both split branches gate the Up Next panel + its heading on !gameFocus.
		expect(np.match(/\{#if !gameFocus\}<div class="panel">\{@render upNextPane\(\)\}<\/div>\{\/if\}/g)).toHaveLength(2);
		expect(np.match(/\{#if !gameFocus\}<span class="head-cell"><button aria-hidden="true"/g)).toHaveLength(2);
		// Expanded + centred container state on cols, heads and the game panel.
		expect(np).toContain('class="cols" class:game-focus={gameFocus}');
		expect(np).toContain('class="cols two" class:game-focus={gameFocus}');
		expect(np.match(/class:game-panel=\{gameFocus\}/g)).toHaveLength(2);
		expect(np).toMatch(/\.cols\.game-focus,\s*\n\t\.subnav\.heads\.game-focus \{ grid-template-columns: 1\.4fr 1\.6fr; \}/);
		expect(np).toMatch(/\.cols\.two\.game-focus,\s*\n\t\.subnav\.heads\.two\.game-focus \{ grid-template-columns: minmax\(0, 1fr\); \}/);
		expect(np).toMatch(/\.panel\.game-panel > :global\(\.game\) \{ width: 100%; max-width: 880px; margin-inline: auto; \}/);
	});

	it('shown state restores the previous layout exactly', () => {
		// The original grids are still the un-classed defaults.
		expect(np).toMatch(/\.cols \{\s*\n\t\tdisplay: grid;\s*\n\t\tgrid-template-columns: 1fr 1\.4fr 1fr;/);
		expect(np).toContain('.cols.two,\n\t.subnav.heads.two { grid-template-columns: 1fr 1.4fr; }');
		// Narrow (phone) branch never references gameFocus — game already owns it.
		const narrow = np.slice(np.indexOf('role="tabpanel"'));
		expect(narrow).not.toContain('gameFocus');
	});
});
