/// <reference types="@sveltejs/kit" />
//
// THIN WRAPPER (OFFL-01). This service worker is the runtime shell over the
// node-tested pure core in `src/lib/services/sw-cache.ts` — the same wrapper /
// pure-core seam as `sleepTimer.svelte.ts` wrapping `sleep-timer.ts`. All the
// branchy, security-load-bearing bypass logic (what must NEVER be cached:
// `/api/*` live metadata, cross-origin audio CDN bytes, 206 range streams,
// non-GET) lives in `shouldBypass`; this file does NOT reimplement it.
import { build, files, version } from '$service-worker';
import { shouldBypass, cacheNameFor, isNavigationRequest, SHELL_PATH, apiCachePolicy, isCoverImage, RUNTIME_CACHE, RUNTIME_CACHE_CAP } from '$lib/services/sw-cache';

const sw = globalThis.self as unknown as ServiceWorkerGlobalScope;

const CACHE = cacheNameFor(version); // `cache-${version}` — rotates per deploy (T-24-02)
// app bundle + static/ files, MINUS any .wasm.
//
// 36-D-01 / RESEARCH Pitfall 9: the taglib wasm is 686 kB (230 kB gzip) and is needed ONLY by a user
// who presses Download — it is behind a dynamic import precisely so nobody else pays for it. But
// SvelteKit lists emitted assets in `build`, so `cache.addAll(ASSETS)` would re-download it on every
// install AND on every deploy (the cache name rotates per version), for every PWA user, most of whom
// never download a song. Excluded here; the runtime fetch branch below still caches it on first use,
// since it is a same-origin basic 200. If a future build stops emitting a .wasm, the filter is simply
// a no-op — correct in both worlds.
//
// quick-261006-i18n: same treatment for the lazy locale-dictionary chunks
// (`chunks/locale-<lang>.<hash>.js`, named by the localeChunkNames vite plugin).
// ensureLocale() fetches them on demand; precaching all of them (~700 KB) on every
// install/deploy would undo the lazy-load saving. The runtime fetch branch below
// caches whichever locale the user actually loads, so offline keeps working after
// first use.
const LOCALE_CHUNK_RE = /\/chunks\/locale-(?:zh-Hant|zh-Hans|ja|ko|es|fr|de|pt|it|ru|tr|ar|hi|id|vi|th|shared)\.[^/]+\.js$/;
// Poteto slimming (2026-12-28): same lazy-only treatment for everything that is
// NOT app shell — the tongwen/furigana dictionaries (`chunks/dict.<hash>.js`,
// ~740 KB gz, dynamic-imported on demand), the /free showcase screenshots and
// the og card images (crawlers / one marketing page, never the player), and the
// 512px install icons (the browser fetches those itself for the install prompt).
// Precaching them re-downloaded ~1.1 MB gz on every install and every deploy.
// The runtime fetch branch below still caches each on first real use, so a user
// who opens /free or loads a dictionary keeps it offline afterwards.
const LAZY_ONLY_RE = /\/chunks\/dict\.[^/]+\.js$|^\/(?:show\/|og(?:-boost)?\.jpg$|icons\/icon(?:-maskable)?-512\.png$)/;
const ASSETS = [...build, ...files].filter(
	(p) => !p.endsWith('.wasm') && !LOCALE_CHUNK_RE.test(p) && !LAZY_ONLY_RE.test(p)
);

// install — precache the app shell into the version-keyed cache.
sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await cache.addAll(ASSETS);
			// quick-261213-offnav: precache the shell document itself — ASSETS is JS/CSS/static
			// only, so an offline navigation had nothing to fall back to.
			await cache.add(SHELL_PATH).catch(() => {});
		})()
	);
});

// activate — OFFL-01 stale-shell eviction: delete every cache whose name is
// not the current version cache, so a new deploy cannot serve a stale shell.
// quick-260713-7pi: also clients.claim() so the freshly-activated SW controls the
// open page immediately. This only runs AFTER a client explicitly sends SKIP_WAITING
// (below) and is about to reload — so it never yanks control out from under a page
// that is still running the old bundle mid-session.
sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key !== CACHE && key !== RUNTIME_CACHE) await caches.delete(key); // runtime (api/covers) survives deploys
			}
			await sw.clients.claim();
		})()
	);
});

