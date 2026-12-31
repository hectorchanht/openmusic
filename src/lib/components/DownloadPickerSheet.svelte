<script lang="ts">
	// "Download from…": pick the source and quality of one download (TrackMenu, and a hold on
	// DownloadControl). One row per source, the song's own first, each filling in as its probe lands; a
	// source that has no file is a disabled row, never a failed sheet.
	//
	// TWO PROBES AT A TIME, AND DO NOT RAISE IT. Each is a governed resolve plus a raw HEAD, so two hold at
	// most 2 of apiFetch's 8 slots and playback keeps the rest. An uncapped /api/* fan-out is what once
	// froze this app (api-fetch-flood-freeze). Closing the sheet aborts whatever is still in flight.
	import { untrack } from 'svelte';
	import { Download, X } from '@lucide/svelte';
	import { fly } from '$lib/motion';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { tapBounce } from '$lib/actions/tapBounce';
	import MenuActionButton from '$lib/components/MenuActionButton.svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import QualityPicker from '$lib/components/QualityPicker.svelte';
	import { t } from '$lib/i18n';
	import { blobStore } from '$lib/services/blob-store';
	import { mapWithConcurrency } from '$lib/services/discovery';
	import { downloadLabel } from '$lib/services/download-label';
	import { formatDownloadMeta, isLosslessContainer, probeForPicker, type DownloadProbe } from '$lib/services/download-probe';
	import { pickedFileAlreadyOnDisk } from '$lib/services/download-track';
	import { fetchVariants, peekVariants, versionsIncludingOwn } from '$lib/services/variants';
	import { SOURCES } from '$lib/sources/registry';
	import type { Track } from '$lib/sources/types';
	import { downloadSheets } from '$lib/stores/download-sheets.svelte';
	import { downloads } from '$lib/stores/downloads.svelte';
	import { library } from '$lib/stores/library.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { toast } from '$lib/stores/toast.svelte';

	const job = $derived(downloadSheets.picking);
	const close = () => (downloadSheets.picking = null);

	let loading = $state(false);
	let list = $state.raw<Track[]>([]);
	/** uid → probe. Absent: still probing. A probe with no `track`: that source has no file. */
	let probes = $state<Record<string, DownloadProbe | undefined>>({});
	/** quick-261020-dl320: the real 320k file of a source whose first probe came back lossless. */
	let extra = $state<Record<string, DownloadProbe | undefined>>({});
	let ac: AbortController | null = null;

	$effect(() => {
		if (!job) return;
		untrack(() => {
			overlays.open('download-pick', close);
			void load(job.track, job.seed);
		});
		return () => {
			ac?.abort();
			untrack(() => overlays.dismiss('download-pick'));
		};
	});

	async function load(track: Track, seed?: DownloadProbe | null) {
		ac?.abort();
		const { signal } = (ac = new AbortController());
		probes = seed?.track ? { [seed.track.uid]: seed } : {};
		extra = {};
		const kept = peekVariants(track);
		list = versionsIncludingOwn(track, kept ?? []);
		loading = !kept;
		const found = await fetchVariants(track, signal);
		if (signal.aborted) return;
		list = versionsIncludingOwn(track, found);
		loading = false;
		await mapWithConcurrency(list, 2, async (v) => {
			let p = probes[v.uid];
			if (!p) {
				p = await probeForPicker(v, signal);
				if (signal.aborted) return;
				probes[v.uid] = p;
			}
			// Lossless proves the source has the full ladder, so its smaller 320k file is offered too, but only
			// when a real one comes back: some ladders answer the 320 tier with the FLAC again.
			if (p?.track?.audioUrl && isLosslessContainer(p.container)) {
				const p320 = await probeForPicker(v, signal, '320');
				if (!signal.aborted && p320?.track?.audioUrl && !isLosslessContainer(p320.container)) extra[v.uid] = p320;
			}
		});
	}
	// quick-261224-pou35 (B2): a tap saves exactly the file that was measured, and every row was measured at
	// the old tier, the seed too, so measure again.
	function onDownloadQualityPicked() {
		if (job) void load(job.track);
	}

	// quick-260916-0d9 IDENTITY: the job's track names the song, the row's probe carries the audio. The file is
	// stored under the original uid, so the song reads as downloaded and plays the picked file.
	async function pick(p: DownloadProbe | undefined) {
		if (!job || !p?.track?.audioUrl) return; // the row is disabled in that state anyway
		const { track, onsaved } = job;
		const label = downloadLabel(names.dnArtist(track.artist), names.dnTitle(track.title, track.artist));
		if (downloads.isBusy(track)) {
			toast.show(t('toast.alreadyDownloading', { label }));
			return;
		}
		close();
		// quick-261007-abq2: same byte count as the file on disk = the same file. Nothing to download; the
		// record only gets the quality it really has. An unknown size always downloads.
		if (library.isDownloaded(track.uid)) {
			const st = await blobStore.stat(track.uid).catch(() => null);
			if (pickedFileAlreadyOnDisk(p.bytes, st?.bytes ?? null)) {
				library.updateDownloadQuality(track.uid, { quality: p.track.quality, qualityLabel: p.track.qualityLabel });
				toast.show(t('toast.downloadAlreadyThisQuality', { label }));
				onsaved?.();
				return;
			}
		}
		// A PINNED conductor job: the user chose THIS file, so no other source may stand in for it.
		if ((await downloads.enqueue(track, { audioFrom: p.track })) === 'saved') onsaved?.();
	}
