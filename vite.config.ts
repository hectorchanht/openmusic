import { defineConfig } from 'vitest/config';
import { sveltekit } from '@sveltejs/kit/vite';
import type { Plugin } from 'vite';
import { resolve } from 'node:path';

// quick-261006-i18n: give the lazy locale-dictionary chunks a stable filename prefix
// (`chunks/locale-<lang>.<hash>.js`) so the service worker can skip precaching them —
// they are fetched on demand via ensureLocale(). SvelteKit forces fully-hashed client
// chunk names (`chunks/[hash].js`), so without this the SW cannot tell a 60 KB Hindi
// dictionary from app code and would precache all 14 (~600 KB) on every install and
// every deploy (the version-keyed cache rotates), undoing the lazy-load saving.
//
// The names are assigned via outputOptions.chunkFileNames — i.e. DURING Rollup's chunk
// naming, so every importer's specifier is rendered against the final fileName. A
// generateBundle post-hoc rename does NOT update importers: the client would 404 on
// language switch and wrangler's Pages Functions bundling fails to resolve the server
// chunks (the two failed deploys of e1727457/3b090ad). This is reference-safe for both
// the client and the SSR bundle, so no isSsr special-casing is needed.
// `apply: 'build'` keeps it out of vitest.
function localeChunkNames(): Plugin {
	const LOCALE_RE = /src\/lib\/i18n\/(zh-Hant|zh-Hans|ja|ko|es|fr|de|pt|it|ru|tr|ar|hi|id|vi|th)\.ts$/;
	// Poteto slimming (2026-12-28): the same naming trick for the other lazy-only
	// dictionaries — tongwen zh-convert dicts (~600 KB gz) and the furigana reading
	// tables (~140 KB gz) are dynamic-imported on demand, yet the SW precached them
	// on every install/deploy because their hashed names looked like app code.
	// `dict-<hash>.js` lets the SW skip precaching; runtime caching still stores
	// whichever dictionary a user actually loads, so offline keeps working.
	const DICT_RE = /(tongwen-dict\/dist\/.*\.json|opencc-js|src\/lib\/services\/furigana\/(words|kanji|variants)\.json)/;
	return {
		name: 'openmusic-locale-chunk-names',
		apply: 'build',
		outputOptions(options) {
			const prev = options.chunkFileNames;
			options.chunkFileNames = (chunkInfo) => {
				// rolldown (vite 8) types PreRenderedChunk with moduleIds only; keep a typed
				// fallback for old rollup's modules so the locale-chunk naming keeps working
				// on either bundler without a type error.
				const legacy = chunkInfo as unknown as { modules?: Record<string, unknown> };
				const ids: string[] = chunkInfo.moduleIds ?? Object.keys(legacy.modules ?? {});
				let tag: string | undefined;
				for (const id of ids) {
					const m = id.match(LOCALE_RE);
					if (!m) continue;
					tag = tag === undefined ? m[1] : tag === m[1] ? tag : 'shared';
				}
				if (tag === undefined && ids.some((id) => DICT_RE.test(id))) tag = 'dict';
				if (tag !== undefined) {
					// Keep the `locale-<tag>.<hash>.js` shape: the service worker's
					// LOCALE_CHUNK_RE matches on it to skip precaching. The prefix is
					// injected into SvelteKit's own pattern so directory + hash scheme
					// are preserved (client: _app/immutable/chunks/[hash].js).
					const prevName =
						typeof prev === 'function' ? prev(chunkInfo) : (prev ?? 'chunks/[name]-[hash].js');
					return prevName.replace(/([^/]+)$/, tag === 'dict' ? `dict.$1` : `locale-${tag}.$1`);
				}
				if (typeof prev === 'function') return prev(chunkInfo);
				return prev ?? 'chunks/[name]-[hash].js';
			};
			return options;
		}
	};
}

