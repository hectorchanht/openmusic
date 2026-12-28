// PWA service-worker UPDATE watcher (quick-260713-7pi). Svelte 5 runes singleton —
// mirrors the online/overlays store shape (a browser-guarded init() that attaches
// listeners and returns a teardown, called from the app shell's onMount).
//
// WHY this exists: SvelteKit auto-registers `service-worker.ts` (svelte.config.js
// `serviceWorker: { register: !native }`) but only checks for a new build on page load.
// A long-open home-screen PWA therefore keeps serving the OLD cached bundle after a
// deploy until every window is closed — the confirmed cause of "the fix is live on the
// web but my Android PWA still shows the old behavior". This watcher surfaces a Reload
// prompt the moment a new SW is waiting, and forces an update check on refocus.
//
// SAFETY: a reload must never cut background audio (the app's core value), so the new SW
// does not skipWaiting() on install. It is activated in two cases, each ending in a single
// controllerchange-driven reload:
//   - the user taps Reload → applyUpdate();
//   - the user comes back after IDLE_MS away, with nothing playing or open for input, and no
//     other tab of the app exists (the waiting SW checks that, see service-worker.ts).
//     Never while hidden: a paused song must stay resumable from the lock screen.
// The banner can be closed; it stays closed for that build and returns for the next one.
import { browser } from '$app/environment';

const DISMISSED_KEY = 'openmusic:update-dismissed:v1';
/** Longer than a sign-in code lives (15 min), so going to read the email never reloads the form. */
export const IDLE_MS = 30 * 60 * 1000;

class SwUpdate {
	/** True once a NEW service worker is installed and waiting to take over. Drives the
	 *  app-shell "new version — Reload" banner. */
	updateReady = $state<boolean>(false);

	// Internal, non-reactive (house convention: plain class fields, not $state — the UI
	// never reads these reactively).
	private reg: ServiceWorkerRegistration | null = null;
	private refreshing = false; // controllerchange reload guard (never reload twice)
	private started = false;
	private version: string | null = null; // the waiting build, when known
	private hiddenAt: number | null = null;

	/**
	 * Attach the update listeners. No-op under SSR or when the browser has no Service
	 * Worker support / no registration (e.g. the Capacitor native build, where the SW is
	 * not registered). Returns a teardown that detaches every listener. `isBusy` = a reload now
	 * would interrupt something (playback, a download, a form).
	 */
	init(isBusy: () => boolean = () => false): () => void {
		if (!browser || this.started) return () => {};
		if (!('serviceWorker' in navigator)) return () => {};
		this.started = true;

		// debug home-mobile-lcp-simulated-31s: `controllerchange` ALSO fires on the FIRST-EVER install —
		// a cold visit has no controller, the new SW activates at once (nothing to wait on) and its
		// `clients.claim()` takes the open page. Reloading there threw away every cold load ~3.7 s in
		// (after the ~160-asset precache), flashed the page, and made Lighthouse count the whole first
		// load as pre-LCP (31 s simulated LCP on a 0.2 s text paint). Only a control TRANSFER — a
		// controller already existed, i.e. the user tapped Reload (applyUpdate) — reloads.
		let hadController = !!navigator.serviceWorker.controller;
		const onControllerChange = () => {
			if (!hadController) {
				hadController = true; // first install claimed us; a later real update still reloads
				return;
			}
			// The waiting SW just took control (after applyUpdate()). Reload once so the page runs
			// the fresh bundle + matching hashed assets.
			if (this.refreshing) return;
			this.refreshing = true;
			location.reload();
		};
		const onVisibility = () => {
			// A long-open PWA only re-checks for a new SW when we ask. On refocus, poke the
			// registration so a post-deploy update is detected promptly.
			if (document.visibilityState !== 'visible') {
				this.hiddenAt = Date.now();
				return;
			}
			const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
			this.hiddenAt = null;
			if (away >= IDLE_MS && this.reg?.waiting && !isBusy()) {
				this.reg.waiting.postMessage({ type: 'SKIP_WAITING_IF_ALONE' });
			}
			void this.reg?.update().catch(() => {});
		};

		navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
		document.addEventListener('visibilitychange', onVisibility);

		// Resolve the SvelteKit-created registration and wire update detection onto it.
		void navigator.serviceWorker.ready
			.then((reg) => {
				this.reg = reg;
				// A worker may already be waiting from a prior load (deploy happened, page
				// reopened) — surface it immediately. `controller` present = not first install.
				if (reg.waiting && navigator.serviceWorker.controller) void this.offer();

				reg.addEventListener('updatefound', () => {
					const installing = reg.installing;
					if (!installing) return;
					installing.addEventListener('statechange', () => {
						// `installed` WITH an existing controller = an UPDATE (a fresh first-ever
						// install has no controller yet, and must NOT prompt).
						if (installing.state === 'installed' && navigator.serviceWorker.controller) {
							void this.offer();
						}
					});
				});
			})
			.catch(() => {});

		return () => {
			navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
			document.removeEventListener('visibilitychange', onVisibility);
			this.started = false;
		};
	}

	/** Show the banner, unless the user already closed it for this very build. */
	private async offer(): Promise<void> {
		this.version = await deployedVersion();
		let dismissed: string | null = null;
		try {
			dismissed = localStorage.getItem(DISMISSED_KEY);
		} catch {
			/* storage blocked — show it */
		}
		this.updateReady = this.version === null || this.version !== dismissed;
	}

	/** Close the banner for this build. With the version unknown (offline), only until the next load. */
	dismiss(): void {
		this.updateReady = false;
		if (this.version === null) return;
		try {
			localStorage.setItem(DISMISSED_KEY, this.version);
		} catch {
			/* storage blocked — closed for this visit only */
		}
	}

	/**
	 * Apply the waiting update: tell the waiting SW to activate now. The SW's message
	 * handler calls skipWaiting(); its activate calls clients.claim(); the resulting
	 * controllerchange reloads the page (once) via the init() handler. User-triggered only.
	 */
	applyUpdate(): void {
		if (!browser) return;
		const worker = this.reg?.waiting ?? navigator.serviceWorker?.controller ?? null;
		worker?.postMessage({ type: 'SKIP_WAITING' });
		// Clear the flag so the banner leaves; the reload follows on controllerchange.
		this.updateReady = false;
	}
}

/** The build the server has now, from SvelteKit's own version file; null when unreachable. */
async function deployedVersion(): Promise<string | null> {
	try {
		// no-cache: the answer must be the build the server has right now
		const res = await fetch('/_app/version.json', { cache: 'no-store' });
		const v = ((await res.json()) as { version?: unknown }).version;
		return res.ok && typeof v === 'string' ? v : null;
	} catch {
		return null;
	}
}

export const swUpdate = new SwUpdate();
