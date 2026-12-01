import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { nextScrollLock, sheetPinnedByGame } from './songbeat-scroll-lock';

// quick-261122-npfix — Song Beat scroll LOCK (Hector 2026-11-22). Reducer rules + source pins on
// the visible toggle (no jsdom: the pins read NpGame.svelte and FAIL if the toggle disappears,
// shrinks below 44px, leaves the top corner, or its icon stops mirroring the state).

describe('nextScrollLock', () => {
	it('auto-pins on round start, from either state', () => {
		expect(nextScrollLock(false, 'roundStart')).toBe(true);
		expect(nextScrollLock(true, 'roundStart')).toBe(true);
	});
	it('the toggle is a manual override in both directions', () => {
		expect(nextScrollLock(true, 'toggle')).toBe(false);
		expect(nextScrollLock(false, 'toggle')).toBe(true);
	});
	it('a round end releases the lock (results card must scroll)', () => {
		expect(nextScrollLock(true, 'roundEnd')).toBe(false);
	});
});

const src = readFileSync('src/lib/components/NpGame.svelte', 'utf-8');
const markup = src.slice(src.indexOf('<div class="game"'));
const style = src.slice(src.indexOf('<style'));

describe('Song Beat scroll-lock toggle (source pins)', () => {
	const btn = markup.match(/<button[^>]*class="lock-toggle"[\s\S]*?<\/button>/);

	it('exists on the game surface', () => {
		expect(btn, 'lock-toggle button').not.toBeNull();
	});

	it('icon shows the CURRENT state one-to-one: locked = Lock, unlocked = LockOpen', () => {
		expect(btn![0]).toMatch(/\{#if scrollLocked\}<Lock\b[^<]*\{:else\}<LockOpen\b[^<]*\{\/if\}/);
	});

	it('exposes its state to assistive tech (aria-pressed bound to the lock)', () => {
		expect(btn![0]).toMatch(/aria-pressed=\{scrollLocked\}/);
		expect(btn![0]).toMatch(/aria-label=\{t\('songbeat\.scrollLock'\)\}/);
	});

	it('is at least 44×44 and pinned to the TOP corner of the surface', () => {
		const rule = style.match(/\.lock-toggle\s*\{([^}]*)\}/);
		expect(rule).not.toBeNull();
		const px = (p: string) => Number(rule![1].match(new RegExp(`(?:^|;|\\s)${p}:\\s*(\\d+)px`))?.[1] ?? NaN);
		expect(px('width')).toBeGreaterThanOrEqual(44);
		expect(px('height')).toBeGreaterThanOrEqual(44);
		expect(rule![1]).toMatch(/position:\s*absolute/);
		expect(rule![1]).toMatch(/top:\s*\d+px/);
		expect(rule![1]).toMatch(/inset-inline-end:\s*\d+px/);
		expect(style).toMatch(/\.game\s*\{[^}]*position:\s*relative/);
	});

	it('the toggle flips the lock, and the surface is pinned by it', () => {
		expect(btn![0]).toMatch(/onclick=\{\(\) => \(scrollLocked = nextScrollLock\(scrollLocked, 'toggle'\)\)\}/);
		expect(markup).toMatch(/<div class="game"[^>]*use:pinScroll=\{scrollLocked\}/);
	});

	it('auto-pin on round start stays: every run creation re-pins', () => {
		const starts = src.match(/scrollLocked = nextScrollLock\(scrollLocked, 'roundStart'\)/g) ?? [];
		// the chart/run effect (fresh run) + restartRun (restart / play again)
		expect(starts.length).toBeGreaterThanOrEqual(2);
	});
});

// quick-261130-sbpin (Hector 2026-11-23, second flag: "pin to top and no scroll"). On a phone the
// game opens in the HALF sheet: locking only froze the panel there, with the game's lower rows cut
// off below the screen edge. Locked now means the sheet is pinned FULL (game at the top of the
// screen) and no sheet gesture can carry it away until the lock is released.
describe('sheetPinnedByGame', () => {
	it('pins the sheet only while locked, on the game tab, on the phone layout', () => {
		expect(sheetPinnedByGame(true, true, false)).toBe(true);
		expect(sheetPinnedByGame(false, true, false)).toBe(false);
		expect(sheetPinnedByGame(true, false, false)).toBe(false);
		// split (>=two-column) layouts have no sheet to move — columns are always on screen
		expect(sheetPinnedByGame(true, true, true)).toBe(false);
	});
});

describe('Song Beat lock → NowPlaying sheet (source pins)', () => {
	const np = readFileSync('src/lib/components/NowPlaying.svelte', 'utf-8');

	it('NpGame reports its lock to the sheet, and clears it on unmount', () => {
		expect(src).toMatch(/onLockChange\?: \(locked: boolean\) => void/);
		expect(src).toMatch(/const v = scrollLocked;\s*untrack\(\(\) => onLockChange\?\.\(v\)\)/);
		expect(src).toMatch(/onDestroy\(\(\) => \{[\s\S]*?onLockChange\?\.\(false\)/);
		expect(np).toMatch(/<NpGame [^\n]*onLockChange=\{\(v\) => \(gameLocked = v\)\}/);
	});

	it('locked → the sheet is pinned FULL (game at the top of the screen)', () => {
		expect(np).toMatch(/const sheetPinned = \$derived\(sheetPinnedByGame\(gameLocked, tab === 'game', split\)\)/);
		expect(np).toMatch(/if \(sheetPinned && sheetState !== 'full'\) sheetState = 'full'/);
	});

	it('locked → no gesture can drag the sheet away (grip / subnav / cover / nowbar)', () => {
		const body = (name: string) => np.slice(np.indexOf(`function ${name}(`), np.indexOf('\n\t}', np.indexOf(`function ${name}(`)));
		expect(body('gripMove')).toMatch(/if \(sheetPinned\) return;/);
		expect(body('npTopMove')).toMatch(/if \(sheetPinned\) return;/);
		expect(body('gripKey')).toMatch(/if \(sheetPinned\) return;/);
		expect(body('gripUp')).toMatch(/if \(sheetPinned\) \{/);
		expect(np).toMatch(/onOpen=\{\(\) => \{ if \(sheetPinned\) return;/);
	});
});
