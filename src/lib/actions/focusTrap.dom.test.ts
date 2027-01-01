// focusTrap holds keyboard focus inside every sheet and menu. No test ran it. (coverage-270101)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { focusTrap } from './focusTrap';

let opener: HTMLButtonElement;
let undo: (() => void)[];
const byId = (id: string) => document.getElementById(id)!;
/** Mount a sheet with this content, trapped. Returns the node and its close. */
function open(html: string, parent: HTMLElement = document.body) {
	const node = document.createElement('div');
	node.innerHTML = html;
	parent.appendChild(node);
	const action = focusTrap(node) as { destroy(): void };
	const close = () => (action.destroy(), node.remove());
	undo.push(close);
	return { node, close };
}
/** Press Tab on the focused element; true when the trap moved focus itself. */
function tab(shiftKey = false): boolean {
	const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
	document.activeElement!.dispatchEvent(e);
	return e.defaultPrevented;
}

beforeEach(() => {
	undo = [];
	opener = document.body.appendChild(document.createElement('button'));
	opener.focus();
});
afterEach(() => {
	undo.reverse().forEach((f) => f());
	document.body.innerHTML = '';
});

describe('focusTrap', () => {
	const SHEET = '<button disabled>x</button><button id="a">A</button><a id="b" href="#x">B</a><input id="c">';

	it('opening focuses the first control that can take focus', () => {
		open(SHEET);
		expect(document.activeElement).toBe(byId('a'));
	});

	it('Tab wraps at both ends and is left alone in between', () => {
		open(SHEET);
		expect(tab(true)).toBe(true);
		expect(document.activeElement).toBe(byId('c'));
		expect(tab()).toBe(true);
		expect(document.activeElement).toBe(byId('a'));
		expect(tab()).toBe(false);
	});

	it('a sheet with no control holds focus itself', () => {
		const { node } = open('<p>Saved</p>');
		expect(document.activeElement).toBe(node);
		expect(tab()).toBe(true);
		expect(document.activeElement).toBe(node);
	});

	it('of two nested traps only the inner one answers', () => {
		const outer = open('<button id="out">Out</button>');
		open('<button id="in">In</button>', outer.node); // the last control of both traps
		expect(document.activeElement).toBe(byId('in'));
		tab();
		expect(document.activeElement).toBe(byId('in'));
	});

	it('closing gives focus back to what opened it, unless that is gone', () => {
		open(SHEET).close();
		expect(document.activeElement).toBe(opener);
		const second = open(SHEET);
		opener.remove();
		expect(() => second.close()).not.toThrow();
	});
});