// quick-260713-7pi: message-driven skipWaiting. A newly-installed SW stays in `waiting`
// (we deliberately do NOT skipWaiting() in `install`) so it can never reload the page —
// and kill background audio, the app's core value — without user intent. The client
// (swUpdate.svelte.ts) posts SKIP_WAITING when the user taps Reload, which activates this
// build now, and SKIP_WAITING_IF_ALONE when they return to an idle app: activating reloads
// EVERY open tab, so that one is ignored while another tab (maybe playing) exists.
sw.addEventListener('message', (event) => {
	const type = (event.data as { type?: string } | null)?.type;
	if (type === 'SKIP_WAITING') sw.skipWaiting();
	if (type === 'SKIP_WAITING_IF_ALONE') {
		event.waitUntil(
			sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
				if (tabs.length <= 1) return sw.skipWaiting();
			})
		);
	}
});

// fetch — delegate the bypass decision to the pure, unit-tested `shouldBypass`.
// A single early return is the entire contract (T-24-01); no inline bypass branches.
sw.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	// quick-261213-cacheall: metadata SWR + cover cache-first, ahead of the shell bypass.
	if (apiCachePolicy(url, event.request, sw.location.origin) === 'swr' || isCoverImage(event.request)) {
		event.respondWith(
			(async () => {
				const cache = await caches.open(RUNTIME_CACHE);
				const hit = await cache.match(event.request);
				const network = fetch(event.request)
					.then(async (res) => {
						if (res.status === 200 || res.type === 'opaque') {
							await cache.put(event.request, res.clone()).catch(() => {});
							const keys = await cache.keys();
							for (let i = 0; i < keys.length - RUNTIME_CACHE_CAP; i++) await cache.delete(keys[i]);
						}
						return res;
					})
					.catch(() => null);
				if (hit) {
					event.waitUntil(network.then(() => {}));
					return hit;
				}
				const res = await network;
				if (res) return res;
				throw new Error('offline and not cached');
			})()
		);
		return;
	}
	if (shouldBypass(url, event.request, sw.location.origin)) return;

	event.respondWith(
		(async () => {
			const cache = await caches.open(CACHE);
			// cache-first for known shell assets
			if (ASSETS.includes(url.pathname)) {
				const hit = await cache.match(url.pathname);
				if (hit) return hit;
			}
			// otherwise network, caching successful (200) same-origin responses
			try {
				// RAW fetch (not apiFetch — fetch→apiFetch audit): the SERVICE WORKER's own network pass for
				// an intercepted Request. Runs in the SW scope (no apiFetch/governor there); not a client /api call.
				const res = await fetch(event.request);
				// Only cache basic, non-redirected, same-origin 200 responses. `Cache.put()`
				// THROWS a TypeError on a redirect-followed response (`res.redirected === true`)
				// or a non-basic response — a 3xx trailing-slash/SSR/edge redirect resolves to a
				// 200 with `redirected === true`, and putting it would reject `respondWith` and
				// surface a network error on the primary app-shell path (CR-01). Guard the type +
				// redirect flag, and `.catch()` the put so a cache-write failure can never reject
				// the response we return.
				if (res.status === 200 && res.type === 'basic' && !res.redirected) {
					const copy = res.clone();
					void cache.put(event.request, copy).catch(() => {});
				}
				return res;
			} catch {
				const hit = await cache.match(event.request);
				if (hit) return hit;
				// quick-261213-offnav: offline navigation → cached shell; the SPA router
				// renders the deep-linked route from on-device data (library/search work).
				if (isNavigationRequest(event.request)) {
					const shell = await cache.match(SHELL_PATH);
					if (shell) return shell;
				}
				throw new Error('offline and not cached');
			}
		})()
	);
});
