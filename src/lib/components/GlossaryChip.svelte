<!-- openmusic-academy-tap-to-define — one tappable music word: section labels in the lyrics, Genius
     notes on a section, the Song Beat panel. Tap = the definition sheet. It stops its own click and
     key events because it can sit inside a lyric line, which seeks when tapped. -->
<script lang="ts">
	import { termKey, type TermId } from '$lib/data/glossary';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	let { id }: { id: TermId } = $props();
</script>

<button
	type="button"
	class="chip"
	data-term={id}
	aria-haspopup="dialog"
	onclick={(e) => {
		e.stopPropagation();
		glossary.open(id);
	}}
	onkeydown={(e) => e.stopPropagation()}
	use:tapBounce>{t(termKey(id, 'name'))}</button
>

<style>
	/* 28px to the eye, 44px to the finger (::before), so a label never pushes the lyrics apart. */
	.chip { position: relative; display: inline-flex; align-items: center; max-width: 100%; min-height: 28px; padding: 3px 12px; border: 1px solid color-mix(in srgb, var(--color-primary) 45%, transparent); border-radius: 999px; background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-text); font: inherit; font-size: 0.8125rem; font-weight: 600; line-height: 1.3; text-shadow: none; cursor: pointer; }
	.chip::before { content: ''; position: absolute; inset: -8px -2px; }
	.chip:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
	@media (hover: hover) { .chip:hover { background: color-mix(in srgb, var(--color-primary) 24%, transparent); } }
</style>
