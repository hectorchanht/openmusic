import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import VideoStage from './VideoStage.svelte';
import SettingHint from './SettingHint.svelte';

// Canon conv-679 (design-lint T41): a popup the user opened closes on a press outside it, stays
// open on a press inside it, and never closes on a press that only started or only ended outside.
const fire = (el: Element, type: string, id = 1) => {
	el.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, pointerId: id }));
	flushSync();
};
const press = (from: Element, to = from) => {
	fire(from, 'pointerdown');
	fire(to, 'pointerup');
};

describe('POPUP-DISMISS-GATE — popups close on an outside press', () => {
	let host: HTMLElement;
	let outside: HTMLElement;
	let app: ReturnType<typeof mount>;

	beforeEach(() => {
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
		host = document.createElement('div');
		outside = document.createElement('button');
		document.body.appendChild(host);
		document.body.appendChild(outside);
	});
	afterEach(() => {
		unmount(app);
		host.remove();
		outside.remove();
		vi.unstubAllGlobals();
	});

	const cases = [
		{
			name: 'video quality menu',
			open: () => (app = mount(VideoStage, { target: host, props: { videoId: 'probe', onclose: () => {} } })),
			trigger: '.v-qbtn',
			inside: '.v-menu'
		},
		{
			name: 'setting hint',
			open: () => (app = mount(SettingHint, { target: host, props: { text: 'what it does' } })),
			trigger: '.info',
			inside: '.desc'
		}
	];

	for (const c of cases) {
		describe(c.name, () => {
			let trigger: HTMLButtonElement;
			const isOpen = () => trigger.getAttribute('aria-expanded') === 'true';
			const inside = () => host.querySelector(c.inside)!;

			beforeEach(() => {
				c.open();
				flushSync();
				trigger = host.querySelector<HTMLButtonElement>(c.trigger)!;
				trigger.click();
				flushSync();
				expect(isOpen()).toBe(true);
			});

			it('closes on an outside press, even when the page below stops the event', () => {
				outside.addEventListener('pointerup', (e) => e.stopPropagation());
				press(outside);
				expect(isOpen()).toBe(false);
			});

			it('stays open on a press inside, and on one that crosses the edge either way', () => {
				press(inside());
				press(inside(), outside);
				press(outside, inside());
				expect(isOpen()).toBe(true);
			});

			it('stays open when the outside touch turns into a scroll', () => {
				fire(outside, 'pointerdown');
				fire(outside, 'pointercancel');
				fire(outside, 'pointerup');
				expect(isOpen()).toBe(true);
			});

			it('its own button still closes it, and it can be opened again', () => {
				press(trigger);
				trigger.click();
				flushSync();
				expect(isOpen()).toBe(false);
				trigger.click();
				flushSync();
				expect(isOpen()).toBe(true);
				press(outside);
				expect(isOpen()).toBe(false);
			});

			it('Escape closes only the popup, not the layer under it, and gives focus back', () => {
				const below = vi.fn();
				window.addEventListener('keydown', below);
				const esc = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				host.querySelector<HTMLElement>(`${c.inside} button, ${c.trigger}`)!.focus();
				esc();
				flushSync();
				expect(isOpen()).toBe(false);
				expect(below).not.toHaveBeenCalled();
				expect(document.activeElement).toBe(trigger);
				esc();
				expect(below).toHaveBeenCalledTimes(1);
				window.removeEventListener('keydown', below);
			});
		});
	}
});
