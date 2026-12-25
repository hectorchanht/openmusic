<!-- openmusic-academy-tap-to-define — the Music Academy: the check, the words you have tapped, and
     every word. All text comes from the glossary's dictionary keys, the ones the sheet shows. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { ChevronRight, CircleDashed, CircleCheck, AlarmClock } from '@lucide/svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import AcademyCheck from '$lib/components/AcademyCheck.svelte';
	import { GLOSSARY, academyHref, termKey, type TermId } from '$lib/data/glossary';
	import { checkList, wordStatus, type LearnedWord, type WordStatus } from '$lib/services/glossary-learn';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { t, type TranslationKey } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	let now = $state(Date.now());
	let checking = $state(false);
	onMount(() => {
		settings.load();
		glossary.load();
	});

	const words = $derived(
		(Object.entries(glossary.record.words) as [TermId, LearnedWord][])
			.sort(([, a], [, b]) => b.metAt - a.metAt)
			.map(([id, w]) => ({ id, status: wordStatus(w, now) }))
	);
	const ready = $derived(checkList(glossary.record, now));
	const LABEL: Record<WordStatus, TranslationKey> = { met: 'academy.statusMet', due: 'academy.statusDue', learned: 'academy.statusLearned' };
</script>

<svelte:head><title>{t('academy.title')} · OpenMusic</title></svelte:head>

<PageHeader title={t('academy.title')} />

<div class="academy">
	<p class="lead">{t('academy.desc')}</p>

	<section data-testid="academy-learned">
		<h2>{t('academy.learnedTitle')}</h2>
		{#if words.length}
			<ul>
				{#each words as w (w.id)}
					<li>
						<a href={academyHref(w.id)}>
							<span class="name">{t(termKey(w.id, 'name'))}</span>
							<span class="pill {w.status}">{#if w.status === 'learned'}<CircleCheck size={14} aria-hidden="true" />{:else if w.status === 'due'}<AlarmClock size={14} aria-hidden="true" />{:else}<CircleDashed size={14} aria-hidden="true" />{/if}{t(LABEL[w.status])}</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="empty">{t('academy.learnedEmpty')}</p>
		{/if}
		{#if checking}
			<AcademyCheck ids={ready} ondone={() => { checking = false; now = Date.now(); }} />
		{:else if ready.length}
			<button type="button" class="start" onclick={() => (checking = true)} use:tapBounce>
				<span class="big">{t('academy.check')}</span>
				<span class="small">{t('academy.checkDesc', { count: ready.length })}</span>
			</button>
		{/if}
	</section>

	<section>
		<h2>{t('academy.allWords')}</h2>
		<ul>
			{#each GLOSSARY as g (g.id)}
				<li>
					<a href={academyHref(g.id)}>
						<span class="txt"><span class="name">{t(termKey(g.id, 'name'))}</span><span class="def">{t(termKey(g.id, 'def'))}</span></span>
						<ChevronRight size={18} class="chev dir-flip" aria-hidden="true" />
					</a>
				</li>
			{/each}
		</ul>
	</section>
</div>

<style>
	.academy { max-width: 720px; padding-bottom: 32px; }
	.lead { margin: 0 0 24px; font-size: 1rem; line-height: 1.5; color: var(--color-text-muted); }
	section { margin-bottom: 32px; }
	h2 { margin: 0 0 8px; font-size: 1.125rem; }
	ul { list-style: none; margin: 0; padding: 0; }
	li + li { border-top: 1px solid var(--color-border); }
	li a { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; padding: 10px 0; color: var(--color-text); text-decoration: none; }
	li a:focus-visible, .start:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 6px; }
	li a :global(.chev) { flex: none; color: var(--color-text-muted); }
	.txt { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
	.name { font-weight: 700; }
	.def { font-size: 0.875rem; line-height: 1.45; color: var(--color-text-muted); }
	.empty { margin: 0; line-height: 1.5; color: var(--color-text-muted); }
	/* Each state its own hue AND its own edge and icon, never one grey pill for all. */
	.pill { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; }
	.pill.met { border: 1px dashed var(--color-text-muted); }
	.pill.due { border: 1px solid #d98a1f; background: color-mix(in srgb, #d98a1f 22%, transparent); }
	.pill.learned { border: 1px solid var(--color-primary); background: var(--color-primary); color: var(--color-on-primary); }
	.start { width: 100%; min-height: 56px; margin-top: 12px; padding: 10px 16px; display: flex; flex-direction: column; align-items: center; gap: 2px; border: none; border-radius: 12px; background: var(--color-primary); color: var(--color-on-primary); font: inherit; cursor: pointer; }
	.big { font-weight: 700; }
	.small { font-size: 0.8125rem; }
	section :global(.check) { margin-top: 12px; }
</style>
