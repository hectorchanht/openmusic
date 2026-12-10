import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { npTabRequest, npTabTarget, requestNpTab, takePendingNpTab } from './np-tab.svelte';

// quick-261006-44u seam: TrackMenu's View comments / View related → np-tab store → NowPlaying tab.
// gapfinder 2026-12-05 found npTabRequest/npTabTarget read by NOTHING: the menu bumped a counter no
// one watched, so both shortcuts only closed the menu. The source checks below fail if either end of
// the seam is dropped again.
const comp = (f: string) => readFileSync(resolve(__dirname, '../components', f), 'utf8');

describe('np-tab store', () => {
	it('every request bumps the counter and records its target', () => {
		const n0 = npTabRequest();
		requestNpTab('comments');
		expect(npTabRequest()).toBe(n0 + 1);
		expect(npTabTarget()).toBe('comments');
		requestNpTab('related');
		expect(npTabRequest()).toBe(n0 + 2);
		expect(npTabTarget()).toBe('related');
	});
});

describe('SONGBEAT-LINK np-tab pending request (quick-261207-sblink)', () => {
	it('a request is pending once: the next mount takes it, a later mount does not replay it', () => {
		requestNpTab('game');
		expect(takePendingNpTab()).toBe('game');
		expect(takePendingNpTab()).toBeNull();
	});
	it('nothing pending without a request', () => {
		takePendingNpTab();
		expect(takePendingNpTab()).toBeNull();
	});
});

describe('np-tab seam wiring', () => {
	it('TrackMenu raises the request for both shortcuts', () => {
		const src = comp('TrackMenu.svelte');
		expect(src).toMatch(/requestNpTab\('comments'\)/);
		expect(src).toMatch(/requestNpTab\('related'\)/);
	});

	it('NowPlaying watches the request counter and switches to its target tab', () => {
		const src = comp('NowPlaying.svelte');
		expect(src).toMatch(/import \{[^}]*\bnpTabRequest\b[^}]*\bnpTabTarget\b[^}]*\} from '\$lib\/stores\/np-tab\.svelte'/);
		// The reader: an $effect keyed on npTabRequest() that hands npTabTarget() to selectTab.
		const effect = src.match(/\$effect\(\(\) => \{\s*const n = npTabRequest\(\);[\s\S]*?\n\t\}\);/);
		expect(effect).not.toBeNull();
		expect(effect![0]).toMatch(/const target = npTabTarget\(\);/);
		expect(effect![0]).toMatch(/selectTab\(target\)/);
	});
});
