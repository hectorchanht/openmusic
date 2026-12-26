<script lang="ts">
	// ActionPipelineBar — the visible face of the centralized pipeline
	// (quick-261214-pipe). Compact pill above the tab bar (left side; the download
	// chip owns the right), persists across every page switch because it mounts in
	// the (app) layout, auto-hides when idle. Tap → sheet listing every job with
	// cancel/retry/clear. Scrim is ModalScrim (swallow contract). Progressive
	// disclosure: pill shows headline + count; detail lives in the sheet.
	import { names } from '$lib/stores/names.svelte';
	import { Play, Download, Heart, ListChecks, X, RotateCcw, Check, CircleAlert, WifiOff } from '@lucide/svelte';
	import { actionPipeline, type PipelineJob } from '$lib/stores/action-pipeline.svelte';
	import { downloads } from '$lib/stores/downloads.svelte';
	import { player } from '$lib/stores/player.svelte';
	import { online } from '$lib/stores/online.svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';

	const headline = $derived(actionPipeline.headline);
	const show = $derived(actionPipeline.visible && !player.expanded);
	const nextReady = $derived(!!player.nextReadyUid && player.current?.uid !== player.nextReadyUid);

	function stateLabel(j: PipelineJob): string {
		if (j.state === 'offline-queued') return t('pipeline.offlineQueued');
		if (j.state === 'queued') return t('pipeline.queued');
		if (j.state === 'active') return j.progress != null ? `${Math.round(j.progress * 100)}%` : t('pipeline.working');
		if (j.state === 'done') return t('pipeline.done');
		if (j.state === 'failed') return t('pipeline.failed');
		return t('pipeline.cancelled');
	}
</script>

