// watchKeyboard hides the mini-player and tabs while the phone keyboard is up; only its arithmetic
// had a test. If it sticks on "open", the app has no navigation. (coverage-270101)
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchKeyboard } from './keyboard-open';

let vv: EventTarget & { height: number };
let box: HTMLInputElement;
let stop: () => void;
const onChange = vi.fn();
function resize(height: number, width = window.innerWidth) {
	vi.stubGlobal('innerWidth', width);
	vv.height = height;
	vv.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
	vi.useFakeTimers();
	onChange.mockReset();
	vi.stubGlobal('innerWidth', 412);
	vv = Object.assign(new EventTarget(), { height: 800 });
	vi.stubGlobal('visualViewport', vv);
	box = document.body.appendChild(document.createElement('input'));
	stop = watchKeyboard(onChange);
});
afterEach(() => {
	stop();
	box.remove();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('opens once when a focused box loses height, closes when the height is back', () => {
	box.focus();
	resize(460);
	resize(450);
	expect(onChange.mock.calls).toEqual([[true]]);
	resize(800);
	expect(onChange.mock.calls).toEqual([[true], [false]]);
});

it('leaving the box closes it although the height has not come back yet', () => {
	box.focus();
	resize(460);
	box.blur();
	vi.runAllTimers();
	expect(onChange).toHaveBeenLastCalledWith(false);
});

it('turning the phone is not a keyboard', () => {
	box.focus();
	resize(400, 800);
	expect(onChange).not.toHaveBeenCalled();
});

it('after the uninstall it says nothing', () => {
	stop();
	box.focus();
	resize(460);
	expect(onChange).not.toHaveBeenCalled();
});
