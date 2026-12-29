// Two services that live on the page itself: the on-screen keyboard watcher, and the loader of the
// human check for comments.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchKeyboard } from './keyboard-open';

describe('watchKeyboard', () => {
	const vv = Object.assign(new EventTarget(), { height: 900 });
	const onChange = vi.fn();
	let stop: () => void;
	const height = (h: number) => {
		vv.height = h;
		vv.dispatchEvent(new Event('resize'));
	};
	beforeEach(() => {
		onChange.mockReset();
		vv.height = 900;
		vi.stubGlobal('visualViewport', vv);
		Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
		document.body.innerHTML = '<input id="i" /><button id="b"></button>';
		stop = watchKeyboard(onChange);
	});
	afterEach(() => {
		stop();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('reports open once and closed once', () => {
		document.getElementById('i')!.focus();
		expect(onChange).not.toHaveBeenCalled();
		height(500);
		height(480);
		expect(onChange.mock.calls).toEqual([[true]]);
		height(900);
		expect(onChange.mock.calls).toEqual([[true], [false]]);
	});

	it.each([
		['for a button', () => document.getElementById('b')!.focus()],
		['for nothing', () => document.getElementById('i')!.blur()]
	])('leaving the text field %s closes it, also before the screen grows back', (_n, leave) => {
		vi.useFakeTimers();
		document.getElementById('i')!.focus();
		height(500);
		leave();
		vi.runAllTimers();
		expect(onChange).toHaveBeenLastCalledWith(false);
	});

	it('a rotated phone is not a keyboard', () => {
		document.getElementById('i')!.focus();
		const width = window.innerWidth;
		Object.defineProperty(window, 'innerWidth', { value: width + 400, configurable: true });
		height(400);
		expect(onChange).not.toHaveBeenCalled();
		Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
	});

	it('stops when told to', () => {
		document.getElementById('i')!.focus();
		stop();
		height(500);
		expect(onChange).not.toHaveBeenCalled();
	});
});

describe('loadTurnstile', () => {
	const w = window as unknown as { turnstile?: unknown };
	let load: typeof import('./turnstile-widget').loadTurnstile;
	let added: HTMLScriptElement[];
	beforeEach(async () => {
		added = [];
		delete w.turnstile;
		vi.spyOn(document.head, 'appendChild').mockImplementation((n) => (added.push(n as unknown as HTMLScriptElement), n));
		vi.resetModules();
		load = (await import('./turnstile-widget')).loadTurnstile;
	});
	afterEach(() => vi.restoreAllMocks());

	it('adds the script once for all who wait, and gives them the widget', async () => {
		const both = Promise.all([load(), load()]);
		expect(added).toHaveLength(1);
		expect(added[0].src).toBe('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
		const api = (w.turnstile = { render() {} });
		added[0].onload!(new Event('load'));
		expect(await both).toEqual([api, api]);
		expect(await load()).toBe(api);
		expect(added).toHaveLength(1);
	});

	it('a blocked script is null, and the next try loads it again', async () => {
		const first = load();
		added[0].onerror!(new Event('error'));
		expect(await first).toBeNull();
		void load();
		expect(added).toHaveLength(2);
	});
});
