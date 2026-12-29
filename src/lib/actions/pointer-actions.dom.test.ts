// The gesture and focus actions, mounted on a real element: mouse-drag on a shelf, pull a sheet down
// to close it, Tab inside a dialog, and the list that grows near its end.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dragScroll } from './dragScroll';
import { dragClose } from './dragClose';
import { focusTrap } from './focusTrap';
import { growOnScroll } from './growOnScroll';

vi.mock('$lib/stores/settings.svelte', () => ({ settings: { reduceMotion: true } })); // snaps land at once

type Handle<P> = { update(p: P): void; destroy(): void };
const run = <P>(action: unknown, node: HTMLElement, param?: P) =>
	(action as (n: HTMLElement, p?: P) => Handle<P>)(node, param);

let node: HTMLElement;
beforeEach(() => {
	document.body.innerHTML = '<div id="n"></div>';
	node = document.getElementById('n')!;
});
afterEach(() => vi.unstubAllGlobals());

function pointer(target: EventTarget, type: string, at: { x?: number; y?: number; t?: number; kind?: string; button?: number } = {}) {
	const e = new Event(type, { bubbles: true, cancelable: true });
	for (const [k, v] of Object.entries({
		clientX: at.x ?? 0,
		clientY: at.y ?? 0,
		pointerType: at.kind ?? 'mouse',
		button: at.button ?? 0,
		pointerId: 1,
		timeStamp: at.t ?? 0
	}))
		Object.defineProperty(e, k, { value: v });
	target.dispatchEvent(e);
	return e;
}
const click = () => {
	const e = new Event('click', { bubbles: true, cancelable: true });
	node.dispatchEvent(e);
	return e;
};

describe('dragScroll: mouse-drag on a shelf', () => {
	const drag = (from: number, to: number, at = {}) => {
		pointer(node, 'pointerdown', { x: from, ...at });
		pointer(window, 'pointermove', { x: to, ...at });
	};

	it('pans the row, also when the pointer has left it, and stops at the release', () => {
		run(dragScroll, node);
		node.scrollLeft = 100;
		drag(200, 150);
		expect(node.scrollLeft).toBe(150);
		pointer(window, 'pointerup');
		pointer(window, 'pointermove', { x: 0 });
		expect(node.scrollLeft).toBe(150);
	});

	it('a drag does not open the tile under it; the next click and a plain click do', () => {
		run(dragScroll, node);
		drag(200, 150);
		pointer(window, 'pointerup');
		expect(click().defaultPrevented).toBe(true);
		expect(click().defaultPrevented).toBe(false);
		drag(200, 197);
		pointer(window, 'pointerup');
		expect(click().defaultPrevented).toBe(false);
	});

	it('turns snapping and text selection off for the drag only', () => {
		node.style.scrollSnapType = 'x mandatory';
		run(dragScroll, node);
		drag(200, 150);
		expect([node.style.scrollSnapType, node.style.userSelect, node.style.cursor]).toEqual(['none', 'none', 'grabbing']);
		pointer(window, 'blur');
		expect([node.style.scrollSnapType, node.style.userSelect, node.style.cursor]).toEqual(['x mandatory', '', 'grab']);
	});

	it('leaves touch and the right button alone, and stops the browser dragging the cover', () => {
		run(dragScroll, node);
		drag(200, 150, { kind: 'touch' });
		drag(200, 150, { button: 2 });
		expect(node.scrollLeft).toBe(0);
		expect(pointer(node, 'dragstart').defaultPrevented).toBe(true);
	});

	it('disabled or destroyed, it does nothing', () => {
		const h = run<object>(dragScroll, node);
		h.update({ enabled: false });
		drag(200, 150);
		expect(node.scrollLeft).toBe(0);
		expect(pointer(node, 'dragstart').defaultPrevented).toBe(false);
		h.update({});
		drag(200, 150);
		h.destroy();
		pointer(window, 'pointermove', { x: 0 });
		expect(node.scrollLeft).toBe(50);
	});
});

