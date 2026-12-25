<!-- quick-261224-pou35 (B1) — streaming quality, opened by tapping the Now Playing quality tag. -->
<script lang="ts">
	import PointSheet from '$lib/components/PointSheet.svelte';
	import QualityPicker from '$lib/components/QualityPicker.svelte';
	import { t } from '$lib/i18n';

	let { open, onclose }: { open: boolean; onclose: () => void } = $props();
</script>

<PointSheet {open} {onclose} title={t('settings.defaultQuality')} overlayId="stream-quality">
	<QualityPicker field="defaultQuality" />
	<p class="hint">{t('quality.appliesNext')} {t('settings.defaultQualityNote')}</p>
</PointSheet>

<style>
	.hint { color: var(--color-text-muted); font-size: 0.8125rem; line-height: 1.5; margin: 0; }
</style>