{#if show && headline}
	<button
		type="button"
		class="pipe-pill"
		class:no-nowbar={!player.current && !player.pendingTrack}
		class:failed={headline.state === 'failed'}
		aria-label={t('pipeline.open')}
		title={t('pipeline.open')}
		onclick={() => (actionPipeline.sheetOpen = true)}
		use:tapBounce
	>
		{#if !online.isOnline}<WifiOff size={13} />{:else if headline.lane === 'play'}<Play size={13} />{:else if headline.lane === 'download'}<Download size={13} />{:else if headline.lane === 'like'}<Heart size={13} />{:else}<ListChecks size={13} />{/if}
		<span class="pipe-title">{names.zhLock(headline.title)}</span>
		<span class="pipe-state">{stateLabel(headline)}</span>
		{#if actionPipeline.activeCount > 1}<span class="pipe-n">+{actionPipeline.activeCount - 1}</span>{/if}
		{#if nextReady}<span class="pipe-ready" title={t('pipeline.nextReady')}><Check size={12} /></span>{/if}
	</button>
{/if}

{#if actionPipeline.sheetOpen}
	<ModalScrim label={t('menu.close')} onclose={() => (actionPipeline.sheetOpen = false)} />
	<div class="pipe-sheet" role="dialog" aria-modal="true" aria-label={t('pipeline.title')}>
		<div class="pipe-head">
			<span>{t('pipeline.title')}</span>
			{#if nextReady}<span class="pipe-ready-label"><Check size={13} />{t('pipeline.nextReady')}</span>{/if}
			<button type="button" class="pipe-x" aria-label={t('menu.close')} onclick={() => (actionPipeline.sheetOpen = false)} use:tapBounce><X size={18} /></button>
		</div>
		{#if !online.isOnline}<p class="pipe-offline"><WifiOff size={14} />{t('pipeline.offlineNote')}</p>{/if}
		<ul class="pipe-list">
			{#each actionPipeline.jobs as job (job.id)}
				<li class="pipe-row">
					<span class="pipe-icon">
						{#if job.lane === 'play'}<Play size={15} />{:else if job.lane === 'download'}<Download size={15} />{:else if job.lane === 'like'}<Heart size={15} />{:else}<ListChecks size={15} />{/if}
					</span>
					<span class="pipe-meta">
						<span class="pipe-name">{names.zhLock(job.title)}</span>
						{#if job.artist}<span class="pipe-artist">{names.zhLock(job.artist)}</span>{/if}
					</span>
					<span class="pipe-state" class:bad={job.state === 'failed'}>
						{#if job.state === 'failed'}<CircleAlert size={13} />{/if}{stateLabel(job)}
					</span>
					{#if job.state === 'active' || job.state === 'queued' || job.state === 'offline-queued'}
						<button type="button" class="pipe-act" aria-label={t('pipeline.cancel')} title={t('pipeline.cancel')} onclick={() => actionPipeline.cancel(job.id)} use:tapBounce><X size={15} /></button>
					{:else if job.state === 'failed'}
						<button type="button" class="pipe-act" aria-label={t('common.retry')} title={t('common.retry')} onclick={() => actionPipeline.retry(job.id)} use:tapBounce><RotateCcw size={15} /></button>
					{/if}
				</li>
			{/each}
			{#each downloads.jobs as dj (dj.id)}
				<li class="pipe-row">
					<span class="pipe-icon"><Download size={15} /></span>
					<span class="pipe-meta">
						<span class="pipe-name">{names.zhLock(dj.title)}</span>
						<span class="pipe-artist">{names.zhLock(dj.artist)}</span>
					</span>
					<span class="pipe-state">{dj.state === 'downloading' && dj.progress != null ? `${Math.round(dj.progress * 100)}%` : dj.state}</span>
					{#if dj.state === 'queued' || dj.state === 'downloading' || dj.state === 'retrying'}
						<button type="button" class="pipe-act" aria-label={t('pipeline.cancel')} title={t('pipeline.cancel')} onclick={() => downloads.cancel(dj.id)} use:tapBounce><X size={15} /></button>
					{:else if dj.state === 'failed' || dj.state === 'cancelled'}
						<button type="button" class="pipe-act" aria-label={t('common.retry')} title={t('common.retry')} onclick={() => downloads.retry(dj)} use:tapBounce><RotateCcw size={15} /></button>
					{/if}
				</li>
			{/each}
		</ul>
		{#if actionPipeline.jobs.length === 0 && downloads.jobs.length === 0}
			<p class="pipe-empty">{t('pipeline.empty')}</p>
		{/if}
		<button type="button" class="pipe-clear" onclick={() => { actionPipeline.clearFinished(); downloads.clearFinished(); }} use:tapBounce>
			{t('pipeline.clearFinished')}
		</button>
	</div>
{/if}

<style>
	.pipe-pill {
		position: fixed;
		left: 10px;
		bottom: calc(var(--tabbar-h, 56px) + var(--nowbar-h, 0px) + 8px);
		z-index: 23;
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: min(78vw, 420px);
		min-width: 0;
		padding: 7px 11px;
		border-radius: 999px;
		border: 1px solid var(--color-border);
		background: var(--color-surface-2);
		color: var(--color-text);
		font-size: 0.78rem;
		box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
	}
	.pipe-pill.no-nowbar { bottom: calc(var(--tabbar-h, 56px) + 8px); }
	.pipe-pill.failed { color: var(--color-danger-text); }
	.pipe-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
	.pipe-state { flex: none; color: var(--color-text-muted); display: inline-flex; align-items: center; gap: 3px; }
	.pipe-state.bad { color: var(--color-danger-text); }
	.pipe-n, .pipe-ready { flex: none; color: var(--color-accent, var(--color-text-muted)); }
	.pipe-sheet {
		position: fixed;
		left: 12px; right: 12px; bottom: 16px;
		z-index: 81;
		max-width: 680px;
		margin: 0 auto;
		max-height: 72dvh;
		overflow-y: auto;
		background: var(--color-surface-2);
		border: 1px solid var(--color-border);
		border-radius: 16px;
		padding: 12px;
		box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.5);
	}
	.pipe-head { display: flex; align-items: center; gap: 8px; font-weight: 700; padding: 2px 4px 10px; }
	.pipe-head > span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.pipe-ready-label { display: inline-flex; gap: 3px; align-items: center; font-size: 0.75rem; color: var(--color-text-muted); font-weight: 400; }
	.pipe-x, .pipe-act { flex: none; background: none; border: none; color: var(--color-text-muted); padding: 6px; cursor: pointer; }
	.pipe-offline { display: flex; gap: 6px; align-items: center; color: var(--color-text-muted); font-size: 0.82rem; margin: 0 4px 8px; }
	.pipe-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
	.pipe-row { display: flex; align-items: center; gap: 9px; padding: 8px 4px; border-top: 1px solid var(--color-border); min-width: 0; }
	.pipe-icon { flex: none; color: var(--color-text-muted); display: grid; place-items: center; }
	.pipe-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; }
	.pipe-name, .pipe-artist { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.pipe-artist { font-size: 0.78rem; color: var(--color-text-muted); }
	.pipe-empty { color: var(--color-text-muted); text-align: center; padding: 18px 0; }
	.pipe-clear { width: 100%; margin-top: 10px; padding: 10px; border-radius: 10px; border: 1px solid var(--color-border); background: none; color: var(--color-text-muted); cursor: pointer; }
</style>
