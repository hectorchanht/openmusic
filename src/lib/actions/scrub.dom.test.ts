import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrub } from './scrub';

// use:scrub, the seek bar. Promise under test: audio moves exactly once per release, never on a
// cancelled drag, and the fraction is always 0..1.

let node: HTMLElement;
let action: { update?: (o: never) => void; destroy?: () => void };
const cb = { onSeek: vi.fn(), onPreview: vi.fn(), onScrubStart: vi.fn(), onScrubEnd: vi.fn() };

function fire(type: string, clientX = 0, target: Element = node) {
	const e = new MouseEvent(type, { clientX, bubbles: true });
	Object.defineProperty(e, 'pointerId', { value: 1 });
	target.dispatchEvent(e);
}

beforeEach(() => {
	vi.clearAllMocks();
	node = document.createElement('div');
	node.setPointerCapture = vi.fn();
	node.releasePointerCapture = vi.fn();
	node.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;
	document.body.appendChild(node);
	action = scrub(node, cb) as typeof action;
});
afterEach(() => {
	action.destroy?.();
	node.remove();
});

describe('use:scrub', () => {
	it('a tap seeks once to the tapped point', () => {
		fire('pointerdown', 150);
		expect(cb.onPreview).toHaveBeenCalledWith(0.25);
		expect(cb.onSeek).not.toHaveBeenCalled();
		fire('pointerup', 150);
		expect(cb.onSeek.mock.calls).toEqual([[0.25]]);
		expect(cb.onScrubEnd).toHaveBeenCalledTimes(1);
	});

	it('a drag previews and clamps past both ends, and seeks only on release', () => {
		fire('pointerdown', 200);
		fire('pointermove', 9999);
		fire('pointermove', -50);
		expect(cb.onPreview.mock.calls).toEqual([[0.5], [1], [0]]);
		expect(cb.onSeek).not.toHaveBeenCalled();
		fire('pointerup', 300);
		expect(cb.onSeek.mock.calls).toEqual([[1]]);
	});

	it.each(['pointercancel', 'lostpointercapture'])('%s ends the drag without seeking', (type) => {
		fire('pointerdown', 200);
		fire(type, 250);
		fire('pointerup', 250);
		expect(cb.onSeek).not.toHaveBeenCalled();
		expect(cb.onScrubEnd).toHaveBeenCalledTimes(1);
	});

	it("a child's lost capture does not end the drag", () => {
		const child = node.appendChild(document.createElement('i'));
		fire('pointerdown', 200);
		fire('lostpointercapture', 0, child);
		fire('pointerup', 300);
		expect(cb.onSeek.mock.calls).toEqual([[1]]);
	});

	it('the press does not reach the collapse handler above', () => {
		const above = vi.fn();
		document.body.addEventListener('pointerdown', above, { once: true });
		fire('pointerdown', 200);
		expect(above).not.toHaveBeenCalled();
	});

	it('disabled, zero-width and destroyed rails are safe', () => {
		action.update?.({ ...cb, enabled: false } as never);
		fire('pointerdown', 200);
		expect(cb.onScrubStart).not.toHaveBeenCalled();
		action.update?.(cb as never);
		node.getBoundingClientRect = () => ({ left: 0, width: 0 }) as DOMRect;
		fire('pointerdown', 200);
		expect(cb.onPreview).toHaveBeenCalledWith(0);
		action.destroy?.();
		fire('pointerup', 200);
		expect(cb.onSeek).not.toHaveBeenCalled();
	});
});
