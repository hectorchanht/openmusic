<!-- conv-685: which AI answers here. One setting for lyrics translation and the voice button, shown
     at both places. A keyed engine asks for the listener's key in place; until then Auto answers,
     and the text says so. conv-697: under the engine, the models its provider offers right now; when the
     provider gives no list, its own words say why. -->
<script lang="ts">
	import { t } from '$lib/i18n';
	import { names } from '$lib/stores/names.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { aiEngine, type ModelList } from '$lib/stores/ai-engine.svelte';
	import { AI_ENGINES, AI_ERROR_KEY, engineNeedsKey, engineOf, type AiEngineId, type AiFeature } from '$lib/config/ai-engines';
	import { ChevronDown } from '@lucide/svelte';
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
		const before = aiEngine.tag(feature);
		run();
		if (aiEngine.tag(feature) !== before) onchange?.();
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

	// The provider is asked each time the picker opens on an engine, and again after a key change or a retry.
	const lister = $derived(usable && picked.models && (!keyed || hasKey) ? picked.id : null);
	let list = $state<ModelList | null>(null);
	let asked = $state(0);
	$effect(() => {
		void asked;
		list = null;
		if (!lister) return;
		let live = true;
		void aiEngine.listModels(lister, feature).then((l) => {
			if (live) list = l;
		});
		return () => (live = false);
	});
	const jobs = $derived(
		list && !list.error
			? [
					{ job: 'chat' as const, label: t('ai.model'), ids: list.models, std: list.default ?? '' },
					...(feature === 'voice' ? [{ job: 'speech' as const, label: t('ai.speechModel'), ids: list.speech, std: list.speechDefault ?? '' }] : [])
				]
			: []
	);
	// Cloudflare ids start with '@cf/<maker>/'; the last part is the name people know.
	const short = (id: string) => (id.startsWith('@') ? (id.split('/').pop() ?? id) : id);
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
	{#if lister && !list}
		<div class="model" role="status" aria-label={t('common.loading')}>
			<span class="sk line"></span>
			<span class="sk box"></span>
		</div>
	{/if}
	{#each jobs as j (j.job)}
		{@const model = aiEngine.model(picked.id, j.job)}
		{@const gone = !!model && !j.ids.includes(model)}
		<div class="model">
			<label for="{uid}-{j.job}">{j.label}</label>
			<div class="pick">
			<select id="{uid}-{j.job}" value={model} aria-invalid={gone} onchange={(e) => { const m = e.currentTarget.value; change(() => aiEngine.chooseModel(picked.id, j.job, m)); }}>
				<option value="">{t('ai.modelDefault', { model: short(j.std) })}</option>
				{#each j.ids.filter((id) => id !== j.std) as id (id)}<option value={id}>{short(id)}</option>{/each}
				{#if gone}<option value={model}>{short(model)}</option>{/if}
			</select>
			<ChevronDown size={16} aria-hidden="true" />
			</div>
			{#if gone}<p class="err" role="alert">{t('ai.modelGone', { engine: picked.label, model: short(model) })}</p>{/if}
		</div>
	{/each}
	{#if list?.error}
		<p class="err" role="alert">{t(list.error === 'key' ? 'ai.errKey' : 'ai.modelsFailed', name)}{#if list.detail}<span class="said" dir="auto">{names.zhLock(list.detail)}</span>{/if}</p>
		<button type="button" class="remove btn-surface" onclick={() => asked++}>{t('video.retry')}</button>
	{/if}
	{#if error && usable && !(error === 'key' && list?.error === 'key')}
		<p class="err" role="alert">{t(AI_ERROR_KEY[error], name)}{#if aiEngine.details[feature]}<span class="said" dir="auto">{names.zhLock(aiEngine.details[feature])}</span>{/if}</p>
	{/if}
	<p class="note">{t('ai.shared')}</p>
</div>

<style>
	.ai-engine { width: 100%; min-width: 0; display: flex; flex-direction: column; gap: 8px; text-align: start; }
	.sublabel { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.5px; color: var(--color-text-muted); margin: 4px 0 0; }
	.note { color: var(--color-text-muted); font-size: 0.75rem; line-height: 1.4; margin: 0; }
	.note a { color: var(--color-primary); text-decoration: underline; text-underline-offset: 2px; }
	.err { color: var(--color-text); font-size: 0.8125rem; font-weight: 600; line-height: 1.4; margin: 0; }
	.said { display: block; margin-top: 2px; font-weight: 400; color: var(--color-text-muted); overflow-wrap: anywhere; }
	.model { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
	.model label { font-size: 0.8125rem; line-height: 1.4; color: var(--color-text); }
	/* 1rem text: iOS zooms the page into a smaller field. */
	.pick { position: relative; }
	.pick :global(svg) { position: absolute; inset-inline-end: 14px; top: calc(50% - 8px); pointer-events: none; color: var(--color-text-muted); }
	.model select { appearance: none; width: 100%; min-width: 0; min-height: 44px; padding: 0 12px; padding-inline-end: 38px; border-radius: 12px; border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); font-size: 1rem; text-overflow: ellipsis; cursor: pointer; }
	.model .line { width: 4.5rem; height: 0.8125rem; margin: 3px 0; }
	.model .box { height: 44px; border-radius: 12px; }
	.key { display: flex; flex-direction: column; gap: 8px; }
	.key label { font-size: 0.8125rem; line-height: 1.4; color: var(--color-text); }
	.key-row { display: flex; gap: 8px; }
	.key-row input { flex: 1; min-width: 0; min-height: 44px; padding: 0 12px; border-radius: 12px; border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); font-size: 1rem; }
	.key-row button, .remove { flex: none; min-height: 44px; padding: 0 16px; border-radius: 12px; font-size: 0.875rem; font-weight: 600; cursor: pointer; }
	.key-row button:disabled { opacity: 0.5; cursor: default; }
	.remove { align-self: flex-start; }
</style>
