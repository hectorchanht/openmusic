<!-- design-lint T28 (conv-558, Dawn-App-Playbook §E "Slow buttons show a spinner"): the ONE
     in-place spinner for a button whose tap starts async work. While `busy`, the button's own
     icon is swapped for a spinning ring of the SAME size (so the button never changes shape);
     otherwise the icon renders as-is. The caller still owns `disabled` + `aria-busy` on the
     <button> itself (a greyed button alone is never enough — the spinner is what says
     "working"). `.motion-always`: this spinner MEANS something, so it keeps turning under the
     app's reduce-motion setting (quick-260809-mvz convention). -->
<script lang="ts">
	import type { Component } from 'svelte';
	import { LoaderCircle } from '@lucide/svelte';

	// `icon`: any Lucide icon, or MenuActionButton's plain `Component` (their prop types differ).
	let {
		busy = false,
		icon: Icon,
		size = 18,
		strokeWidth
	}: { busy?: boolean; icon?: Component<any>; size?: number; strokeWidth?: number } = $props();
</script>

{#if busy}
	<span class="busy-icon motion-always" data-busy-icon aria-hidden="true" style:width="{size}px" style:height="{size}px"><LoaderCircle {size} /></span>
{:else if Icon}
	<Icon {size} {strokeWidth} />
{/if}

<style>
	.busy-icon {
		display: inline-flex;
		flex: none;
		animation: busy-spin 0.8s linear infinite;
	}
	@keyframes busy-spin { to { transform: rotate(360deg); } }
</style>
