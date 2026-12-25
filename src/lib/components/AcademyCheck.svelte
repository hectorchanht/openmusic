<!-- openmusic-academy-tap-to-define — the check: pick the word (by meaning, later by ear), then say it
     back in your own words (Feynman), then compare. Learned = right pick AND "I had it". What the
     learner types stays in this box: it is not stored or sent. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { Check, X } from '@lucide/svelte';
	import GlossaryListen from '$lib/components/GlossaryListen.svelte';
	import { termKey, type TermId } from '$lib/data/glossary';
	import { makeQuestion } from '$lib/services/glossary-quiz';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	let { ids, ondone }: { ids: TermId[]; ondone: () => void } = $props();

	const queue = untrack(() => [...ids]); // grading changes the due list; this run stays fixed
	const boxOf = (id: TermId) => glossary.record.words[id]?.box ?? 0;
	let at = $state(0);
	let q = $state.raw(untrack(() => makeQuestion(queue[0], boxOf(queue[0]))));
	let picked = $state<TermId | null>(null);
	let shown = $state(false);
	let own = $state('');
	const right = $derived(picked === q.id);
	const finished = $derived(at >= queue.length);

	function settle(hadIt: boolean) {
		glossary.grade(q.id, right && hadIt);
		at += 1;
		picked = null;
		shown = false;
		own = '';
		if (at < queue.length) q = makeQuestion(queue[at], boxOf(queue[at]));
	}
	/** The example would not play: ask the same word by its meaning instead of marking it wrong. */
	function onHeard(r: 'ok' | 'fail') {
		if (r === 'fail' && !picked) q = makeQuestion(q.id, 0);
	}
</script>

<section class="check" aria-live="polite" data-testid="academy-check">
	{#if finished}
		<p class="ask">{t('academy.finished')}</p>
		<button type="button" class="plain" onclick={ondone} use:tapBounce>{t('common.done')}</button>
	{:else}
		{#if q.kind === 'ear'}
			<h2 class="ask">{t('academy.whichPart')}</h2>
			<GlossaryListen id={q.id} blind onresult={onHeard} />
		{:else}
			<h2 class="ask">{t('academy.whichWord')}</h2>
			<p class="def">{t(termKey(q.id, 'def'))}</p>
		{/if}
		<div class="opts">
			{#each q.options as o (o)}
				<button type="button" class="opt" class:right={picked && o === q.id} class:wrong={picked === o && o !== q.id} disabled={picked !== null} onclick={() => (picked = o)} use:tapBounce>
					<span>{t(termKey(o, 'name'))}</span>
					{#if picked && o === q.id}<Check size={18} aria-hidden="true" />{:else if picked === o}<X size={18} aria-hidden="true" />{/if}
				</button>
			{/each}
		</div>
		{#if picked}
			<p class="verdict">{right ? t('academy.right') : t('academy.wrong', { term: t(termKey(q.id, 'name')) })}</p>
			<label class="teach">
				<span>{t('academy.teachBack')}</span>
				<textarea rows="2" bind:value={own}></textarea>
			</label>
			{#if !shown}
				<button type="button" class="plain" onclick={() => (shown = true)} use:tapBounce>{t('academy.compare')}</button>
			{:else}
				<p class="def">{t(termKey(q.id, 'def'))}</p>
				{#if right}
					<div class="row">
						<button type="button" class="plain" onclick={() => settle(false)} use:tapBounce>{t('academy.notYet')}</button>
						<button type="button" class="plain go" onclick={() => settle(true)} use:tapBounce>{t('academy.hadIt')}</button>
					</div>
				{:else}
					<button type="button" class="plain go" onclick={() => settle(false)} use:tapBounce>{t('academy.next')}</button>
				{/if}
			{/if}
		{/if}
	{/if}
</section>

<style>
	.check { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--color-border); border-radius: 14px; background: var(--color-surface); }
	.ask { margin: 0; font-size: 1.0625rem; font-weight: 700; line-height: 1.4; }
	.def { margin: 0; font-size: 1rem; line-height: 1.55; max-width: 65ch; }
	.opts { display: grid; gap: 8px; }
	.opt, .plain { min-height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface-2); color: var(--color-text); font: inherit; font-size: 0.9375rem; font-weight: 600; text-align: start; cursor: pointer; }
	.opt:disabled { cursor: default; }
	.opt.right { border: 2px solid var(--color-primary); background: color-mix(in srgb, var(--color-primary) 18%, transparent); }
	.opt.wrong { border: 2px dashed var(--color-danger-text); color: var(--color-danger-text); }
	.opt:focus-visible, .plain:focus-visible, textarea:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
	.verdict { margin: 0; font-weight: 700; }
	.teach { display: flex; flex-direction: column; gap: 6px; font-size: 0.9375rem; }
	textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-bg); color: var(--color-text); caret-color: var(--color-primary); font: inherit; font-size: 1rem; line-height: 1.5; resize: vertical; }
	.plain { justify-content: center; text-align: center; }
	.plain.go { background: var(--color-primary); border-color: transparent; color: var(--color-on-primary); }
	.row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
</style>
