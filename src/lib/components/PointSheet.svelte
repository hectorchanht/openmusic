<!-- quick-261224-pou35 — THE shared shell for a point-of-use settings sheet (audit batches 3 + 4;
     instance #1 is LyricsSettingsSheet, whose tokens and gestures this copies). A control lives in a
     sheet one tap from where its effect is felt: ANTIDOTE BESIDE THE SNAKE. The shell owns the scrim,
     the header, drag-to-close, the focus trap and the Back entry; the caller owns only its controls. -->
<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { fly } from 'svelte/transition';
	import { X } from '@lucide/svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';

	let {
		open,
		onclose,
		title,
		overlayId,
		children
	}: {
		open: boolean;
		onclose: () => void;
		title: string;
		/** Distinct per sheet: Back pops exactly this sheet, never Now Playing underneath it. */
		overlayId: string;
		children: Snippet;
	} = $props();

	// The one dismiss path (overlays.svelte.ts): UI closes flip `open`; this cleanup pops history.
	$effect(() => {
		if (!open) return;
		const id = untrack(() => overlayId);
		untrack(() => overlays.open(id, () => onclose()));
		return () => untrack(() => overlays.dismiss(id));
	});
</script>

{#if open}
	<ModalScrim label={t('menu.close')} {onclose} z={90} />
	<div
		class="sheet"
		role="dialog"
		aria-modal="true"
		aria-label={title}
		data-point-sheet={overlayId}
		transition:fly={{ y: 240, duration: 200 }}
		use:dragClose={{ onclose }}
		use:focusTrap
	>
		<div class="sheet-head">
			<span>{title}</span>
			<button type="button" class="x" aria-label={t('menu.close')} onclick={onclose} use:tapBounce><X size={18} /></button>
		</div>
		{@render children()}
	</div>
{/if}

<style>
	.sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 91; max-height: 86dvh; overflow-y: auto; background: var(--color-bg); color: var(--color-text); border-radius: var(--radius-sheet) var(--radius-sheet) 0 0; box-shadow: var(--ui-sheet-shadow); padding: 10px 14px calc(14px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 8px; }
	/* A scrolling flex column: children keep their geometry, the column scrolls (quick-261120-segfix). */
	.sheet > :global(*) { flex: none; }
	/* A picker keeps its own width instead of stretching across the column. */
	.sheet > :global(.seg) { align-self: flex-start; }
	@media (min-width: 640px) { .sheet { left: 50%; right: auto; width: min(560px, calc(100vw - 32px)); transform: translateX(-50%); border-radius: var(--radius-sheet); bottom: 16px; } }
	.sheet-head { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 0.95rem; min-height: 44px; }
	.x { margin-inline-start: auto; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border: none; border-radius: 50%; background: var(--color-surface); color: var(--color-text); cursor: pointer; }
</style>
