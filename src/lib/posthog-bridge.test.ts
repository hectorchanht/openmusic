// posthog-bridge — OpenMusic runs on the ONE Dawn fleet analytics module
// (dawn-pseudonymous-analytics-rollout, 2026-12-10). Failing-if-broken seams:
//   1. src/app.html inlines the canonical module byte-for-byte (MD5 pinned to
//      github.com/hectorchanht/dawn-analytics browser/dawn-analytics.js v1.2.0;
//      refresh with `node <dawn-analytics>/scripts/check-inline.mjs src/app.html`).
//   2. posthog-js is gone: no second PostHog client, no second anonymous ID.
//   3. $lib/posthog track() reaches the wire through that module, so every
//      event carries the guardrails ($ip pinned, no person profile, one
//      resettable 'dawn-anon-id').
//   4. The About reset control also resets the module's ID.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// Canonical v1.2.0 — dawn-analytics commit 6c342fc.
const CANONICAL_MD5 = 'f61d1262c02d3900ba40eb2a0e4f62f3';
const START = '/* Dawn Game Analytics — shared fleet module';

function inlineModule(): string {
	const html = read('src/app.html');
	const i = html.indexOf(START);
	expect(i).toBeGreaterThan(-1);
	const rest = html.slice(i);
	const m = /^\}\)\(\);?[ \t]*$/m.exec(rest);
	expect(m).not.toBeNull();
	return rest.slice(0, m!.index + m![0].length);
}

describe('DAWN-ANALYTICS: OpenMusic on the fleet analytics module', () => {
	it('app.html carries the canonical module v1.2.0 byte-for-byte', () => {
		const mod = inlineModule();
		expect(createHash('md5').update(mod).digest('hex')).toBe(CANONICAL_MD5);
		expect(mod).toContain("$lib_version: '1.2.0'");
	});

	it('no second PostHog client: posthog-js is neither a dependency nor imported', () => {
		const pkg = JSON.parse(read('package.json'));
		expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty('posthog-js');
		expect(read('src/lib/posthog.ts')).not.toMatch(/['"]posthog-js['"]/);
	});

	it('the About reset control resets the module ID too', () => {
		expect(read('src/routes/(app)/settings/about/+page.svelte')).toMatch(/DA\?\.resetId\?\.\(\)/);
	});
});


describe('DAWN-ANALYTICS: never breaks the app', () => {
	it('track() does not throw when there is no window at all (SSR / node-run stores)', async () => {
		const { track } = await import('$lib/posthog');
		expect(typeof (globalThis as Record<string, unknown>).window).toBe('undefined');
		expect(() => track('track_played', { source: 'x' })).not.toThrow();
	});
});

// ---- runtime: run the inline module in a minimal browser stand-in ----------
type Sent = { batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[] };
let sent: Sent[] = [];
const saved: Record<string, unknown> = {};
const GLOBALS = ['window', 'document', 'navigator', 'localStorage', 'location', 'Blob'] as const;

describe('DAWN-ANALYTICS runtime: $lib/posthog → window.DA → wire', () => {
	beforeEach(() => {
		sent = [];
		const store = new Map<string, string>();
		const ls = {
			getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
			setItem: (k: string, v: string) => void store.set(k, String(v)),
			removeItem: (k: string) => void store.delete(k)
		};
		for (const g of GLOBALS) saved[g] = (globalThis as Record<string, unknown>)[g];
		class TextBlob {
			constructor(readonly parts: string[]) {}
		}
		const nav = {
			doNotTrack: null,
			language: 'en',
			sendBeacon: (_url: string, b: TextBlob) => {
				sent.push(JSON.parse(b.parts.join('')));
				return true;
			}
		};
		const doc = {
			documentElement: { lang: 'en' },
			referrer: 'https://example.com/path?q=secret',
			visibilityState: 'visible',
			addEventListener: () => {}
		};
		const win = {
			localStorage: ls,
			crypto: globalThis.crypto,
			innerWidth: 1200,
			addEventListener: () => {}
		} as Record<string, unknown>;
		const stand: Record<string, unknown> = {
			window: win,
			document: doc,
			navigator: nav,
			localStorage: ls,
			location: { search: '?utm_source=test', pathname: '/' },
			Blob: TextBlob
		};
		// Node >= 21 exposes some of these as getter-only globals: define, don't assign.
		for (const g of GLOBALS) {
			Object.defineProperty(globalThis, g, { value: stand[g], configurable: true, writable: true });
		}
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		for (const g of GLOBALS) {
			Object.defineProperty(globalThis, g, { value: saved[g], configurable: true, writable: true });
		}
	});

	it('track() and app_first_open go out under the one anonymous ID with the guardrails', async () => {
		// exactly what app.html runs: the module, then the app shell init
		new Function(inlineModule())();
		const DA = (globalThis as unknown as { window: { DA: Record<string, (...a: unknown[]) => unknown> } })
			.window.DA;
		DA.init({ game: 'openmusic', type: 'app', version: 'analytics-v1' });
		const { track, trackFirstOpen } = await import('$lib/posthog');
		(globalThis as unknown as { DA: unknown }).DA = DA; // window === globalThis in a real page
		(globalThis.window as unknown as { DA: unknown }).DA = DA;
		track('tip_jar_opened', { location: 'header', $ip: '198.51.100.9' });
		trackFirstOpen();
		DA.flush();
		const evs = sent.flatMap((s) => s.batch);
		const id = (globalThis.localStorage as Storage).getItem('dawn-anon-id');
		expect(id).toMatch(/^[0-9a-f-]{36}$/);
		const tip = evs.find((e) => e.event === 'tip_jar_opened')!;
		const first = evs.find((e) => e.event === 'app_first_open')!;
		for (const e of [tip, first]) {
			expect(e.distinct_id).toBe(id);
			expect(e.properties.game).toBe('openmusic');
			expect(e.properties.$ip).toBe('0.0.0.0');
			expect(e.properties.$process_person_profile).toBe(false);
		}
		expect(first.properties.referrer).toBe('example.com');
		expect(JSON.stringify(sent)).not.toMatch(/198\.51\.100\.9|q=secret/);
	});

	it('track() is a silent no-op when the module is absent (blocked / not loaded)', async () => {
		const { track } = await import('$lib/posthog');
		expect(() => track('settings_opened', {})).not.toThrow();
		expect(sent).toEqual([]);
	});
});
