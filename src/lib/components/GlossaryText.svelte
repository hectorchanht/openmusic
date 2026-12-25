<!-- openmusic-academy-tap-to-define — running text whose music words can be tapped. The visible text
     is `text` exactly; only the words gain a dotted underline and open the definition sheet. -->
<script lang="ts">
	import { TERM_IDS, termKey, type TermId } from '$lib/data/glossary';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { splitGlossary } from '$lib/services/glossary-text';
	import { t } from '$lib/i18n';

	let { text, except, own = false }: { text: string; except?: TermId; own?: boolean } = $props();

	const names = $derived(Object.fromEntries(TERM_IDS.map((id) => [id, t(termKey(id, 'name'))])));
	const pieces = $derived(splitGlossary(text, { names, except, own }));
</script>

{#each pieces as p, i (i)}{#if p.id}{@const id = p.id}<button type="button" class="term" data-term={id} aria-haspopup="dialog" onclick={(e) => { e.stopPropagation(); glossary.open(id); }}>{p.text}</button>{:else}{p.text}{/if}{/each}

<style>
	.term { display: inline; padding: 0; margin: 0; border: none; background: none; color: inherit; font: inherit; text-align: inherit; cursor: pointer; text-decoration: underline dotted; text-decoration-color: var(--color-primary); text-decoration-thickness: 2px; text-underline-offset: 3px; }
	.term:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 3px; }
	@media (hover: hover) { .term:hover { text-decoration-style: solid; } }
</style>
