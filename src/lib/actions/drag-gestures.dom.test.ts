// The two drag actions whose gesture no test ran: dragScroll (pan a shelf with the mouse) and
// dragClose (pull a sheet down to close it). A tap must stay a tap in both. (coverage-270101)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dragScroll } from './dragScroll';
import { dragClose } from './dragClose';

let node: HTMLElement;
let child: HTMLButtonElement;
let action: { update(o: never): void; destroy(): void };
const tapped = vi.fn();
type Init = { x?: number; y?: number; t?: number; type?: string; button?: number };
function fire(target: EventTarget, type: string, { x = 0, y = 0, t = 0, type: pointerType = 'mouse', button = 0 }: Init = {}) {
	const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
	Object.defineProperties(e, { pointerType: { value: pointerType }, pointerId: { value: 1 }, timeStamp: { value: t } });
	target.dispatchEvent(e);
	return e;
}

beforeEach(() => {
	tapped.mockReset();
	node = document.body.appendChild(document.createElement('div'));
	child = node.appendChild(document.createElement('button'));
	child.addEventListener('click', tapped);
});
afterEach(() => {
	action.destroy();
	node.remove();
});

describe('dragScroll', () => {
	beforeEach(() => {
		node.style.scrollSnapType = 'x mandatory';
		node.scrollLeft = 100;
		action = dragScroll(node, undefined) as typeof action;
	});
	/** Press on the tile, move to `x` off the row, release, and let the browser click. */
	function pan(x: number, init: Init = {}) {
		fire(child, 'pointerdown', init);
		fire(window, 'pointermove', { ...init, x });
		fire(window, 'pointerup', { ...init, x });
		child.click();
	}

	it('pans the row against the pointer and swallows the one click that follows', () => {
		pan(-40);
		expect(node.scrollLeft).toBe(140);
		expect(tapped).not.toHaveBeenCalled();
		child.click();
		expect(tapped).toHaveBeenCalledTimes(1);
	});

	it('a shaky tap still plays the tile', () => {
		pan(4);
		expect(tapped).toHaveBeenCalledTimes(1);
	});

	it('out and back is a drag too', () => {
		fire(child, 'pointerdown');
		fire(window, 'pointermove', { x: 50 });
		fire(window, 'pointermove', { x: 0 });
		fire(window, 'pointerup');
		child.click();
		expect(tapped).not.toHaveBeenCalled();
	});

	it.each([
		['touch, which scrolls natively', { type: 'touch' }],
		['the right button', { button: 2 }]
	])('leaves %s alone', (_n, init) => {
		pan(-40, init);
		expect(node.scrollLeft).toBe(100);
		expect(tapped).toHaveBeenCalledTimes(1);
	});

	it('snap and selection are off only while panning; losing the window ends the pan', () => {
		fire(child, 'pointerdown');
		expect([node.style.scrollSnapType, node.style.userSelect]).toEqual(['none', 'none']);
		fire(window, 'blur');
		expect([node.style.scrollSnapType, node.style.userSelect]).toEqual(['x mandatory', '']);
		fire(window, 'pointermove', { x: -40 });
		expect(node.scrollLeft).toBe(100);
	});

	it('a cover cannot be picked up, which would cancel the pan', () => {
		expect(fire(child, 'dragstart').defaultPrevented).toBe(true);
		action.update({ enabled: false } as never);
		expect(fire(child, 'dragstart').defaultPrevented).toBe(false);
		pan(-40);
		expect(node.scrollLeft).toBe(100);
	});
});

describe('dragClose', () => {
	const onclose = vi.fn();
	beforeEach(() => {
		onclose.mockReset();
		node.setPointerCapture = vi.fn();
		action = dragClose(node, { onclose }) as typeof action;
	});
	/** Slow pull from the child to `y`, then `end`. */
	function pull(y: number, end = 'pointerup', from: EventTarget = child) {
		fire(from, 'pointerdown');
		fire(node, 'pointermove', { y: y / 2, t: 1000 });
		fire(node, 'pointermove', { y, t: 2000 });
		fire(node, end, { y, t: 2000 });
	}

	it('the sheet follows the finger, and a far pull closes it once', () => {
		fire(child, 'pointerdown');
		fire(node, 'pointermove', { y: 60, t: 1000 });
		expect(node.style.transform).toBe('translateY(60px)');
		fire(node, 'pointermove', { y: 130, t: 2000 });
		fire(node, 'pointerup', { y: 130, t: 2000 });
		expect(onclose).toHaveBeenCalledTimes(1);
		expect(node.style.transform).toBe('');
	});

	it('a short fast flick closes; a short slow pull does not', () => {
		pull(60);
		expect(onclose).not.toHaveBeenCalled();
		fire(child, 'pointerdown');
		fire(node, 'pointermove', { y: 10, t: 10 });
		fire(node, 'pointermove', { y: 60, t: 30 });
		fire(node, 'pointerup', { y: 60, t: 30 });
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('a tap never captures the pointer, so the button under it gets its click', () => {
		pull(6);
		expect(node.setPointerCapture).not.toHaveBeenCalled();
		expect(onclose).not.toHaveBeenCalled();
	});

	it('a scrolled sheet scrolls instead of closing', () => {
		node.scrollTop = 50;
		pull(200);
		expect(onclose).not.toHaveBeenCalled();
		expect(node.style.transform).toBe('');
	});

	it('a pull inside an opted-out box, or while disabled, does nothing', () => {
		child.dataset.noDrag = '';
		pull(200);
		delete child.dataset.noDrag;
		action.update({ onclose, enabled: false } as never);
		pull(200);
		expect(onclose).not.toHaveBeenCalled();
	});

	it('a cancelled pull closes only past the threshold; a lost capture of the CHILD is ignored', () => {
		pull(60, 'pointercancel');
		expect(onclose).not.toHaveBeenCalled();
		fire(child, 'pointerdown');
		fire(node, 'pointermove', { y: 130, t: 1000 });
		fire(child, 'lostpointercapture');
		expect(onclose).not.toHaveBeenCalled();
		fire(node, 'lostpointercapture');
		expect(onclose).toHaveBeenCalledTimes(1);
	});
});
