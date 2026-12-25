<!-- openmusic-academy-tap-to-define — THE definition sheet (Hector 2026-11-23: "唔使查詞典"). Mounted
     once in the app layout; every tappable word opens it through the glossary store. It shows the
     same dictionary keys the Academy page shows, so the two can never disagree. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { GraduationCap } from '@lucide/svelte';
	import PointSheet from '$lib/components/PointSheet.svelte';
	import GlossaryText from '$lib/components/GlossaryText.svelte';
	import GlossaryListen from '$lib/components/GlossaryListen.svelte';
	import { academyHref, termKey } from '$lib/data/glossary';
	import { glossary } from '$lib/stores/glossary.svelte';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { getDict, t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	const id = $derived(glossary.openId);
	const name = $derived(id ? t(termKey(id, 'name')) : '');
	const english = $derived(id ? getDict('en')[termKey(id, 'name')] : '');

	function toAcademy() {
		if (!id) return;
		const href = academyHref(id);
		overlays.navigateAway(() => goto(href));
		glossary.close();
	}
</script>

<PointSheet open={id !== null} onclose={() => glossary.close()} title={name} overlayId="glossary">
	{#if id}
		{#if !name.includes(english)}<p class="en" lang="en">{english}</p>{/if}
		<p class="def"><GlossaryText own text={t(termKey(id, 'def'))} except={id} /></p>
		<div class="cue">
			<h3>{t('glossary.listenFor')}</h3>
			<p>{t(termKey(id, 'listen'))}</p>
		</div>
		<GlossaryListen {id} />
		<button type="button" class="more" onclick={toAcademy} use:tapBounce><GraduationCap size={18} aria-hidden="true" />{t('glossary.toAcademy')}</button>
	{/if}
</PointSheet>

<style>
	.en { margin: -12px 0 0; font-size: 0.875rem; color: var(--color-text-muted); }
	.def { margin: 4px 0; font-size: 1.0625rem; line-height: 1.55; max-width: 65ch; }
	.cue { margin-bottom: 8px; }
	.cue h3 { margin: 0 0 2px; font-size: 0.8125rem; font-weight: 600; color: var(--color-text-muted); }
	.cue p { margin: 0; font-size: 0.9375rem; line-height: 1.5; max-width: 65ch; }
	.more { min-height: 48px; display: flex; align-items: center; justify-content: center; gap: 8px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface-2); color: var(--color-text); font: inherit; font-size: 0.9375rem; font-weight: 600; cursor: pointer; }
	.more:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
</style>
