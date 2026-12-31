<script lang="ts">
	// "Remove download": the one confirm before a song's offline copy goes (TrackMenu and the ✓ of
	// DownloadControl). It lists every downloaded version of the song: the studio cut and a live one are
	// two files. Removing always takes the record and the bytes together: a kept
	// file behind a "not downloaded" mark is a lie (Hector 2026-11-19). Cancel, the scrim, a drag down
	// and Back remove nothing.
	import { untrack } from 'svelte';
	import { Trash2, X } from '@lucide/svelte';
	import { fly } from '$lib/motion';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { tapBounce } from '$lib/actions/tapBounce';
	import MenuActionButton from '$lib/components/MenuActionButton.svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { t } from '$lib/i18n';
	import { blobStore } from '$lib/services/blob-store';
	import { trackQualityLabel, trackSourceLabel } from '$lib/services/display-quality';
	import { formatBytes } from '$lib/services/download-probe';
	import type { Track } from '$lib/sources/types';
	import { downloadSheets } from '$lib/stores/download-sheets.svelte';
	import { library } from '$lib/stores/library.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { toast } from '$lib/stores/toast.svelte';

	const job = $derived(downloadSheets.removing);
	const copies = $derived(job ? library.downloadedCopiesOf(job.track) : []);
	const close = () => (downloadSheets.removing = null);

	$effect(() => {
		if (!job) return;
		untrack(() => overlays.open('download-remove', close));
		return () => untrack(() => overlays.dismiss('download-remove'));
	});

	let sizes = $state<Record<string, string | null>>({});
	$effect(() => {
		for (const { uid } of copies)
			void blobStore.stat(uid).then((s) => (sizes[uid] = s ? formatBytes(s.bytes) : null)).catch(() => {});
	});
	const describe = (c: Track) => [names.dnTitle(c.title, c.artist), names.zhLock(trackSourceLabel(c) ?? c.source), trackQualityLabel(c), sizes[c.uid]].filter(Boolean).join(' · ');

	function remove(gone: Track[]) {
		const all = gone.length === copies.length;
		for (const c of gone) library.removeDownload(c.uid);
		toast.show(t('toast.downloadRemoved'));
		if (!all) return;
		job?.onremoved?.();
		close();
	}
</script>

{#if job}
	<ModalScrim label={t('menu.close')} onclose={close} />
	<div class="menu" role="dialog" aria-modal="true" aria-label={t('menu.removeDownload')} transition:fly={{ y: 240, duration: 200 }} use:dragClose={{ onclose: close }} use:focusTrap>
		<div class="menu-head">{t('menu.removeDownload')}</div>
		<p class="hint">{t('menu.removeDownloadBody')}</p>
		{#if copies.length > 1}<p class="hint count">{t('menu.removeDownloadVersions', { count: copies.length })}</p>{/if}
		<ul>
			{#each copies as c (c.uid)}
				{@const label = describe(c)}
				<li>
					<span class="copy">{label}</span>
					{#if copies.length > 1}
						<button class="one" aria-label={`${t('menu.removeDownloadAction')} · ${label}`} title={t('menu.removeDownloadAction')} onclick={() => remove([c])} use:tapBounce><Trash2 size={18} /></button>
					{/if}
				</li>
			{/each}
		</ul>
		<div class="actions">
			<MenuActionButton icon={X} label={t('tags.cancel')} onclick={close} />
			{#if copies.length > 1}
				<button class="all" onclick={() => remove(copies)} use:tapBounce><Trash2 size={18} /> {t('menu.removeDownloadAll')}</button>
			{:else}
				<button class="all" aria-label={t('menu.removeDownloadAction')} title={t('menu.removeDownloadAction')} onclick={() => remove(copies)} use:tapBounce><Trash2 size={18} /></button>
			{/if}
		</div>
	</div>
{/if}

<style>
	/* The app's sheet chrome, as in SleepTimerSheet. */
	.menu { position: fixed; left: 12px; right: 12px; bottom: 16px; z-index: 81; background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 16px; padding: 8px; max-width: 680px; margin: 0 auto; box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.5); max-height: 90vh; overflow-y: auto; }
	.menu-head { font-size: calc(0.8125rem * var(--fs-title, 1)); color: var(--color-text-muted); padding: 8px 10px; }
	.hint { color: var(--color-text-muted); font-size: 0.75rem; line-height: 1.4; padding: 10px 12px 4px; margin: 0; }
	.hint.count { color: var(--color-text); font-size: 0.8125rem; }
	ul { list-style: none; margin: 0; padding: 4px; }
	li { display: flex; align-items: center; gap: 8px; min-height: 44px; padding-inline: 8px; }
	li + li { border-top: 1px solid var(--color-border); }
	.copy { flex: 1; min-width: 0; font-size: 0.875rem; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
	.one, .all { background: none; border: none; color: var(--color-danger-text); cursor: pointer; border-radius: 10px; }
	.one { flex: none; width: 44px; height: 44px; display: grid; place-items: center; }
	.all { width: 100%; display: flex; align-items: center; gap: 12px; font-size: 0.9375rem; padding: 12px; text-align: start; }
	.all :global(svg) { flex: none; }
	.one:hover, .all:hover { background: var(--color-surface); }
	.actions { display: flex; gap: 8px; padding: 4px; }
</style>
