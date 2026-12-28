// SIZE-BUDGET-GATE: Poteto budget (Hector 2026-12-28) — the build fails when
// first download / SW precache outgrow scripts/size-budget.mjs budgets, and
// the lazy-only precache exclusions cannot quietly regress.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('SIZE-BUDGET-GATE wiring', () => {
	it('build runs the size budget before the deploy gate', () => {
		const pkg = JSON.parse(read('package.json'));
		expect(pkg.scripts.build).toBe(
			'vite build && node scripts/size-budget.mjs && node scripts/deploy-gate.mjs'
		);
	});

	it('budgets stay below the 2026-12-28 pre-slimming baseline (ratchet, not decoration)', () => {
		const script = read('scripts/size-budget.mjs');
		const first = Number(script.match(/firstDownloadGzKb: (\d+)/)?.[1]);
		const precache = Number(script.match(/precacheGzKb: (\d+)/)?.[1]);
		expect(first).toBeGreaterThan(0);
		expect(first).toBeLessThan(449); // baseline first download 449.9 KB gz
		expect(precache).toBeGreaterThan(0);
		expect(precache).toBeLessThan(2372); // baseline SW precache 2372.9 KB gz
	});

	it('SW precache excludes lazy-only dictionaries, showcase, og and 512 icons', () => {
		const sw = read('src/service-worker.ts');
		expect(sw).toContain('LAZY_ONLY_RE');
		expect(sw).toMatch(/chunks\\\/dict\\\./);
		expect(sw).toContain('show\\/');
	});

	it('vite names dictionary chunks dict.<hash>.js so the SW can tell them apart', () => {
		const vite = read('vite.config.ts');
		expect(vite).toContain('DICT_RE');
		expect(vite).toContain('tongwen-dict');
		expect(vite).toContain('furigana');
	});

	it('NowPlaying and overlay sheets are lazy, not static layout imports', () => {
		const layout = read('src/routes/(app)/+layout.svelte');
		for (const name of [
			'NowPlaying',
			'CarMode',
			'SleepTimerSheet',
			'DownloadCentre',
			'VoiceSheet',
			'SupporterSheet',
			'PromoShareSheet',
			'GlossarySheet'
		]) {
			expect(layout).not.toContain(`import ${name} from`);
			expect(layout).toContain(`import('$lib/components/${name}.svelte')`);
		}
	});
});
