// openmusic-pilot-fixes-2026-11-30 #5 — "the first tap after a screen change is ignored".
//
// Pilot run 4 (malik, Pixel 7): Back from the player, then tap Settings at once → nothing; the
// second tap works. Cause: Svelte keeps a LEAVING element in the DOM for its whole outro, still
// hit-testable. NowPlaying's `.np` is `position:fixed; inset:0; z-index:50` with a 320ms
// `transition:fly`, so for 320ms after Back the invisible-ish sheet sits over the tab bar and eats
// the tap. Every bottom sheet does the same for 200ms with its `.scrim`.
//
// Fix, once for the whole app: Svelte dispatches a (non-bubbling) `outrostart` CustomEvent on the
// leaving node. A CAPTURE listener on the document sees it for every transition, and makes the
// node — plus any `.scrim`/`.backdrop` sibling leaving with it — `inert` and `pointer-events:none`,
// so taps fall through to what is already on screen underneath. If the same node is brought back
// mid-outro (Svelte reverses the transition: `introstart`), the release is undone.

const MARK = 'omLeaving';
const SCRIM = /(^|\s)(scrim|backdrop)(\s|$)/;

interface ReleasableEl {
	setAttribute(n: string, v: string): void;
	removeAttribute(n: string): void;
	style: { pointerEvents: string };
	dataset: Record<string, string | undefined>;
	className?: unknown;
	parentElement?: { children: ArrayLike<unknown> } | null;
}

function isEl(v: unknown): v is ReleasableEl {
	return !!v && typeof (v as ReleasableEl).setAttribute === 'function' && !!(v as ReleasableEl).style && !!(v as ReleasableEl).dataset;
}

function scrimSiblings(el: ReleasableEl): ReleasableEl[] {
	const kids = el.parentElement?.children;
	if (!kids) return [];
	const out: ReleasableEl[] = [];
	for (let i = 0; i < kids.length; i++) {
		const k = kids[i];
		if (k !== el && isEl(k) && typeof k.className === 'string' && SCRIM.test(k.className)) out.push(k);
	}
	return out;
}

/** Make a leaving node (and its scrim) stop catching taps. */
export function releaseLeaving(target: unknown): void {
	if (!isEl(target)) return;
	for (const el of [target, ...scrimSiblings(target)]) {
		if (el.dataset[MARK]) continue;
		el.dataset[MARK] = '1';
		el.setAttribute('inert', '');
		el.style.pointerEvents = 'none';
	}
}

/** Undo releaseLeaving when the same node is brought back mid-outro. */
export function restoreEntering(target: unknown): void {
	if (!isEl(target)) return;
	for (const el of [target, ...scrimSiblings(target)]) {
		if (!el.dataset[MARK]) continue;
		delete el.dataset[MARK];
		el.removeAttribute('inert');
		el.style.pointerEvents = '';
	}
}

interface EventTargetLike {
	addEventListener(t: string, fn: (e: { target: unknown }) => void, capture: boolean): void;
	removeEventListener(t: string, fn: (e: { target: unknown }) => void, capture: boolean): void;
}

/** Install the app-wide capture listeners; returns the uninstall. */
export function installOutroRelease(
	root: EventTargetLike | undefined = typeof document !== 'undefined' ? (document as unknown as EventTargetLike) : undefined
): () => void {
	if (!root) return () => {};
	const out = (e: { target: unknown }) => releaseLeaving(e.target);
	const into = (e: { target: unknown }) => restoreEntering(e.target);
	root.addEventListener('outrostart', out, true);
	root.addEventListener('introstart', into, true);
	return () => {
		root.removeEventListener('outrostart', out, true);
		root.removeEventListener('introstart', into, true);
	};
}
