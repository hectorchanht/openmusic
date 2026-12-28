// float — THE one way a popup is placed next to its trigger (canon conv-696, design-lint T42): the
// key-tip bubbles, a settings hint, the video quality menu. Floating UI picks the spot: `offset`
// leaves the gap, `flip` changes side when there is no room, `shift` slides it back inside the view.
//
// Put it on the popup. It writes `left` / `top` only: the popup's CSS sets `position: absolute`,
// `left: 0; top: 0` and `width: max-content`, and never pins an edge to the trigger. When and how
// the popup shows stays with the component; closing on an outside press is dismissOnOutside.
//
// The position is kept fresh (scroll, resize, rotation) only while the popup can be seen: while
// `open` is true, or while the trigger is hovered or focused, which is how the CSS-revealed ones show.
import type { Action } from 'svelte/action';
import { autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/dom';

export interface FloatOptions {
	/** Where the trigger is: the popup's parent element, or the element just before the popup. */
	anchor: 'parent' | 'previous';
	placement: Placement;
	/** Gap to the trigger, in px. */
	gap: number;
	/** Least distance to the edge of the view, in px. */
	margin?: number;
	open?: boolean;
}

export const float: Action<HTMLElement, FloatOptions> = (node, initial) => {
	let opts = initial;
	const anchor = opts.anchor === 'parent' ? node.parentElement : node.previousElementSibling;
	if (!anchor) return;
	let hovered = false;
	let focused = false;
	let stop: (() => void) | null = null;

	const place = async () => {
		const { placement, gap, margin: padding = 8 } = opts;
		const { x, y } = await computePosition(anchor, node, { placement, middleware: [offset(gap), flip({ padding }), shift({ padding })] });
		node.style.left = `${Math.round(x)}px`;
		node.style.top = `${Math.round(y)}px`;
	};
	const sync = () => {
		const shown = opts.open || hovered || focused;
		if (shown && !stop) stop = autoUpdate(anchor, node, place);
		else if (!shown && stop) {
			stop();
			stop = null;
		}
	};
	const watch: [string, () => void][] = [
		['pointerenter', () => (hovered = true)],
		['pointerleave', () => (hovered = false)],
		['focus', () => (focused = true)],
		['blur', () => (focused = false)]
	];
	const listeners = watch.map(([type, set]) => [type, () => (set(), sync())] as const);
	for (const [type, fn] of listeners) anchor.addEventListener(type, fn);
	sync();

	return {
		update(next) {
			opts = next;
			if (stop) void place();
			sync();
		},
		destroy() {
			for (const [type, fn] of listeners) anchor.removeEventListener(type, fn);
			stop?.();
		}
	};
};
