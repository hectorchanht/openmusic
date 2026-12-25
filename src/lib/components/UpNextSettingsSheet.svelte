<!-- quick-261224-pou35 (audit batch 3, rows B6 + B7) — THE home for what a tap does to Up Next and
     where each list's Up Next comes from. Opened by the sliders button at the Up Next action corner
     (NowPlaying .upn-set). Moved from Settings → Playback: same store fields, same save(), no copy
     left there. Shuffle / Clear queue (row G6) stay in the track menu by the ii6 / GLN-5 decision. -->
<script lang="ts">
	import { History, ListMusic, Radio } from '@lucide/svelte';
	import PointSheet from '$lib/components/PointSheet.svelte';
	import SettingPicker from '$lib/components/SettingPicker.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { PACK_CONTEXTS } from '$lib/config/defaults';
	import type { UpnextMode, TapUpnextMode, UpnextSettingKey } from '$lib/config/defaults';
	import { t, type TranslationKey } from '$lib/i18n';

	let { open, onclose }: { open: boolean; onclose: () => void } = $props();

	const upnextContexts: { ctx: UpnextSettingKey; key: TranslationKey }[] = [
		{ ctx: 'liked', key: 'library.liked' },
		{ ctx: 'search', key: 'settings.ctxSearch' },
		{ ctx: 'downloads', key: 'library.downloads' },
		{ ctx: 'playlist', key: 'library.playlists' },
		{ ctx: 'album', key: 'settings.ctxAlbum' },
		{ ctx: 'artist', key: 'settings.ctxArtist' },
		{ ctx: 'home-discovery', key: 'settings.ctxHomeDiscovery' },
		{ ctx: 'history', key: 'history.heading' },
		// quick-261024-sets4: ONE row for every country pack — the 'pack' family key.
		{ ctx: 'pack', key: 'settings.ctxPack' },
		{ ctx: 'songs-of-year', key: 'home.songsOfYear' }
	];
	function setUpnext(ctx: UpnextSettingKey, v: UpnextMode) {
		if (ctx === 'pack') {
			// quick-261024-sets4: writing the family key clears any per-pack leftovers, so the
			// one pack value truly governs every country pack from this tap on.
			const next = { ...settings.upnextPerContext };
			for (const p of PACK_CONTEXTS) delete next[p];
			next.pack = v;
			settings.upnextPerContext = next;
		} else {
			settings.upnextPerContext = { ...settings.upnextPerContext, [ctx]: v };
		}
		settings.save();
	}
	function setTapUpnext(v: TapUpnextMode) {
		settings.tapUpnext = v;
		settings.save();
	}
	// $derived so a live app-language change relabels them.
	const tapOptions = $derived([
		{ v: 'preserve' as TapUpnextMode, label: t('settings.tapPreserve'), icon: History },
		{ v: 'generate' as TapUpnextMode, label: t('settings.tapGenerate'), icon: Radio }
	]);
	const upnextOptions = $derived([
		{ v: 'same-list' as UpnextMode, label: t('settings.upnextSameList'), icon: ListMusic },
		{ v: 'generated' as UpnextMode, label: t('settings.upnextGenerated'), icon: Radio }
	]);
</script>

<PointSheet {open} {onclose} title={t('upnextSettings.title')} overlayId="upnext-settings">
	<h3 class="grp">{t('settings.tapUpnext')}</h3>
	<SettingPicker label={t('settings.tapUpnext')} options={tapOptions} value={settings.tapUpnext} onpick={setTapUpnext} />
	<p class="hint">{t('settings.tapUpnextDesc')}</p>

	<h3 class="grp">{t('settings.upnextSourcing')}</h3>
	<p class="hint">{t('settings.upnextSourcingDesc')}</p>
	<!-- The legend for the icon-only rows below. -->
	<p class="legend">
		<span><ListMusic size={14} /> {t('settings.upnextSameList')}</span>
		<span><Radio size={14} /> {t('settings.upnextGenerated')}</span>
	</p>
	{#each upnextContexts as c (c.ctx)}
		<div class="ctx-row" data-upnext-ctx={c.ctx}>
			<span class="ctx-label">{t(c.key)}</span>
			<SettingPicker
				label={`${t(c.key)} · ${t('settings.upnextSourcing')}`}
				options={upnextOptions}
				value={settings.upnextModeForKey(c.ctx)}
				onpick={(v) => setUpnext(c.ctx, v)}
				iconOnly
			/>
		</div>
	{/each}
</PointSheet>

<style>
	.grp { margin: 10px 0 0; font-size: 0.875rem; font-weight: 600; color: var(--color-text); }
	.hint { color: var(--color-text-muted); font-size: 0.8125rem; line-height: 1.5; margin: 0; }
	.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; font-size: 0.75rem; color: var(--color-text-muted); }
	.legend span { display: inline-flex; align-items: center; gap: 6px; }
	.ctx-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px; }
	.ctx-label { min-width: 0; font-size: 0.875rem; color: var(--color-text); }
</style>
