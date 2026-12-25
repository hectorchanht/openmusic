<!-- openmusic-academy-tap-to-define — one word's lesson: meaning, how to hear it, hear it, check it. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import GlossaryText from '$lib/components/GlossaryText.svelte';
	import GlossaryListen from '$lib/components/GlossaryListen.svelte';
	import AcademyCheck from '$lib/components/AcademyCheck.svelte';
	import { isTermId, termKey } from '$lib/data/glossary';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { getDict, t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	const id = $derived(isTermId(page.params.term) ? page.params.term : null);
	const name = $derived(id ? t(termKey(id, 'name')) : '');
	const english = $derived(id ? getDict('en')[termKey(id, 'name')] : '');
	let checking = $state(false);

	onMount(() => settings.load());
	$effect(() => {
		if (id) {
			glossary.met(id); // opening the lesson meets the word, the same as tapping it
			checking = false;
		} else void goto('/academy', { replaceState: true });
	});
</script>

<svelte:head><title>{name} · {t('academy.title')}</title></svelte:head>

{#if id}
	<PageHeader title={name} subtitle={name.includes(english) ? undefined : english} backLabel={t('academy.title')} onback={() => goto('/academy')} />
	<article class="lesson">
		<p class="def"><GlossaryText own text={t(termKey(id, 'def'))} except={id} /></p>
		<h2>{t('glossary.listenFor')}</h2>
		<p>{t(termKey(id, 'listen'))}</p>
		<div class="act"><GlossaryListen {id} /></div>
		{#key id}
			{#if checking}
				<AcademyCheck ids={[id]} ondone={() => (checking = false)} />
			{:else}
				<button type="button" class="start" onclick={() => (checking = true)} use:tapBounce>{t('academy.check')}</button>
			{/if}
		{/key}
	</article>
{/if}

<style>
	.lesson { max-width: 720px; padding-bottom: 32px; }
	.def { margin: 0 0 24px; font-size: 1.25rem; line-height: 1.5; max-width: 60ch; }
	h2 { margin: 0 0 4px; font-size: 1rem; }
	.lesson > p:not(.def) { margin: 0; line-height: 1.55; max-width: 65ch; }
	.act { margin: 20px 0 12px; }
	.start { width: 100%; min-height: 48px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface-2); color: var(--color-text); font: inherit; font-weight: 600; cursor: pointer; }
	.start:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
</style>
