<script lang="ts">
	// DownloadCentre — the Download Conductor's bottom sheet (openmusic-download-centre step 2).
	// One row per job: song, the conductor's assignment (source → version), live %, state, and the
	// ONE action that state allows — cancel while in flight, retry once failed/cancelled
	// (disable-don't-warn: nothing else is offered). Header: storage used (Phase C's first reading,
	// from the browser's own StorageManager) and clear-finished.
	//
	// The row state is downloads.centreState(job) — the SAME rule every other surface reads (addendum
	// 2), so a song can never be "failed" here while ✓ elsewhere.
	//
	// Built on the app's shared sub-sheet idiom (SleepTimerSheet / TrackMenu pickerOpen): scrim +
	// .menu, dragClose, focusTrap, one overlays entry for the back gesture.
	import { untrack } from 'svelte';
	import VirtualList from '$lib/components/VirtualList.svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { fly } from '$lib/motion';
	import { X, RotateCcw, Check, CircleAlert, Download, Loader, Ban, BrushCleaning } from '@lucide/svelte';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { downloads } from '$lib/stores/downloads.svelte';
	import { SOURCES } from '$lib/sources/registry';
	import { formatBytes } from '$lib/services/download-probe';
	import { names } from '$lib/stores/names.svelte';
	import { t } from '$lib/i18n';
	import type { TranslationKey } from '$lib/i18n';
	import type { Job } from '$lib/services/traffic/conductor';
	import type { SourceId } from '$lib/sources/types';

	function close() {
		downloads.centreOpen = false;
	}

	$effect(() => {
		if (downloads.centreOpen) {
			untrack(() => overlays.open('downloads-centre', () => (downloads.centreOpen = false)));
			return () => untrack(() => overlays.dismiss('downloads-centre'));
		}
	});

	// Phase C (storage librarian) first reading: what the offline store occupies vs the quota the
	// browser grants. Read on open; absent API → the line is simply not drawn.
	let storage = $state<{ used: string; total: string } | null>(null);
	$effect(() => {
		if (!downloads.centreOpen) return;
		const est = globalThis.navigator?.storage?.estimate;
		if (typeof est !== 'function') return;
		void navigator.storage.estimate().then((e) => {
			const used = formatBytes(e.usage ?? null);
			const total = formatBytes(e.quota ?? null);
			storage = used && total ? { used, total } : null;
		}).catch(() => (storage = null));
	});

	// Newest first: what the user just tapped is at the top.
	let menuEl = $state<HTMLDivElement | undefined>(undefined);
	const rows = $derived([...downloads.jobs].sort((a, b) => b.id - a.id));
	const hasFinished = $derived(rows.some((j) => downloads.centreState(j) === 'done' || downloads.centreState(j) === 'cancelled' || downloads.centreState(j) === 'failed'));

	const sourceName = (p: string | null) => (p ? names.zhLock(SOURCES[p as SourceId]?.label ?? p) : '');
	const STATE_KEY = {
		queued: 'downloads.queued',
		downloading: 'downloads.downloading',
		retrying: 'downloads.retrying',
		done: 'downloads.done',
		failed: 'downloads.failed',
		cancelled: 'downloads.cancelled'
	} as const satisfies Record<Job['state'], TranslationKey>;
	const stateText = (j: Job, st: Job['state']) =>
		st === 'failed' && j.reason === 'no-audio' ? t('downloads.noAudio') : t(STATE_KEY[st]);
</script>

