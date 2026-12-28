<script lang="ts">
	// TvShell — the 10-foot chrome around /tv: brand row on top, cast hint at the end (design-lint
	// T2: page chrome lives in a component). `tools` fills the rest of the brand row (search, phone
	// layout). Sizes use the `--u` unit the page's `.tv` root sets.
	import type { Snippet } from 'svelte';
	import { t } from '$lib/i18n';

	let { tools, children }: { tools: Snippet; children: Snippet } = $props();
</script>

<header class="tv-top">
	<h1 class="tv-brand">OpenMusic <span>{t('tv.title')}</span></h1>
	{@render tools()}
</header>

{@render children()}

<footer class="tv-foot">{t('tv.castHint')}</footer>

<style>
	.tv-top { display: flex; align-items: center; gap: calc(var(--u) * 3); }
	.tv-brand { margin: 0; font-size: calc(var(--u) * 4.4); font-weight: 800; white-space: nowrap; }
	.tv-brand span { color: var(--color-accent, #a78bfa); }
	.tv-foot { margin-top: calc(var(--u) * 5); font-size: calc(var(--u) * 2.2); opacity: 0.75; }
</style>
