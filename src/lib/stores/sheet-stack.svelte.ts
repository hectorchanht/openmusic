// sheet-stack — the sheets that are open now, last = on top. A native modal <dialog> makes the rest of
// the page inert, so what must stay usable over a sheet (a toast and its Undo) has to sit INSIDE the
// top one: `overSheets` keeps a node there and brings it home when the sheets are gone.
import type { Attachment } from 'svelte/attachments';

let open = $state.raw<HTMLElement[]>([]);

export const sheetStack = {
	get top(): HTMLElement | undefined {
		return open.at(-1);
	},
	add(el: HTMLElement) {
		open = [...open.filter((o) => o !== el), el];
	},
	remove(el: HTMLElement) {
		if (open.includes(el)) open = open.filter((o) => o !== el);
	}
};

/** Attach to the root element of a toast. Its place in the page is fixed by CSS, not by its siblings. */
export function overSheets(): Attachment<HTMLElement> {
	let home: HTMLElement | null = null;
	return (node) => {
		home ??= node.parentElement;
		const to = sheetStack.top ?? home;
		if (node.parentElement !== to) to?.appendChild(node);
	};
}
