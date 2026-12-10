// openmusic-pilot-fixes-2026-11-30 #3 — the boot splash's exit. src/app.html paints #om-splash
// (plain HTML + inline CSS) on the very first frame, so a cold start never shows a blank dark
// screen while the ssr=false bundle boots. The root layout calls dismissSplash() from onMount,
// i.e. once the app shell is actually on screen: fade (200ms), then remove the node.

export const SPLASH_ID = 'om-splash';
export const SPLASH_FADE_MS = 220;

interface SplashDoc {
	getElementById(id: string): { classList: { add(c: string): void }; remove(): void } | null;
}

/** Fade the boot splash out and remove it. Safe to call twice and without a document (SSR). */
export function dismissSplash(
	doc: SplashDoc | undefined = typeof document !== 'undefined' ? document : undefined,
	later: (fn: () => void, ms: number) => unknown = setTimeout
): boolean {
	const el = doc?.getElementById(SPLASH_ID);
	if (!el) return false;
	el.classList.add('om-splash-out');
	later(() => el.remove(), SPLASH_FADE_MS);
	return true;
}