// NESTED-WORKTREE-GATE (openmusic-vitest-fails-in-nested-claude-worktree-2026-12-18): rolldown's
// automatic tsconfig lookup does not honour an `include` inherited through `extends` (ours comes
// from .svelte-kit/tsconfig.json), so it passes over our tsconfig.json and keeps walking UP. In a
// worktree at <repo>/.claude/worktrees/<name> it reaches the parent checkout's tsconfig.json, whose
// .svelte-kit/ may not exist, and vitest dies with "Tsconfig not found" before any test. Two pins:
// the top-level `tsconfig` below covers source transforms; vite does not pass that option to the dep
// optimizer, so this plugin sets it per environment (vitest's internal `__vitest__` one included,
// which ignores the top-level `optimizeDeps`).
function pinOptimizerTsconfig(): Plugin {
	const tsconfig = resolve(import.meta.dirname, 'tsconfig.json');
	return {
		name: 'openmusic-pin-optimizer-tsconfig',
		configEnvironment: () => ({ optimizeDeps: { rolldownOptions: { tsconfig } } })
	};
}

export default defineConfig({
	tsconfig: './tsconfig.json', // NESTED-WORKTREE-GATE, see pinOptimizerTsconfig
	plugins: [sveltekit(), localeChunkNames(), pinOptimizerTsconfig()],
	// media-card-flagship (2026-12-31): bundle the script converter HERE, never leave it to the Pages
	// build. It loads its dictionaries with `import(x, { with: { type: 'json' } })`; the bundler
	// Cloudflare Pages runs over the server output did not resolve that form, so on the deployed edge
	// (and only there) the dictionaries never loaded. The converter never throws, so nothing showed:
	// Traditional names simply stopped matching Simplified ones, and every share card for a song typed
	// in Traditional Chinese was the branded fallback.
	ssr: { noExternal: ['@dawn-studio/zh-convert', 'tongwen-core', 'tongwen-dict', 'opencc-js', 'fflate'] },
	test: {
		expect: { requireAssertions: true },
		// DEVDEPS-GATE (openmusic-worktree-stale-shared-node-modules-2026-12-17): every vitest run
		// first checks node_modules against package.json + pnpm-lock.yaml and stops with
		// "stale node_modules — run: pnpm install --frozen-lockfile" instead of a false RED.
		globalSetup: ['./scripts/vitest-deps-preflight.mjs'],
		setupFiles: ['./scripts/vitest-reset-fetch-cache.ts'],
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					// quick-261116-perf: @dawn-studio/zh-convert holds module-scoped warm/cold
					// converter state that zh-convert.test.ts exercises via vi.resetModules();
					// externalized node_modules deps are loaded by Node directly and ignore
					// resetModules, so the package must be inlined into Vite's module graph
					// for the cold-state tests to observe a genuinely cold converter.
					server: { deps: { inline: [/@dawn-studio\/zh-convert/] } },
					// Includes `*.svelte.test.ts` too: the sveltekit Vite plugin transforms `$state`
					// runes for node, and the player store's runes-backed logic (playStub dedupe +
					// generation guard, FIX-A) is pure enough to unit-test headless here. No jsdom
					// client project exists, so a `.svelte.test.ts` must run under this node project.
					include: ['src/**/*.{test,spec}.{js,ts}'],
					// `*.dom.test.ts` mounts real components — it runs in the client project below.
					exclude: ['src/**/*.dom.test.ts', 'node_modules/**']
				}
			},
			{
				// openmusic-upnext-open-lag-2026-11-23: the CLIENT project — a happy-dom DOM with the
				// browser export conditions, so `svelte`'s client runtime (mount / flushSync) loads and a
				// component's effects actually run. Only `*.dom.test.ts` files: the perf gates that need
				// a mounted surface (the Up Next open path), everything else stays node.
				extends: './vite.config.ts',
				resolve: { conditions: ['browser'] },
				test: {
					name: 'client',
					environment: 'happy-dom',
					include: ['src/**/*.dom.test.ts']
				}
			}
		]
	}
});
