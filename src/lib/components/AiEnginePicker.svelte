<!-- conv-685: which AI answers here. One setting for lyrics translation and the voice button, shown
     at both places. A keyed engine asks for the listener's key in place; until then Auto answers,
     and the text says so. -->
<script lang="ts">
	import { t } from '$lib/i18n';
	import { settings } from '$lib/stores/settings.svelte';
	import { aiEngine } from '$lib/stores/ai-engine.svelte';
	import { AI_ENGINES, engineNeedsKey, engineOf, type AiEngineId, type AiFeature } from '$lib/config/ai-engines';
	import SettingPicker from '$lib/components/SettingPicker.svelte';

	let {
		feature,
		onchange
	}: {
		feature: AiFeature;
		/** The answering engine changed (a pick, or a key saved or removed). */
		onchange?: () => void;
	} = $props();

	const uid = $props.id();
	const options = $derived(
		AI_ENGINES.filter((e) => e.features.includes(feature)).map((e) => ({ v: e.id, label: e.label || t('settings.optAuto') }))
	);
	const picked = $derived(engineOf(settings.aiEngine) ?? AI_ENGINES[0]);
	const usable = $derived(picked.features.includes(feature));
	const keyed = $derived(usable && engineNeedsKey(picked.id));
	const hasKey = $derived(aiEngine.hasKey(picked.id));
	const error = $derived(aiEngine.errors[feature]);
	const name = $derived({ engine: picked.label });

	let draft = $state('');
	let badKey = $state(false);

	function change(run: () => void) {
		const before = aiEngine.active(feature);
		run();
		if (aiEngine.active(feature) !== before) onchange?.();
	}
	function pickEngine(id: AiEngineId) {
		draft = '';
		badKey = false;
		change(() => aiEngine.choose(id));
	}
	function saveKey(e: SubmitEvent) {
		e.preventDefault();
		change(() => (badKey = !aiEngine.setKey(picked.id, draft)));
		if (!badKey) draft = '';
	}
</script>

<div class="ai-engine">
	<p class="sublabel">{t('ai.engine')}</p>
	<SettingPicker label={t('ai.engine')} {options} value={usable ? picked.id : 'auto'} onpick={pickEngine} />
	{#if !usable}
		<p class="note">{t('ai.translateOnly', name)}</p>
	{/if}
	{#if keyed && !hasKey}
		<form class="key" onsubmit={saveKey}>
			<label for="{uid}-key">{t('ai.needKey', name)}</label>
			<div class="key-row">
				<input id="{uid}-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder={t('ai.keyLabel', name)} aria-invalid={badKey} bind:value={draft} />
				<button type="submit" class="btn-primary" disabled={!draft.trim()}>{t('ai.keySave')}</button>
			</div>
			{#if badKey}<p class="err" role="alert">{t('ai.errKey', name)}</p>{/if}
			<p class="note">{t('ai.keyNote', name)} <a href={picked.keyUrl} target="_blank" rel="noopener noreferrer">{t('ai.keyGet')}</a></p>
		</form>
	{:else if keyed}
		<button type="button" class="remove btn-surface" onclick={() => change(() => aiEngine.removeKey(picked.id))}>{t('ai.keyRemove', name)}</button>
	{/if}
	{#if error && usable}
		<p class="err" role="alert">{t(error === 'key' ? 'ai.errKey' : error === 'limit' ? 'ai.errLimit' : 'ai.errFailed', name)}</p>
	{/if}
	<p class="note">{t('ai.shared')}</p>
</div>

<style>
	.ai-engine { width: 100%; min-width: 0; display: flex; flex-direction: column; gap: 8px; text-align: start; }
	.sublabel { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.5px; color: var(--color-text-muted); margin: 4px 0 0; }
	.note { color: var(--color-text-muted); font-size: 0.75rem; line-height: 1.4; margin: 0; }
	.note a { color: var(--color-primary); text-decoration: underline; text-underline-offset: 2px; }
	.err { color: var(--color-text); font-size: 0.8125rem; font-weight: 600; line-height: 1.4; margin: 0; }
	.key { display: flex; flex-direction: column; gap: 8px; }
	.key label { font-size: 0.8125rem; line-height: 1.4; color: var(--color-text); }
	.key-row { display: flex; gap: 8px; }
	.key-row input { flex: 1; min-width: 0; min-height: 44px; padding: 0 12px; border-radius: 12px; border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); font-size: 1rem; }
	.key-row button, .remove { flex: none; min-height: 44px; padding: 0 16px; border-radius: 12px; font-size: 0.875rem; font-weight: 600; cursor: pointer; }
	.key-row button:disabled { opacity: 0.5; cursor: default; }
	.remove { align-self: flex-start; }
</style>