{#if downloads.centreOpen}
	<ModalScrim label={t('menu.close')} onclose={close} />
	<div
		bind:this={menuEl}
		class="menu"
		role="dialog"
		aria-modal="true"
		aria-label={t('downloads.title')}
		transition:fly={{ y: 240, duration: 220 }}
		use:dragClose={{ onclose: close }}
		use:focusTrap
	>
		<div class="head">
			<div class="head-text">
				<span class="title">{t('downloads.title')}</span>
				{#if storage}<span class="storage">{t('downloads.storage', storage)}</span>{/if}
			</div>
			<button
				class="icon"
				aria-label={t('downloads.clearFinished')}
				title={t('downloads.clearFinished')}
				disabled={!hasFinished}
				onclick={() => downloads.clearFinished()}
				use:tapBounce
			>
				<BrushCleaning size={18} />
			</button>
			<button class="icon" aria-label={t('menu.close')} title={t('menu.close')} onclick={close} use:tapBounce>
				<X size={18} />
			</button>
		</div>

		{#if rows.length === 0}
			<p class="empty">{t('downloads.empty')}</p>
		{:else}
			<ul class="list">
				<VirtualList items={rows} rowHeight={60} gap={2} scroller={menuEl ?? null} key={(j) => String(j.id)}>
				{#snippet row(j)}
					{@const st = downloads.centreState(j)}
					{@const pct = j.progress != null ? Math.round(j.progress * 100) : null}
					<li class="row {st}">
						<span class="glyph" aria-hidden="true">
							{#if st === 'done'}<Check size={16} />
							{:else if st === 'failed'}<CircleAlert size={16} />
							{:else if st === 'cancelled'}<Ban size={16} />
							{:else if st === 'retrying'}<Loader size={16} class="spin" />
							{:else}<Download size={16} />{/if}
						</span>
						<span class="meta">
							<span class="song">{names.zhLock(j.title)}<span class="artist">&nbsp;·&nbsp;{names.zhLock(j.artist)}</span></span>
							<span class="assign">
								{#if j.provider}{sourceName(j.provider)}{#if j.version}<span class="arr">&nbsp;→&nbsp;</span>{names.zhLock(j.version)}{/if}{/if}
							</span>
						</span>
						<span class="pill {st}">
							{#if st === 'downloading' && pct != null}<span class="pct">{pct}%</span>{:else}{stateText(j, st)}{/if}
						</span>
						{#if st === 'queued' || st === 'downloading' || st === 'retrying'}
							<button class="icon" aria-label={t('downloads.cancel')} title={t('downloads.cancel')} onclick={() => downloads.cancel(j.id)} use:tapBounce>
								<X size={16} />
							</button>
						{:else if st === 'failed' || st === 'cancelled'}
							<button class="icon" aria-label={t('downloads.retry')} title={t('downloads.retry')} onclick={() => downloads.retry(j)} use:tapBounce>
								<RotateCcw size={16} />
							</button>
						{:else}
							<span class="icon-slot" aria-hidden="true"></span>
						{/if}
						{#if st === 'downloading' || st === 'retrying'}
							<span class="bar" class:indet={pct == null} style:--p={pct ?? 0} aria-hidden="true"><i></i></span>
						{/if}
					</li>
				{/snippet}
				</VirtualList>
			</ul>
		{/if}
	</div>
{/if}

<style>
	/* The shared sub-sheet shell (kept in visual sync with SleepTimerSheet / TrackMenu). */
	.menu { position: fixed; left: 12px; right: 12px; bottom: 16px; z-index: 81; background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 16px; padding: 6px 6px 8px; max-width: 680px; margin: 0 auto; box-shadow: 0 -10px 40px rgba(0,0,0,0.5); max-height: 80vh; overflow-y: auto; overscroll-behavior: contain; }

	.head { display: flex; align-items: center; gap: 4px; padding: 6px 4px 8px 10px; }
	.head-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
	.title { font-size: 1rem; font-weight: 650; color: var(--color-text); }
	.storage { font-size: 0.75rem; color: var(--color-text-muted); font-variant-numeric: tabular-nums; }

	.icon { flex: none; width: 40px; height: 40px; display: grid; place-items: center; border: none; background: none; border-radius: var(--radius-full); color: var(--color-text-muted); cursor: pointer; }
	.icon:hover:not(:disabled) { background: var(--color-surface); color: var(--color-text); }
	.icon:disabled { opacity: 0.35; cursor: default; }
	.icon:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 1px; }
	.icon-slot { flex: none; width: 40px; }

	.empty { margin: 8px 10px 14px; color: var(--color-text-muted); font-size: 0.875rem; }

	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
	.row { height: 58px; box-sizing: border-box; position: relative; display: flex; align-items: center; gap: 10px; padding: 8px 4px 10px 10px; border-radius: 10px; }
	.row:hover { background: color-mix(in srgb, var(--color-surface) 70%, transparent); }
	.glyph { flex: none; display: grid; place-items: center; width: 20px; color: var(--color-text-muted); }
	.row.done .glyph { color: var(--color-primary); }
	.row.failed .glyph { color: var(--color-danger-text); }
	.row.downloading .glyph { color: var(--color-primary); }
	.meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
	.song { font-size: 0.9375rem; color: var(--color-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.artist { color: var(--color-text-muted); }
	.assign { font-size: 0.75rem; color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.arr { opacity: 0.7; }
	.row.cancelled .song { color: var(--color-text-muted); }

	/* Status pills — each state its own hue PLUS a second cue (fill / border style / motion). */
	.pill { flex: none; font-size: 0.6875rem; font-weight: 600; padding: 3px 8px; border-radius: var(--radius-full); border: 1px solid transparent; white-space: nowrap; font-variant-numeric: tabular-nums; }
	.pill.queued { color: var(--color-text-muted); border: 1px dashed var(--color-border); }
	.pill.downloading { color: var(--color-on-primary); background: var(--color-primary); }
	.pill.retrying { color: var(--color-primary); border-color: var(--color-primary); border-style: dotted; }
	.pill.done { color: var(--color-primary); background: color-mix(in srgb, var(--color-primary) 16%, transparent); }
	.pill.failed { color: var(--color-danger-text); background: color-mix(in srgb, var(--color-danger-text) 14%, transparent); border-color: color-mix(in srgb, var(--color-danger-text) 45%, transparent); }
	.pill.cancelled { color: var(--color-text-muted); background: var(--color-surface); text-decoration: line-through; }
	.pct { display: inline-block; min-width: 3ch; text-align: end; }

	/* Per-row progress along the row's bottom edge. */
	.bar { position: absolute; left: 40px; right: 54px; bottom: 3px; height: 2px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb, var(--color-primary) 16%, transparent); }
	.bar > i { display: block; height: 100%; width: calc(var(--p) * 1%); background: var(--color-primary); transition: width 0.4s cubic-bezier(0.22, 1, 0.36, 1); }
	.bar.indet > i { width: 30%; animation: sweep 1.5s cubic-bezier(0.65, 0, 0.35, 1) infinite; }
	@keyframes sweep { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
	.row :global(.spin) { animation: spin 1s linear infinite; }
	@keyframes spin { to { transform: rotate(360deg); } }
	.row.done .glyph { animation: land 0.42s cubic-bezier(0.22, 1, 0.36, 1); }
	@keyframes land { from { transform: scale(0.6); opacity: 0.2; } to { transform: scale(1); opacity: 1; } }

	@media (prefers-reduced-motion: reduce) {
		.bar.indet > i, .row :global(.spin), .row.done .glyph { animation: none; }
	}
</style>
