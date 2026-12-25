<!-- Library / album status card (Hector 2026-11-23, quick-261201-canoncard). One layout for
     every "N things need attention + one action" bar — Heal all, Re-download originals — so
     the two can never drift apart again (the upgrade card regressed while Heal stayed fine).

     GOLD rules this layout encodes:
     - NARROW WIDTH → STACK, DON'T SQUEEZE: icon + title on row 1 (title clamps at 2 lines),
       the readout on its own row in small tabular figures, and the action on its OWN row,
       full width, min-height 44px. Nothing shares a row with the title, so nothing can
       squeeze it into a one-word column or sit on top of it.
     - NO STRETCH: the card's geometry is fixed by these rows; long text clamps/ellipsizes.
     - Status readable at a glance: busy = opaque muted button + spinning glyph + aria-busy,
       never a half-transparent pill laid over text.
     The action stays icon-only (Dawn-Design §8 — the word survives as aria-label + title).
     Layout gate: status-card-layout.test.ts renders this component in real Chrome at 320 and
     360px and fails if the button and title boxes intersect or the title column shrinks. -->
<svelte:options css="injected" />

<script lang="ts">
	import type { Component } from 'svelte';
	import CircleStop from '@lucide/svelte/icons/circle-stop';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import { tapBounce } from '$lib/actions/tapBounce';

	interface Props {
		/** Leading status glyph (lucide component). */
		icon: Component<{ size?: number }>;
		/** Glyph that carries the action (icon-only control, §8). */
		actionIcon: Component<{ size?: number }>;
		title: string;
		/** Secondary readout (count · size, or "n of total") — tabular figures, own row. */
		detail?: string;
		/** The action's name — aria-label + title (never visible text, §8). */
		actionLabel: string;
		/** A run is in flight: button disabled, opaque, spinner glyph, aria-busy. */
		busy?: boolean;
		disabled?: boolean;
		onaction: () => void;
		/** A run that can be cancelled: while busy the button stays live and becomes Stop. */
		onstop?: () => void;
		stopLabel?: string;
	}
	let { icon: Icon, actionIcon: ActionIcon, title, detail = '', actionLabel, busy = false, disabled = false, onaction, onstop, stopLabel }: Props = $props();
	const stoppable = $derived(busy && !!onstop);
</script>

<div class="status-card" class:busy data-status-card>
	<div class="sc-head">
		<span class="sc-icon"><Icon size={18} /></span>
		<span class="sc-title" data-sc-title>{title}</span>
	</div>
	{#if detail}<span class="sc-detail" data-sc-detail>{detail}</span>{/if}
	<button
		class="sc-btn"
		data-sc-btn
		disabled={(busy && !stoppable) || disabled}
		aria-busy={busy}
		aria-label={stoppable ? stopLabel : actionLabel}
		title={stoppable ? stopLabel : actionLabel}
		onclick={() => (stoppable ? onstop?.() : onaction())}
		use:tapBounce
	>
		{#if stoppable}<CircleStop size={18} />{:else if busy}<span class="sc-spin"><LoaderCircle size={18} /></span>{:else}<ActionIcon size={18} />{/if}
	</button>
</div>

<style>
	.status-card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		margin-bottom: 12px;
		padding: 10px 12px 12px;
		border-radius: 10px;
		background: var(--color-surface-2);
		font-variant-numeric: tabular-nums;
	}
	.sc-head { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
	.sc-icon { flex: none; display: inline-flex; padding-top: 1px; color: var(--color-danger-text); }
	.sc-title {
		flex: 1 1 auto;
		min-width: 0;
		font-size: 0.875rem;
		font-weight: 600;
		line-height: 1.3;
		color: var(--color-text);
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}
	.sc-detail {
		padding-left: 28px; /* aligns under the title, past the 18px glyph + 10px gap */
		font-size: 0.75rem;
		line-height: 1.3;
		color: var(--color-text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}
	.sc-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		width: 100%;
		min-height: 44px;
		margin-top: 4px;
		border: none;
		border-radius: 999px;
		background: var(--color-primary);
		color: var(--color-on-primary, #fff);
		cursor: pointer;
	}
	/* Disabled / in progress: OPAQUE muted fill + spinner — readable, never see-through. */
	.sc-btn:disabled {
		opacity: 1;
		background: var(--color-background-muted, var(--color-surface));
		color: var(--color-text-muted);
		cursor: default;
	}
	.sc-spin { display: inline-flex; animation: sc-spin 1s linear infinite; }
	@keyframes sc-spin { to { transform: rotate(360deg); } }
</style>
