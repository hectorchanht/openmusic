<script lang="ts" module>
	// Where focus goes once a sheet is gone: its opener, or, when that opener sat in a sheet that has
	// closed too (menu → "Add to playlist"), the opener of that one.
	const openers = new WeakMap<Element, HTMLElement[]>();
</script>

<script lang="ts">
	// Sheet — THE one sheet / modal shell. The kit's Dialog (a native modal <dialog>) brings the
	// behaviour: focus starts inside and cannot leave, the page behind is inert, a screen reader hears a
	// dialog with a name. The look stays the app's: the dialog box itself is invisible and full-screen,
	// the child is the caller's own panel with its CSS, `transition:fly` and `use:dragClose`.
	//
	//   {#if open}<Sheet label={…} closeLabel={…} {onclose}><div class="menu" …>…</div></Sheet>{/if}
	//
	// Mount it to open it. Every way out (scrim, Escape, Android Back) calls `onclose`; the caller flips
	// its own state, and its overlays entry balances the history as before.
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import { tabbable } from 'tabbable';
	import { Dialog } from '@dawn-studio/astryx-svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { sheetStack } from '$lib/stores/sheet-stack.svelte';

	interface Props {
		/** The dialog's accessible name. */
		label: string;
		/** The scrim's accessible name. */
		closeLabel: string;
		onclose: () => void;
		role?: 'dialog' | 'alertdialog';
		z?: number;
		opacity?: number;
		/** false = only the caller's own buttons close it. */
		dismissible?: boolean;
		children: Snippet;
	}
	let { label, closeLabel, onclose, role = 'dialog', z = 80, opacity = 0.45, dismissible = true, children }: Props = $props();

	let shown = $state(true);
	let dialog: HTMLDialogElement | undefined;
	let leaving = false;

	const active = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
	const back = active && active !== document.body ? [active, ...(openers.get(active.closest('dialog') ?? active) ?? [])] : [];

	function returnFocus() {
		const now = document.activeElement;
		if (now && now !== document.body && !dialog?.contains(now)) return; // something else took it
		for (const el of back) {
			if (!el.isConnected || el.closest('[inert]')) continue;
			el.focus({ preventScroll: true });
			if (document.activeElement === el) return;
		}
	}

	// A native dialog lets Tab step out to the browser's own bar after the last control; here it wraps.
	function wrapTab(el: HTMLElement, e: KeyboardEvent) {
		const stops = tabbable(el);
		const [from, to] = e.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
		if (from && document.activeElement !== from && el.contains(document.activeElement)) return;
		e.preventDefault();
		to?.focus();
	}

	// The kit Dialog takes no role, name or listeners, so both functions set them on its element, before
	// the kit opens it.
	function setup(inner: HTMLElement) {
		const el = (dialog = inner.closest('dialog')!);
		openers.set(el, back);
		sheetStack.add(el);

		const onKeydown = (e: KeyboardEvent) => {
			if (e.key === 'Tab') {
				e.stopPropagation(); // Now Playing's own focus loop must not see it
				wrapTab(el, e);
			}
			if (e.key !== 'Escape' || e.isComposing) return;
			e.preventDefault();
			e.stopPropagation();
			if (dismissible) onclose();
		};
		const onCancel = (e: Event) => {
			if (e.target === el && !dismissible) e.preventDefault();
		};
		// While the panel flies out the page must take taps again, so the dialog stops being modal at
		// once and only stays painted until the transition ends.
		const onOutro = (e: Event) => {
			if (leaving || (e.target as Element).parentElement !== inner) return;
			leaving = true;
			sheetStack.remove(el);
			if (el.open) el.close();
			el.setAttribute('open', '');
			el.inert = true;
			returnFocus();
		};
		const onIntro = (e: Event) => {
			if (!leaving || (e.target as Element).parentElement !== inner) return;
			leaving = false;
			el.inert = false;
			el.removeAttribute('open');
			el.showModal();
			shown = true;
			sheetStack.add(el);
		};
		el.addEventListener('keydown', onKeydown);
		el.addEventListener('cancel', onCancel);
		el.addEventListener('outrostart', onOutro, true);
		el.addEventListener('introstart', onIntro, true);
		return () => {
			el.removeEventListener('keydown', onKeydown);
			el.removeEventListener('cancel', onCancel);
			el.removeEventListener('outrostart', onOutro, true);
			el.removeEventListener('introstart', onIntro, true);
		};
	}

	function describe(inner: HTMLElement) {
		const el = inner.closest('dialog')!;
		el.setAttribute('role', role);
		el.setAttribute('aria-label', label);
	}

	// The browser closed it by itself (Android Back, a second Escape). A caller that keeps it open gets
	// it back: an invisible open sheet would leave its history entry behind.
	function onOpenChange(next: boolean) {
		if (next || leaving) return;
		if (dismissible) onclose();
		setTimeout(() => {
			if (!leaving && dialog?.isConnected && !dialog.open) shown = true;
		});
	}

	onDestroy(() => {
		if (!dialog) return;
		sheetStack.remove(dialog);
		returnFocus();
	});
</script>

<Dialog bind:open={shown} {onOpenChange} class="om-sheet">
	<div class="inner" {@attach describe} {@attach (el) => untrack(() => setup(el))}>{@render children()}</div>
	<!-- After the panel, so focus starts in the panel. -->
	<ModalScrim label={closeLabel} {onclose} {z} {opacity} {dismissible} />
</Dialog>

<style>
	.inner { display: contents; }
	/* Undo the kit's box: the caller's panel is the sheet. The class is repeated to beat the kit's own
	   scoped rules whatever order the two stylesheets load in. */
	:global(dialog.om-sheet.om-sheet.om-sheet.om-sheet) {
		position: static;
		width: auto;
		max-width: none;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		box-shadow: none;
		color: inherit;
		font: inherit;
		overflow: visible;
		animation: none;
	}
	:global(dialog.om-sheet.om-sheet.om-sheet.om-sheet:modal) { position: fixed; inset: 0; width: 100%; height: 100%; }
	:global(dialog.om-sheet.om-sheet.om-sheet::backdrop) { display: none; }
	:global(.om-sheet.om-sheet > .ax-dialog__panel),
	:global(.om-sheet.om-sheet > .ax-dialog__panel > .ax-dialog__body) { display: contents; }
</style>
