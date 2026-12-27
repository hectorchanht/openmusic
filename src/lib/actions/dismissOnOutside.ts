// dismissOnOutside — THE one light-dismiss handler for popups that leave the page usable: the video
// quality menu, a settings hint (canon conv-679, design-lint T41). Sheets and dialogs that cover the
// page use ModalScrim instead.
//
// Put it on the element holding BOTH the trigger and the popup, so a press on the trigger counts as
// inside and stays the trigger's own toggle. Pass the close function while open, null while closed.
//
//  - Closes on a press that STARTS and ENDS outside. A scroll (pointercancel) or a drag across the
//    edge leaves the popup open. The press itself still reaches what is under it, as in a native menu.
//  - Escape closes the popup only: it stops there, or the app's Escape would also dismiss the layer
//    below (Now Playing). Focus inside the popup goes back to the trigger.
//  - Listens in the capture phase: the player's gesture handlers may stop an event before it bubbles.
import type { Action } from 'svelte/action';

export const dismissOnOutside: Action<HTMLElement, (() => void) | null> = (node, initial) => {
	let close: (() => void) | null = null;
	let pressId: number | null = null;

	const isOutside = (t: EventTarget | null) => !(t instanceof Node && node.contains(t));

	const down = (e: PointerEvent) => {
		pressId = isOutside(e.target) ? e.pointerId : null;
	};
	const up = (e: PointerEvent) => {
		if (e.pointerId !== pressId) return;
		pressId = null;
		// A touch (or a captured pointer) reports its START element here: ask what is under it now.
		const captured = e.pointerType === 'touch' || (e.target instanceof Element && e.target.hasPointerCapture?.(e.pointerId));
		const end = (captured && document.elementFromPoint(e.clientX, e.clientY)) || e.target;
		if (isOutside(end)) close?.();
	};
	const cancel = () => {
		pressId = null;
	};
	const key = (e: KeyboardEvent) => {
		if (e.key !== 'Escape' || !close) return;
		e.preventDefault();
		e.stopPropagation();
		if (node.contains(document.activeElement)) node.querySelector<HTMLElement>('[aria-expanded]')?.focus();
		close();
	};

	function set(next: (() => void) | null) {
		if (!!next !== !!close) {
			const op = next ? 'addEventListener' : 'removeEventListener';
			document[op]('pointerdown', down as EventListener, true);
			document[op]('pointerup', up as EventListener, true);
			document[op]('pointercancel', cancel, true);
			document[op]('keydown', key as EventListener, true);
			pressId = null;
		}
		close = next;
	}
	set(initial);

	return { update: set, destroy: () => set(null) };
};