</script>

{#snippet row(v: Track, p: DownloadProbe | undefined)}
	{@const missing = p !== undefined && !p.track?.audioUrl}
	{@const meta = p ? formatDownloadMeta(p) : null}
	<MenuActionButton icon={Download} disabled={missing} onclick={() => pick(p)}>
		<span class="row">
			<!-- quick-261006-zh: source labels ride the tongwentang script lock like all page content. -->
			<span class="src">{names.zhLock(SOURCES[v.source]?.label ?? v.source)}</span>
			{#if p === undefined}<span class="meta skel" aria-hidden="true"></span>
			{:else if missing}<span class="meta">{t('menu.downloadUnavailable')}</span>
			{:else if meta}<span class="meta">{meta}</span>{/if}
		</span>
	</MenuActionButton>
{/snippet}

{#if job}
	<ModalScrim label={t('menu.close')} onclose={close} />
	<div class="menu" role="dialog" aria-modal="true" aria-label={t('menu.downloadFrom')} transition:fly={{ y: 240, duration: 200 }} use:dragClose={{ onclose: close }} use:focusTrap>
		<div class="menu-head"><span>{t('menu.downloadFrom')}</span><button class="x" aria-label={t('menu.close')} onclick={close} use:tapBounce><X size={18} /></button></div>
		<!-- On top, so rows arriving below never move it under a finger. -->
		<div class="default">
			<span class="default-label">{t('settings.downloadQuality')}</span>
			<QualityPicker field="downloadQuality" onpicked={onDownloadQualityPicked} />
			<span class="default-note">{t('settings.downloadQualityNote')}</span>
		</div>
		{#each list as v (v.uid)}
			{@render row(v, probes[v.uid])}
			{#if extra[v.uid]}{@render row(v, extra[v.uid])}{/if}
		{/each}
		{#if loading}
			<p class="wait" aria-busy="true"><span class="spinner motion-always"></span>{t('versions.loading')}</p>
		{/if}
	</div>
{/if}

<style>
	/* The app's sheet chrome, as in SleepTimerSheet. */
	.menu { position: fixed; left: 12px; right: 12px; bottom: 16px; z-index: 81; background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 16px; padding: 8px; max-width: 680px; margin: 0 auto; box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.5); max-height: 90vh; overflow-y: auto; }
	.menu-head { font-size: calc(0.8125rem * var(--fs-title, 1)); color: var(--color-text-muted); padding: 8px 10px; }
	.menu-head { display: flex; align-items: center; justify-content: space-between; }
	.x { background: none; border: none; color: var(--color-text); cursor: pointer; display: grid; place-items: center; }
	.default { display: flex; flex-direction: column; gap: 6px; padding: 4px 12px 12px; }
	.default-label { font-size: 0.875rem; font-weight: 600; }
	.default-note { font-size: 0.75rem; line-height: 1.4; color: var(--color-text-muted); }
	.row { display: flex; align-items: center; gap: 8px; }
	/* A long size cuts the source name short, the right one of the two to lose. */
	.src { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.meta { flex: none; font-size: 0.75rem; color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
	.meta.skel { width: 64px; height: 11px; border-radius: var(--radius-full); background: var(--color-surface); }
	.wait { display: flex; align-items: center; gap: 10px; color: var(--color-text-muted); font-size: 0.8125rem; padding: 10px 12px; margin: 0; }
	.spinner { width: 16px; height: 16px; flex: none; border: 2px solid var(--color-text-muted); border-top-color: transparent; border-radius: 50%; animation: spin 0.7s linear infinite; }
	@keyframes spin { to { transform: rotate(360deg); } }
</style>
