import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import en from '$lib/i18n/en';

// openmusic-pilot-fixes-2026-11-30 #7 (pilot run 4, malik): Gold and Sakura showed a lock with no
// hint of how they unlock. The picker must render the unlock hint as visible text, and the
// settings page must feed the supporter themes that hint.
const picker = readFileSync('src/lib/components/SettingPicker.svelte', 'utf-8');
const settingsPage = readFileSync('src/routes/(app)/settings/+page.svelte', 'utf-8');

describe('locked theme unlock hint', () => {
	it('SettingPicker renders lockLabel as visible text on a locked card (not only aria-label)', () => {
		expect(picker).toMatch(/\{#if o\.locked && o\.lockLabel\}<span class="lock-hint">\{o\.lockLabel\}<\/span>\{\/if\}/);
	});
	it('both supporter themes carry the unlock hint', () => {
		const m = settingsPage.match(/lockLabel: t\('settings\.themeUnlockHint'\)/g) ?? [];
		expect(m.length).toBe(2);
		expect(settingsPage).toMatch(/v: 'gold'[^\n]*locked: !supporter, lockLabel: t\('settings\.themeUnlockHint'\)/);
		expect(settingsPage).toMatch(/v: 'sakura'[^\n]*locked: !supporter, lockLabel: t\('settings\.themeUnlockHint'\)/);
	});
	it('the hint says what to do, in words', () => {
		expect((en as Record<string, string>)['settings.themeUnlockHint']).toMatch(/unlock/i);
	});
	it('tapping a locked theme still opens the support sheet (the unlock path the hint names)', () => {
		expect(settingsPage).toMatch(/if \(!supporter && \(SUPPORTER_THEMES as readonly string\[\]\)\.includes\(v\)\) \{\s*support\.openSheet\(\);/);
	});
});
