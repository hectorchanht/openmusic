<!-- quick-261224-pou35 (audit batch 4, rows B1 + B2) — THE quality ladder control. Streaming quality
     mounts it behind the Now Playing quality tag; download quality mounts it in the "Download from…"
     sheet. One ladder, two store fields, no copy in Settings. -->
<script lang="ts">
	import SettingPicker from '$lib/components/SettingPicker.svelte';
	import { settings, type DefaultQuality } from '$lib/stores/settings.svelte';
	import { t } from '$lib/i18n';

	let {
		field,
		onpicked
	}: {
		field: 'defaultQuality' | 'downloadQuality';
		/** Runs after the new tier is saved, only when it really changed. */
		onpicked?: () => void;
	} = $props();

	// Quality tokens (320k/128k) are literal; Auto/Lossless are chrome.
	const options = $derived<{ v: DefaultQuality; label: string }[]>([
		{ v: 'auto', label: t('settings.optAuto') },
		{ v: 'lossless', label: t('settings.optLossless') },
		{ v: '320', label: '320k' },
		{ v: '128', label: '128k' }
	]);
	const label = $derived(field === 'defaultQuality' ? t('settings.defaultQuality') : t('settings.downloadQuality'));
	function pick(v: DefaultQuality) {
		if (settings[field] === v) return;
		settings[field] = v;
		settings.save();
		onpicked?.();
	}
</script>

<div class="qp" data-pou={field}>
	<SettingPicker {label} {options} value={settings[field]} onpick={pick} />
</div>

<style>
	.qp { display: flex; min-width: 0; }
</style>
