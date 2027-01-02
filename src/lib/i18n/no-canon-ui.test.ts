import { describe, it, expect } from 'vitest';
import { loadAllLocales } from './index';
import { warmModuleGraph } from '$lib/testing/warm-imports';

warmModuleGraph(loadAllLocales); // 15 lazy dictionaries, outside the 5 s test budget

// NO-CANON-UI (Hector 2026-11-23 01:19, quick-261201-canoncard): "Canon" / ManyToCanon /
// golden record are INTERNAL engineering names — code identifiers, key names and docs keep
// them, but no user-facing string in any locale may say them ("no one knows what is Canon").
// The UI says "original versions" instead. FAILS if any locale value (not key) leaks the term,
// including a Latin "Canon" left inside a non-Latin locale.
const BANNED = [/canon/i, /golden record/i, /カノン|캐논/];

describe('NO-CANON-UI: internal names never reach user-facing strings', () => {
	it('no value in any of the 17 locales contains Canon / golden record', async () => {
		const dicts = await loadAllLocales();
		expect(Object.keys(dicts).length).toBeGreaterThanOrEqual(17);
		const leaks: string[] = [];
		for (const [lang, dict] of Object.entries(dicts)) {
			for (const [key, val] of Object.entries(dict)) {
				if (BANNED.some((re) => re.test(val))) leaks.push(`${lang}.${key} = ${val}`);
			}
		}
		expect(leaks, 'user-facing strings must not mention Canon').toEqual([]);
	}, 60_000);

	it('the upgrade card speaks of original versions in en (the agreed wording)', async () => {
		const { en } = await loadAllLocales();
		expect(en['canon.progressTitle']).toBe('Upgrading to original versions');
		expect(en['canon.progress']).toBe('{n} of {total} songs');
		expect(en['canon.redownload']).toBe('Re-download original versions');
	}, 60_000);
});
