// arrowKeys — the keyboard half of the WAI-ARIA tabs and menu patterns, for the controls the kit does
// not have (its Tabs take text labels only; ours are icons). Put it on the role="tablist" / role="menu"
// element. Left/Right move along a tablist (mirrored in RTL), Up/Down along a menu, both wrap, Home/End
// jump. A tab opens as it gets focus; a menu item waits for Enter. Only one tab is a Tab stop.
import type { Action } from 'svelte/action';

export const arrowKeys: Action<HTMLElement> = (node) => {
	const menu = node.getAttribute('role') === 'menu';
	const items = () => [...node.querySelectorAll<HTMLElement>(menu ? '[role^="menuitem"]' : '[role="tab"]')];

	function onKeydown(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const list = items();
		let i = list.indexOf(document.activeElement as HTMLElement);
		// Focus on another button of the strip (Now Playing keeps a settings one there): from the open tab.
		if (i < 0) i = list.findIndex((t) => t.getAttribute('aria-selected') === 'true');
		if (i < 0) return;
		const rtl = !menu && getComputedStyle(node).direction === 'rtl';
		const next = menu ? 'ArrowDown' : rtl ? 'ArrowLeft' : 'ArrowRight';
		const prev = menu ? 'ArrowUp' : rtl ? 'ArrowRight' : 'ArrowLeft';
		let to: number;
		if (e.key === next) to = (i + 1) % list.length;
		else if (e.key === prev) to = (i - 1 + list.length) % list.length;
		else if (e.key === 'Home') to = 0;
		else if (e.key === 'End') to = list.length - 1;
		else return;
		e.preventDefault();
		e.stopPropagation(); // the app's own arrows (previous / next song) must not run as well
		list[to].focus();
		if (!menu) list[to].click();
	}
	node.addEventListener('keydown', onKeydown);
	// A menu that opens takes focus, on the chosen item if there is one.
	if (menu) (node.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus({ preventScroll: true });
	return { destroy: () => node.removeEventListener('keydown', onKeydown) };
};
