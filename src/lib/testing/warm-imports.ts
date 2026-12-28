import { beforeAll } from 'vitest';

/**
 * openmusic-vitest-load-flaky-timing-2026-12-13: a test that calls `vi.resetModules()` and then
 * `await import(...)` pays, the first time its worker meets that module graph, the whole COLD
 * transform inside its own 5 s budget — real work (~0.1–0.5 s idle) that a full run at default
 * parallelism on a loaded host stretched past the limit.
 *
 * Call once at the top level of such a file with the same specifiers it imports. The graph is
 * transformed here, under a generous hook budget; later imports hit Vite's transform cache and
 * still RE-EXECUTE every module cold after `resetModules`, so cold-state tests stay cold.
 *
 * A loader that throws here (a module that needs a per-test mock or global first) is ignored:
 * this is only a warm-up, and the test's own import still runs and still fails loudly.
 */
export function warmModuleGraph(...loaders: Array<() => Promise<unknown>>): void {
	beforeAll(async () => {
		for (const load of loaders) await load().catch(() => undefined);
	}, WARM_BUDGET_MS);
}

/** All test files of a run share one Vite transform queue. At load 35 a warm-up waited past 30 s in it.
 *  Nothing is asserted here, so the budget only has to stop a hang. */
const WARM_BUDGET_MS = 120_000;

/** Loader for warmModuleGraph: the script dictionaries and the leak lint are lazy chunks that importing
 *  their module does not load; the first conversion does. */
export async function warmZhDictionaries(): Promise<void> {
	const zh = await import('$lib/services/zh-convert');
	await Promise.all([zh.warmScript('zh-Hant'), zh.warmScript('zh-Hans')]);
	const { findScriptLeaks } = await import('@dawn-studio/zh-convert');
	await Promise.all([findScriptLeaks('说', 'zh-Hant'), findScriptLeaks('說', 'zh-Hans')]);
}
