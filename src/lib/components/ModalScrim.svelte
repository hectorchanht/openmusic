<script lang="ts">
	// ModalScrim — THE one modal/sheet scrim (quick-261214-scrim, Hector 2026-12-14:
	// "the model or sheet component have to over shadow click outside of it to close it
	// instead of penetrate the click to elements behind"). Every sheet/menu/picker/
	// confirm in the app renders THIS instead of a hand-rolled <button class="scrim">.
	//
	// Swallow contract:
	//  - Full-viewport, pointer-events:auto, above nav/nowbar — the outside tap's hit
	//    target is always the scrim, never a song row / like / nav behind it.
	//  - pointerdown/up/click/touch all stopPropagation + preventDefault, so no
	//    ancestor handler and no scroll gesture leaks through.
	//  - Close fires on click (after pointerup), NOT pointerdown: closing on
	//    pointerdown would unmount the scrim mid-gesture and the following
	//    pointerup/click would land on whatever is behind — the classic ghost-click
	//    penetration. After close, a one-shot capture-phase click swallower eats any
	//    synthetic/ghost click for 120ms as belt-and-braces.
	//  - Confirm dialogs: onclose IS the cancel path — outside tap can never confirm.
	//  - dismissible=false (SyncReview): tap is swallowed, nothing closes.
	// Escape / Android Back stay with the overlays stack + each host's existing
	// wiring; this primitive owns only the pointer contract.
	interface Props {
		label: string;
		onclose: () => void;
		z?: number;
		opacity?: number;
		dismissible?: boolean;
	}
	let { label, onclose, z = 80, opacity = 0.45, dismissible = true }: Props = $props();

	function swallow(e: Event) {
		// NOTE: no preventDefault on touchstart — that would suppress the
		// compatibility click this close rides on. Pointer events carry the tap.
		if (e.type !== 'touchstart' && e.type !== 'touchend') e.preventDefault();
		e.stopPropagation();
	}
	function ghostGuard() {
		const eat = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
		};
		addEventListener('click', eat, { capture: true, once: true });
		setTimeout(() => removeEventListener('click', eat, { capture: true }), 400);
	}
	function handleClick(e: MouseEvent) {
		swallow(e);
		if (!dismissible) return;
		ghostGuard();
		onclose();
	}
</script>

<button
	type="button"
	class="modal-scrim"
	tabindex="-1"
	style:z-index={z}
	style:background="rgba(0,0,0,{opacity})"
	aria-label={label}
	onpointerdown={swallow}
	onpointerup={swallow}
	ontouchstart={swallow}
	ontouchend={swallow}
	onclick={handleClick}
></button>

<style>
	.modal-scrim {
		position: fixed;
		inset: 0;
		border: none;
		padding: 0;
		margin: 0;
		cursor: pointer;
		pointer-events: auto;
		touch-action: none;
		-webkit-tap-highlight-color: transparent;
	}
</style>
