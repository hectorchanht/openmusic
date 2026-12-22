// posthog — OpenMusic's product-analytics entry point, now a thin bridge to the
// ONE Dawn fleet module (window.DA, inlined in src/app.html from the canonical
// github.com/hectorchanht/dawn-analytics browser/dawn-analytics.js).
//
// dawn-pseudonymous-analytics-rollout (2026-12-10): this file used to run a
// SECOND PostHog client (posthog-js) beside the inline module — a second
// anonymous ID per device, the request IP stored, and person processing on.
// That broke the fleet guardrails (Hector 2026-11-20: one resettable random
// ID, never bound to an account, no IP stored). Every event now goes through
// DA.track, so it carries the module's guardrails: the single resettable
// 'dawn-anon-id', $ip pinned to 0.0.0.0, no person profile, opt-out + DNT.
// posthog-js is no longer loaded. Pinned by posthog-bridge.test.ts.
//
// Call sites keep the same API (initPosthog / track / trackFirstOpen).
// Fire-and-forget: analytics must never break the app.

import { browser } from '$app/environment';

const FIRST_OPEN_KEY = 'posthog_first_open_seen';

type DawnAnalytics = { track: (event: string, props?: Record<string, unknown>) => void };

function da(): DawnAnalytics | null {
	if (!browser || typeof window === 'undefined') return null;
	try {
		const w = window as unknown as { DA?: DawnAnalytics };
		return w.DA && typeof w.DA.track === 'function' ? w.DA : null;
	} catch {
		return null; // analytics must never break the app
	}
}

/** Kept for call-site compatibility: the inline module self-initialises in app.html. */
export async function initPosthog(): Promise<void> {}

/** Fire-and-forget event capture through the fleet module. No-op when it is absent. */
export function track(event: string, props: Record<string, unknown> = {}): void {
	const m = da();
	if (!m) return;
	try {
		m.track(event, props);
	} catch {
		/* analytics ping failed — ignore */
	}
}

/** app_first_open — exactly once per browser (localStorage flag). */
export function trackFirstOpen(): void {
	if (!da()) return;
	try {
		if (localStorage.getItem(FIRST_OPEN_KEY)) return;
		localStorage.setItem(FIRST_OPEN_KEY, '1');
		const params = new URLSearchParams(location.search);
		let referrerHost = '';
		try {
			referrerHost = document.referrer ? new URL(document.referrer).host : '';
		} catch {
			/* malformed referrer — send none */
		}
		track('app_first_open', {
			// host only (standard §9.2 `outbound` rule): a full referrer URL can carry a query
			referrer: referrerHost,
			utm_source: params.get('utm_source') || '',
			locale: navigator.language || ''
		});
	} catch {
		/* storage unavailable (private mode) — skip */
	}
}
