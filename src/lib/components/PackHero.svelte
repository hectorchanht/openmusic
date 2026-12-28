<script lang="ts">
	// PackHero — the ONE centred header of every song-pack / chart / discography page
	// (openmusic-check-debt-2026-12-28, design-lint T2 / conv-409). Eight route files each carried
	// their own copy of this header and its styles. The page still owns its buttons (`actions`):
	// they hold page state (downloading, playing) and keep the page's own `.act` styles.
	import type { Snippet } from 'svelte';

	interface Props {
		/** The h1. Omit when the PageHeader above already carries the page title (discography). */
		title?: string;
		sub: string;
		desc?: string;
		/** The centred Play / Shuffle / Download button row. */
		actions?: Snippet;
		/** Anything under the button row, e.g. a download progress line. */
		status?: Snippet;
		/** Tighter spacing, for a hero that sits right under a titled PageHeader. */
		compact?: boolean;
	}

	let { title, sub, desc, actions, status, compact = false }: Props = $props();
</script>

<header class="hero" class:compact>
	{#if title !== undefined}<h1>{title}</h1>{/if}
	<p class="sub">{sub}</p>
	{#if desc}<p class="desc">{desc}</p>{/if}
	{#if actions}<div class="actions">{@render actions()}</div>{/if}
	{#if status}{@render status()}{/if}
</header>

<style>
	.hero { padding: 24px 16px 8px; text-align: center; }
	.hero h1 { font-size: calc(1.6rem * var(--fs-title, 1)); margin: 0; }
	.sub { color: var(--color-text-muted); font-size: 0.85rem; margin: 6px 0 0; }
	.desc { color: var(--color-text-muted); font-size: 0.8rem; margin: 4px 0 0; }
	.actions { display: flex; justify-content: center; align-items: center; gap: 16px; margin-top: 16px; }
	.hero.compact { padding: 12px 16px 4px; }
	.compact .sub { margin: 0; }
	.compact .actions { gap: 12px; margin-top: 12px; }
</style>
