<script lang="ts">
	// quick-261214-fans (Hector 2026-12-14): the Fans chart page — artists ranked by
	// Deezer fan count, see-all target of the home Fans shelf. Virtualized list;
	// renders the last cached ranking instantly (offline-first), then refreshes.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import VirtualList from '$lib/components/VirtualList.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { fetchFansChart, readCachedFansChart, formatFans, type FansArtist } from '$lib/services/fans-chart';
	import { coverGradient } from '$lib/services/cover-gradient';
	import { names } from '$lib/stores/names.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { marquee } from '$lib/actions/marquee';
	import { t } from '$lib/i18n';

	let artists = $state<FansArtist[]>([]);
	let loading = $state(true);

	onMount(() => {
		artists = readCachedFansChart();
		void fetchFansChart()
			.then((r) => {
				if (r.length) artists = r;
			})
			.finally(() => (loading = false));
	});

	function hideOnError(e: Event) {
		(e.currentTarget as HTMLImageElement).style.display = 'none';
	}
</script>

<PageHeader title={t('home.fansChart')} backLabel={t('common.back')} />
{#if artists.length}
	<ul class="list">
		<VirtualList items={artists} rowHeight={64} key={(a) => a.name}>
			{#snippet row(a: FansArtist, i: number)}
				<li>
					<button class="row" use:tapBounce onclick={() => goto(names.artistHref(a.name))}>
						<span class="rank">{i + 1}</span>
						<span class="art" style:background-image={coverGradient(a.name)}>
							{#if a.image}<img src={a.image} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
						</span>
						<span class="meta">
							<span class="r-title" use:marquee><span class="marquee-inner">{names.dnArtist(a.name)}</span></span>
							{#if a.fans != null}<span class="r-sub">{formatFans(a.fans)} {t('deezer.fans')}</span>{/if}
						</span>
					</button>
				</li>
			{/snippet}
		</VirtualList>
	</ul>
{:else if !loading}
	<p class="empty">{t('offline.body')}</p>
{/if}

<style>
	.list { list-style: none; margin: 0; padding: 8px 12px 96px; }
	.row {
		display: flex; align-items: center; gap: 12px; width: 100%; height: 64px;
		background: none; border: none; padding: 6px 4px; cursor: pointer; text-align: start; min-width: 0;
	}
	.rank { flex: none; width: 28px; text-align: center; font-weight: 700; color: var(--color-text-muted); }
	.art {
		flex: none; width: 48px; height: 48px; border-radius: 50%; overflow: hidden;
		background-size: cover; background-position: center;
	}
	.art img { width: 100%; height: 100%; object-fit: cover; display: block; }
	.meta { display: flex; flex-direction: column; min-width: 0; flex: 1; }
	.r-title { font-weight: 600; color: var(--color-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.r-sub { font-size: 0.78rem; color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.empty { padding: 32px 16px; text-align: center; color: var(--color-text-muted); }
</style>
