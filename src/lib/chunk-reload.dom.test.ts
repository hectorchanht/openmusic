// CHUNK-RELOAD-GATE (openmusic-500-right-after-deploy-2026-12-31): a page opened seconds after a deploy
// asked for a JS chunk the edge did not serve yet and stayed on SvelteKit's bare "500 Internal Error".
// Runs the real inline script of app.html and the real client hook. The browser proof is
// scripts/chunk-reload-live-check.mjs.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ navigating: { to: null as unknown } }));
vi.mock('$app/state', () => ({ navigating: nav.navigating }));
import { handleError } from '../hooks.client';

const html = readFileSync('src/app.html', 'utf-8');
const code = html.match(/<script id="om-chunk-reload">([\s\S]*?)<\/script>/)?.[1] ?? '';
const HERE = 'https://openmusic.lol/settings';
const CHROME = new TypeError(`Failed to fetch dynamically imported module: ${HERE}/_app/immutable/nodes/28.x.js`);

let loc: { href: string; reload: ReturnType<typeof vi.fn> };
let rejection: ((e: { reason: unknown }) => void) | undefined;
let session: { playbackState: string };
/** A page load: the script runs afresh, sessionStorage stays. */
const load = (storage: unknown = sessionStorage) => {
	loc = { href: HERE, reload: vi.fn() };
	const win = { addEventListener: (_: string, f: typeof rejection) => (rejection = f) } as unknown as Window;
	new Function('window', 'location', 'sessionStorage', 'navigator', code)(win, loc, storage, { mediaSession: session });
	window.omReloadOnce = win.omReloadOnce;
};
const settle = () => vi.advanceTimersByTime(10_000);
const fail = (error: unknown = CHROME, url = HERE) =>
	handleError({ error, event: { url: new URL(url) }, status: 500, message: 'Internal Error' } as never);

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	sessionStorage.clear();
	session = { playbackState: 'none' };
	nav.navigating.to = null;
	document.body.innerHTML = '<div id="om-splash"></div>';
	load();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('CHUNK-RELOAD-GATE', () => {
	it('sits before the app, so it works when the very first chunk is missing', () => {
		expect(code).not.toBe('');
		expect(html.indexOf('id="om-chunk-reload"')).toBeLessThan(html.indexOf('<div style="display: contents">'));
	});

	it.each([
		['Chrome', CHROME],
		['Firefox', new TypeError(`error loading dynamically imported module: ${HERE}/x.js`)],
		['Safari', new TypeError('Importing a module script failed.')]
	])('first load, chunk missing (%s): one reload and no error page meanwhile', async (_, error) => {
		const shown = vi.fn();
		void Promise.resolve(fail(error)).then(shown);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(loc.reload).toHaveBeenCalledTimes(1);
		expect(shown).not.toHaveBeenCalled();
	});

	it('still missing after the reload: the normal error page, no second reload', () => {
		fail();
		settle();
		load();
		expect(fail()).toBeUndefined();
		settle();
		expect(loc.reload).not.toHaveBeenCalled();
	});

	it('a later deploy gets its own try', () => {
		fail();
		vi.advanceTimersByTime(61_000);
		load();
		fail();
		settle();
		expect(loc.reload).toHaveBeenCalledTimes(1);
	});

	it('the entry chunk is missing (SvelteKit never starts): one reload', () => {
		rejection?.({ reason: CHROME });
		settle();
		expect(loc.reload).toHaveBeenCalledTimes(1);
	});

	it('a tapped page is the one that loads', () => {
		document.body.innerHTML = '<audio></audio>';
		nav.navigating.to = {};
		fail(CHROME, 'https://openmusic.lol/library');
		settle();
		expect(loc.href).toBe('https://openmusic.lol/library');
	});

	it('never while a song is sounding, nor in the gap before the next one', () => {
		document.body.innerHTML = '<audio></audio>';
		nav.navigating.to = {};
		const audio = document.querySelector('audio')!;
		Object.defineProperty(audio, 'paused', { configurable: true, value: false });
		expect(fail()).toBeUndefined();
		Object.defineProperty(audio, 'paused', { configurable: true, value: true });
		session.playbackState = 'playing';
		expect(fail()).toBeUndefined();
		settle();
		expect(loc.reload).not.toHaveBeenCalled();
	});

	it('no reload for a hover preload, a lazy feature, another error, or blocked storage', () => {
		expect(fail(new Error('boom'))).toBeUndefined();
		load({ getItem: () => { throw new Error('blocked'); } });
		expect(fail()).toBeUndefined();
		document.body.innerHTML = '<audio></audio>'; // the app is up, nothing tapped
		load();
		expect(fail()).toBeUndefined();
		rejection?.({ reason: CHROME });
		settle();
		expect(loc.reload).not.toHaveBeenCalled();
		expect(console.error).toHaveBeenCalledTimes(3); // the hook must not swallow what SvelteKit logs
	});
});
