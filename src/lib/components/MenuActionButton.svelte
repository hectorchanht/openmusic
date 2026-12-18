<!-- quick-261021-menu8 (user): shared menu action button — every tappable action in
     pickers/sheets uses this, so buttons LOOK like buttons (not subtle text). Single
     source of truth for the "this is clickable" affordance. -->
<script lang="ts">
	import type { Component } from 'svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import BusyIcon from './BusyIcon.svelte';

	interface Props {
		/** Lucide icon component. */
		icon?: Component;
		/** Click handler. */
		onclick?: (e: MouseEvent) => void;
		/** Disabled state. */
		disabled?: boolean;
		/** design-lint T28 (conv-558): the tap's async work is pending — the button is disabled,
		    aria-busy, its icon swaps for the in-place spinner (label kept, full colour) and the
		    indeterminate bar runs along its bottom edge (it is a full-width button). */
		busy?: boolean;
		/** Additional class. */
		class?: string;
		/** Workstream H batch 5 (Dawn-Design §8): accessible name for icon-only use —
		    when set with an icon and no children, the button renders the glyph alone. */
		label?: string;
		/** Button children (label). */
		children?: import('svelte').Snippet;
	}

	let { icon: Icon, onclick, disabled = false, busy = false, class: klass = '', label, children }: Props = $props();
</script>

<button
	class="menu-action-btn {klass}"
	class:icon-only={label && !children}
	disabled={disabled || busy}
	aria-disabled={disabled || busy}
	aria-busy={busy || undefined}
	aria-label={label}
	title={label}
	{onclick}
	use:tapBounce
>
	{#if Icon || busy}<BusyIcon icon={Icon} {busy} size={18} />{/if}
	{#if children}<span class="label">{@render children?.()}</span>{/if}
	{#if busy}<span class="busy-bar motion-always" aria-hidden="true"></span>{/if}
</button>

<style>
	.menu-action-btn {
		position: relative;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		padding: 14px 16px;
		background: rgba(255, 255, 255, 0.06);
		border: 1px solid rgba(255, 255, 255, 0.12);
		border-radius: 12px;
		color: var(--color-text);
		font-size: 0.9375rem;
		font-weight: 500;
		cursor: pointer;
		text-align: start;
		transition: background 0.15s, border-color 0.15s;
	}
	.menu-action-btn:active {
		background: rgba(255, 255, 255, 0.12);
		border-color: rgba(255, 255, 255, 0.24);
	}
	.menu-action-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	/* T28: a busy button keeps its full colour — the spinner, not a grey-out, says "working". */
	.menu-action-btn[aria-busy='true'] {
		opacity: 1;
		cursor: progress;
	}
	.menu-action-btn .label {
		flex: 1;
	}
	.menu-action-btn.icon-only {
		justify-content: center;
	}
</style>
