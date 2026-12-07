import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isTextEntry, keyboardOpen, KEYBOARD_MIN_PX } from './keyboard-open';

// openmusic-pilot-fixes-2026-11-30 #8 (pilot run 4, malik, Pixel 7): with the keyboard up on
// Search, the mini-player and tab bar floated above it, leaving ~150px for results.

describe('keyboardOpen', () => {
	it('text field focused + viewport shrunk by a keyboard → open', () => {
		expect(keyboardOpen(true, 915 - 340, 915)).toBe(true);
	});
	it('focus without a shrink (desktop, or Android Back closed the keyboard) → closed', () => {
		expect(keyboardOpen(true, 915, 915)).toBe(false);
	});
	it('a shrink without a focused text field (URL bar, split screen) → closed', () => {
		expect(keyboardOpen(false, 500, 915)).toBe(false);
	});
	it('small shrinks are not a keyboard', () => {
		expect(keyboardOpen(true, 915 - (KEYBOARD_MIN_PX - 1), 915)).toBe(false);
	});
});

describe('isTextEntry', () => {
	it('text-like inputs, textarea and contenteditable count; buttons, checkboxes and ranges do not', () => {
		expect(isTextEntry({ tagName: 'INPUT', type: 'search' })).toBe(true);
		expect(isTextEntry({ tagName: 'INPUT', type: '' })).toBe(true);
		expect(isTextEntry({ tagName: 'TEXTAREA' })).toBe(true);
		expect(isTextEntry({ tagName: 'DIV', isContentEditable: true })).toBe(true);
		expect(isTextEntry({ tagName: 'INPUT', type: 'range' })).toBe(false);
		expect(isTextEntry({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
		expect(isTextEntry({ tagName: 'BUTTON' })).toBe(false);
		expect(isTextEntry({ tagName: 'INPUT', type: 'text', readOnly: true })).toBe(false);
		expect(isTextEntry(null)).toBe(false);
	});
});

describe('the (app) layout drops the floating chrome while the keyboard is up', () => {
	const layout = readFileSync('src/routes/(app)/+layout.svelte', 'utf-8');
	it('watches the keyboard and flags .app', () => {
		expect(layout).toMatch(/onMount\(\(\) => watchKeyboard\(\(open\) => \(kbdOpen = open\)\)\)/);
		expect(layout).toMatch(/<div class="app" class:kbd-open=\{kbdOpen\}>/);
	});
	it('hides the tab bar + mini-player and releases their reserved space (mobile layouts only)', () => {
		const m = layout.match(/@media \(max-width: 1023\.98px\) \{\s*\.app\.kbd-open \{ padding-bottom: 0; \}\s*\.app\.kbd-open > \.tabbar,\s*\.app\.kbd-open > :global\(\.nowbar\) \{ display: none; \}/);
		expect(m).not.toBeNull();
	});
});