describe('dragClose: pull a sheet down to close it', () => {
	const onclose = vi.fn();
	let h: Handle<object>;
	beforeEach(() => {
		onclose.mockReset();
		h = run<object>(dragClose, node, { onclose });
	});
	/** A slow pull of `px`: far apart in time, so distance decides and not speed. */
	const pull = (px: number, target: EventTarget = node) => {
		pointer(target, 'pointerdown', { y: 0, t: 0 });
		pointer(node, 'pointermove', { y: px, t: 5000 });
		pointer(node, 'pointermove', { y: px, t: 10000 });
	};

	it('closes past the threshold; below it the sheet goes back', () => {
		pull(119);
		expect(node.style.transform).toBe('translateY(119px)');
		pointer(node, 'pointerup');
		expect(onclose).not.toHaveBeenCalled();
		expect(node.style.transform).toBe('');
		pull(120);
		pointer(node, 'pointerup');
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('a short fast flick closes it', () => {
		pointer(node, 'pointerdown', { y: 0, t: 0 });
		for (const t of [10, 20, 30, 40]) pointer(node, 'pointermove', { y: t * 1.5, t });
		pointer(node, 'pointerup');
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('scrolling up inside the sheet is not a pull', () => {
		node.scrollTop = 40;
		pull(300);
		expect(node.style.transform).toBe('');
		pointer(node, 'pointerup');
		expect(onclose).not.toHaveBeenCalled();
	});

	it('a press on a no-drag control, and a disabled sheet, do not move', () => {
		node.innerHTML = '<div data-no-drag><i></i></div>';
		pull(300, node.querySelector('i')!);
		pointer(node, 'pointerup');
		h.update({ onclose, enabled: false });
		pull(300);
		pointer(node, 'pointerup');
		expect(onclose).not.toHaveBeenCalled();
	});

	it('a cancelled pull closes on distance only', () => {
		pull(60);
		pointer(node, 'pointercancel');
		expect(onclose).not.toHaveBeenCalled();
		pull(200);
		pointer(node, 'lostpointercapture');
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('destroyed, it lets go of the element', () => {
		h.destroy();
		pull(300);
		pointer(node, 'pointerup');
		expect(onclose).not.toHaveBeenCalled();
		expect([node.style.touchAction, node.style.userSelect]).toEqual(['', '']);
	});
});

describe('focusTrap: Tab stays inside the dialog', () => {
	const tab = (shiftKey = false, key = 'Tab') => {
		const e = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
		(node.contains(document.activeElement) ? document.activeElement! : node).dispatchEvent(e);
		return e;
	};
	const focused = () => document.activeElement?.id;
	let opener: HTMLElement;
	beforeEach(() => {
		document.body.innerHTML = '<button id="opener"></button><div id="n"><button id="a"></button><button id="b"></button><button id="z"></button></div>';
		node = document.getElementById('n')!;
		opener = document.getElementById('opener')!;
		opener.focus();
	});

	it('starts on the first control and wraps at both ends', () => {
		run(focusTrap, node);
		expect(focused()).toBe('a');
		tab(true);
		expect(focused()).toBe('z');
		tab();
		expect(focused()).toBe('a');
	});

	it('leaves the browser to move between the middle controls, and other keys alone', () => {
		run(focusTrap, node);
		document.getElementById('b')!.focus();
		expect(tab().defaultPrevented).toBe(false);
		document.getElementById('z')!.focus();
		expect(tab(false, 'Escape').defaultPrevented).toBe(false);
		expect(focused()).toBe('z');
	});

	it('a dialog with no control holds the focus itself', () => {
		node.innerHTML = '<p>text</p>';
		run(focusTrap, node);
		expect(focused()).toBe('n');
		expect(tab().defaultPrevented).toBe(true);
		expect(focused()).toBe('n');
	});

	it('closing gives the focus back to the button that opened it', () => {
		run(focusTrap, node).destroy();
		expect(focused()).toBe('opener');
	});
});

describe('growOnScroll: the list grows near its end', () => {
	let live: { near: () => void; far: () => void }[];
	beforeEach(() => {
		live = [];
		vi.stubGlobal('IntersectionObserver', class {
			private entry: (typeof live)[number];
			constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
				this.entry = { near: () => cb([{ isIntersecting: true }]), far: () => cb([{ isIntersecting: false }]) };
			}
			observe() {
				live.push(this.entry);
			}
			disconnect() {
				live = live.filter((e) => e !== this.entry);
			}
		});
	});

	it('asks for the next page when the end comes near, not when it goes away', () => {
		const onGrow = vi.fn();
		run(growOnScroll, node, { onGrow, enabled: true });
		live[0].far();
		expect(onGrow).not.toHaveBeenCalled();
		live[0].near();
		expect(onGrow).toHaveBeenCalledTimes(1);
	});

	it('watches only while there is more, with one observer', () => {
		const onGrow = vi.fn();
		const h = run<object>(growOnScroll, node, { onGrow, enabled: false });
		expect(live).toHaveLength(0);
		h.update({ onGrow, enabled: true });
		const first = live[0];
		h.update({ onGrow, enabled: true }); // a parent render with the same values
		expect(live).toEqual([first]);
		h.update({ onGrow: vi.fn(), enabled: true });
		expect(live).toHaveLength(1);
		expect(live[0]).not.toBe(first);
		h.destroy();
		expect(live).toHaveLength(0);
	});

	it('does not break where the browser has no observer', () => {
		vi.stubGlobal('IntersectionObserver', undefined);
		expect(() => run(growOnScroll, node, { onGrow: vi.fn(), enabled: true })).not.toThrow();
	});
});
