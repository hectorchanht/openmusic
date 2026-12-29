// Settings > Home: a finger on the handle moves a section. dragReorder.test.ts covers the index math;
// this file runs the gesture on real elements.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dragReorder } from './dragReorder';
import { settings } from '$lib/stores/settings.svelte';

const onReorder = vi.fn();
let list: HTMLElement;
let action: { update?: (o: { onReorder: typeof onReorder; enabled?: boolean }) => void; destroy?: () => void };
const row = (i: number) => list.children[i] as HTMLElement;
const handle = (i: number) => row(i).querySelector('[data-reorder-handle]') as HTMLElement;
function fire(target: Element, type: string, clientY = 0) {
	const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
	target.dispatchEvent(e);
	return e;
}

beforeEach(() => {
	onReorder.mockReset();
	settings.reduceMotion = false;
	list = document.createElement('ul');
	list.innerHTML = [0, 1, 2]
		.map((i) => `<li data-reorder-index="${i}"><span class="label">x</span><button data-reorder-handle><i></i></button></li>`)
		.join('');
	document.body.appendChild(list);
	[0, 1, 2].forEach((i) => (row(i).getBoundingClientRect = () => ({ top: i * 40, height: 40 }) as DOMRect));
	action = dragReorder(list, { onReorder }) as typeof action;
});
afterEach(() => {
	action.destroy?.();
	list.remove();
});

describe('dragReorder gesture', () => {
	it('dropping row 0 on row 2 reorders once, and the lift goes away', () => {
		const down = fire(handle(0).firstElementChild!, 'pointerdown', 10);
		expect(down.defaultPrevented).toBe(true);
		expect(row(0).style.opacity).toBe('0.6');
		fire(handle(0), 'pointermove', 60);
		fire(handle(0), 'pointerup', 100);
		fire(handle(0), 'pointerup', 100);
		expect(onReorder.mock.calls).toEqual([[0, 2]]);
		expect(row(0).style.opacity).toBe('');
	});

	it.each([
		['a drop on its own row', () => (fire(handle(1), 'pointerdown', 50), fire(handle(1), 'pointerup', 55))],
		['a cancelled drag', () => (fire(handle(0), 'pointerdown', 10), fire(handle(0), 'pointercancel', 100))],
		['a press beside the handle', () => (fire(row(0).querySelector('.label')!, 'pointerdown', 10), fire(row(0), 'pointerup', 100))]
	])('%s changes nothing', (_n, act) => {
		act();
		expect(onReorder).not.toHaveBeenCalled();
		expect(row(0).style.opacity).toBe('');
	});

	it('reduced motion: no lift, the move still works', () => {
		settings.reduceMotion = true;
		fire(handle(2), 'pointerdown', 90);
		expect(row(2).style.opacity).toBe('');
		fire(handle(2), 'pointerup', -5);
		expect(onReorder.mock.calls).toEqual([[2, 0]]);
	});

	it('a disabled list and a removed list do not react', () => {
		action.update?.({ onReorder, enabled: false });
		fire(handle(0), 'pointerdown', 10);
		fire(handle(0), 'pointerup', 100);
		action.update?.({ onReorder, enabled: true });
		action.destroy?.();
		expect(fire(handle(0), 'pointerdown', 10).defaultPrevented).toBe(false);
		fire(handle(0), 'pointerup', 100);
		expect(onReorder).not.toHaveBeenCalled();
	});
});
