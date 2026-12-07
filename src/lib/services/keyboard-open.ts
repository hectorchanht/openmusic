// openmusic-pilot-fixes-2026-11-30 #8 — Search with the on-screen keyboard up.
//
// Pilot run 4 (malik, Pixel 7): Search focuses its box on arrival, the keyboard opens, and the
// fixed mini-player + tab bar ride up on top of it — about 150px left for suggestions/results.
// While the keyboard is up the (app) layout drops that floating chrome so the list gets the room
// (Dawn: the task owns the screen); it comes back the moment the keyboard goes.
//
// "Keyboard up" = a text field has focus AND the viewport is at least KEYBOARD_MIN_PX shorter
// than its tallest height at this width. Focus alone is not enough (Android's Back closes the
// keyboard but keeps focus; desktop never has one); height alone is not either (URL-bar collapse,
// split screen).

export const KEYBOARD_MIN_PX = 150;

const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

interface FocusLike {
	tagName?: string;
	type?: string;
	isContentEditable?: boolean;
	readOnly?: boolean;
	disabled?: boolean;
}

export function isTextEntry(el: FocusLike | null | undefined): boolean {
	if (!el || el.readOnly || el.disabled) return false;
	if (el.isContentEditable) return true;
	const tag = (el.tagName ?? '').toUpperCase();
	if (tag === 'TEXTAREA') return true;
	return tag === 'INPUT' && TEXT_TYPES.has((el.type ?? '').toLowerCase());
}

export function keyboardOpen(textFocused: boolean, viewportH: number, tallestH: number): boolean {
	return textFocused && tallestH - viewportH >= KEYBOARD_MIN_PX;
}

/** Watch the keyboard; calls onChange only when the answer flips. Returns the uninstall. */
export function watchKeyboard(onChange: (open: boolean) => void): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
	const vv = window.visualViewport;
	const height = () => Math.round(vv?.height ?? window.innerHeight);
	let width = window.innerWidth;
	let tallest = height();
	let last = false;
	const check = () => {
		if (window.innerWidth !== width) {
			// rotation / resize: a new width has its own tallest height
			width = window.innerWidth;
			tallest = height();
		}
		tallest = Math.max(tallest, height());
		const open = keyboardOpen(isTextEntry(document.activeElement as FocusLike | null), height(), tallest);
		if (open !== last) {
			last = open;
			onChange(open);
		}
	};
	// focusout fires BEFORE the next element is focused; read activeElement a tick later.
	const later = () => setTimeout(check, 0);
	vv?.addEventListener('resize', check);
	window.addEventListener('resize', check);
	document.addEventListener('focusin', check);
	document.addEventListener('focusout', later);
	return () => {
		vv?.removeEventListener('resize', check);
		window.removeEventListener('resize', check);
		document.removeEventListener('focusin', check);
		document.removeEventListener('focusout', later);
	};
}
