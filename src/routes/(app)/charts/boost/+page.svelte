<script lang="ts">
	// /charts/boost — the fan Boost Chart (粉絲推歌榜, openmusic-boost-chart v1, Hector 2026-11-21).
	//
	// ONE global chart, live: re-polled every 30 s and right after this device boosts, rows glide to
	// their new rank (animate:flip) and carry a movement arrow, so a push FEELS like pushing (§6).
	// THE LIVING WAVE (Amendment 3): the hero is a streamgraph of the top songs' daily momentum over
	// 14 days, and every row carries its own momentum sparkline — popularity as a moving waveform,
	// not a static list.
	// SEED HONESTY (DECISION 03:54): boosted songs rank first with a BOOSTS number; below a labelled
	// divider come the play-data seed rows with a PLAYS number. The two never share one number.
	// COMMERCIAL BOUNDARY (§4): no ads, no sponsored rows in v1; nothing on this page weights rank.
	import { names } from '$lib/stores/names.svelte';
	import { onMount, untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { goto } from '$app/navigation';
	import { browser } from '$app/environment';
	import { ArrowUp, ArrowDown, Share2 } from '@lucide/svelte';
	import { t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { player } from '$lib/stores/player.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { online } from '$lib/stores/online.svelte';
	import { boosts } from '$lib/stores/boost.svelte';
	import { resolveStub } from '$lib/services/discovery';
	import { apiFetch } from '$lib/services/api-base';
	import { shareOrigin } from '$lib/services/share';
	import { movement } from '$lib/services/boost-client';
	import { wavePath, streamPaths } from '$lib/services/boost-wave';
	import type { ChartRow } from '$lib/services/boost-chart';
	import type { Track } from '$lib/sources/types';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import PageOg from '$lib/components/PageOg.svelte';
	import SongRow from '$lib/components/SongRow.svelte';
	import BoostButton from '$lib/components/BoostButton.svelte';
	import TrackMenu from '$lib/components/TrackMenu.svelte';

	let { data } = $props();

	const POLL_MS = 30_000;
	const SEEN_KEY = 'openmusic:boost-chart-seen:v1';

	let rows = $state<ChartRow[]>([]);
	let loaded = $state(false);
	let prevRanks = $state<Map<string, number>>(new Map());
	const boosted = $derived(rows.filter((r) => r.layer === 'boost'));
	const seeded = $derived(rows.filter((r) => r.layer === 'play'));
	const stream = $derived(streamPaths(rows.slice(0, 6).map((r) => r.wave), 320, 72));

	function readSeen(): Map<string, number> {
		try {
			const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null') as Record<string, number> | null;
			return new Map(Object.entries(raw ?? {}).filter(([, v]) => typeof v === 'number'));
		} catch {
			return new Map();
		}
	}
	function writeSeen(rs: ChartRow[]) {
		try {
			localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(rs.map((r) => [r.key, r.rank]))));
		} catch {
			/* storage blocked — movement just restarts next visit */
		}
	}

	let fetchGen = 0;
	// `fresh`: a re-poll right after this device boosted bypasses the 20 s edge/browser cache
	// (Cache-Control on /api/boost/chart) so the push's re-rank is seen at once, not 20 s later.
	async function refresh(fresh = false) {
		if (!browser || !online.isOnline) return;
		const gen = ++fetchGen;
		try {
			const r = await apiFetch(fresh ? `/api/boost/chart?t=${Date.now()}` : '/api/boost/chart', {
				noCache: 'live chart: this page polls for the re-rank'
			});
			const j = (await r.json()) as { ok?: boolean; rows?: ChartRow[] };
			if (gen !== fetchGen || !j.ok || !Array.isArray(j.rows)) return;
			// movement is measured against the ranks this viewer last saw (previous poll or visit)
			// (a quiet poll keeps the arrows; only a real re-rank moves the baseline)
			if (rows.length) {
				const old = new Map(rows.map((x) => [x.key, x.rank]));
				if (j.rows.some((x) => old.get(x.key) !== x.rank)) prevRanks = old;
			}
			rows = j.rows;
			for (const x of j.rows) if (x.layer === 'boost') boosts.seed(x.key, x.boosts);
			writeSeen(j.rows);
		} catch {
			/* keep the last chart on a transient failure */
		} finally {
			if (gen === fetchGen) loaded = true;
		}
	}

	onMount(() => {
		prevRanks = readSeen();
		void refresh();
		const id = setInterval(() => void refresh(), POLL_MS);
		return () => clearInterval(id);
	});

	// A boost from this device re-polls at once, so the re-rank is seen right after the push.
	$effect(() => {
		if (boosts.version > 0) untrack(() => void refresh(true));
	});

	function stub(r: ChartRow): Track {
		return {
			uid: '', source: 'netease', songid: '', title: r.title, artist: r.artist, album: '', cover: null,
			audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null, qualityLabel: null,
			keyword: '', displayIndex: 0
		};
	}

	async function play(r: ChartRow) {
		const tr = await player.tapStub(r.artist, r.title, null, 'home-discovery');
		if (tr === null && player.pendingTrack == null) toast.show(t('home.unplayable'));
	}

	let menuTrack = $state<Track | null>(null);
	let menuOpen = $state(false);
	let menuLoading = $state(false);
	let menuGen = 0;
	async function openMenu(r: ChartRow) {
		const gen = ++menuGen;
		menuTrack = stub(r);
		menuLoading = true;
		menuOpen = true;
		const tr = await resolveStub(r.artist, r.title);
		if (gen !== menuGen || !menuOpen) return;
		menuLoading = false;
		if (tr) menuTrack = tr;
		else toast.show(t('home.unplayable'));
	}

	async function share() {
		const url = `${shareOrigin()}/charts/boost`;
		try {
			const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
			if (nav.share) await nav.share({ text: url });
			else {
				await navigator.clipboard.writeText(url);
				toast.show(t('toast.shareCopied'));
			}
		} catch {
			/* cancelled */
		}
	}

	function back() {
		if (history.length > 1) history.back();
		else void goto('/');
	}

	const metricOf = (r: ChartRow) =>
		r.layer === 'boost' ? t('boost.count', { count: r.boosts }) : t('boost.playsCount', { count: r.plays });
</script>

{#if data.og}
	<PageOg og={data.og} />
{/if}

<PageHeader title={t('boost.title')} backLabel={t('common.back')} onback={back} showSettings>
	{#snippet trailing()}
		<button type="button" class="share" aria-label={t('boost.share')} title={t('boost.share')} onclick={share /* design-lint: skip T28 — hands off to the OS share sheet (or a local clipboard write); no request to wait on */} use:tapBounce><Share2 size={18} /></button>
	{/snippet}
</PageHeader>

<p class="lede">{t('boost.subtitle')}</p>

<figure class="wave" aria-label={t('boost.wave')}>
	<svg viewBox="0 0 320 72" preserveAspectRatio="none" aria-hidden="true">
		{#each stream as d, i (i)}
			<path {d} class="band" style:--i={i} />
		{/each}
	</svg>
	<figcaption>{t('boost.wave')}</figcaption>
</figure>

{#if !online.isOnline}
	<p class="empty">{t('offline.title')}</p>
{:else if loaded && rows.length === 0}
	<p class="empty">{t('boost.empty')}</p>
{/if}

{#snippet chartRow(r: ChartRow)}
	{@const mv = prevRanks.size ? movement(prevRanks.get(r.key), r.rank) : 0}
	<span class="rank" aria-label={`#${r.rank}`}>
		<span class="num">{r.rank}</span>
		{#if mv === 'new'}
			<span class="mv new">{t('boost.new')}</span>
		{:else if mv > 0}
			<span class="mv up" aria-label={t('boost.up', { n: mv })}><ArrowUp size={11} />{mv}</span>
		{:else if mv < 0}
			<span class="mv down" aria-label={t('boost.down', { n: -mv })}><ArrowDown size={11} />{-mv}</span>
		{/if}
	</span>
	<div class="song">
		<SongRow
			track={stub(r)}
			actions={[]}
			subtitle={`${metricOf(r)} · ${names.dnArtist(r.artist)}`}
			resolve={() => resolveStub(r.artist, r.title).catch(() => null)}
			onplay={() => play(r)}
			onrequestmenu={() => openMenu(r)}
		/>
	</div>
	<span class="side">
		<svg class="spark" class:seed={r.layer === 'play'} viewBox="0 0 56 20" preserveAspectRatio="none" aria-hidden="true">
			<path d={wavePath(r.wave, 56, 20)} />
		</svg>
		<BoostButton artist={r.artist} title={r.title} compact />
	</span>
{/snippet}

{#if boosted.length}
	<ol class="list">
		{#each boosted as r (r.key)}
			<li class="crow" animate:flip={{ duration: 450 }}>{@render chartRow(r)}</li>
		{/each}
	</ol>
{/if}

{#if seeded.length}
	<h2 class="divider">{t('boost.layerPlay')}</h2>
	<p class="note">{t('boost.seedNote')}</p>
	<ol class="list" start={boosted.length + 1}>
		{#each seeded as r (r.key)}
			<li class="crow seed" animate:flip={{ duration: 450 }}>{@render chartRow(r)}</li>
		{/each}
	</ol>
{/if}

<TrackMenu track={menuTrack} open={menuOpen} loading={menuLoading} onclose={() => (menuOpen = false)} />

<style>
	.share {
		width: 36px; height: 36px; display: inline-grid; place-items: center; border-radius: 50%;
		border: none; background: none; color: var(--color-text); cursor: pointer;
	}
	.lede { margin: 0 0 10px; font-size: 0.8125rem; color: var(--color-text-muted); }
	.wave { margin: 0 0 14px; }
	.wave svg { display: block; width: 100%; height: 72px; }
	.wave figcaption { font-size: 0.6875rem; color: var(--color-text-muted); margin-top: 4px; }
	.band {
		fill: color-mix(in srgb, var(--color-primary) calc(85% - var(--i) * 12%), transparent);
		stroke: var(--color-bg); stroke-width: 0.6;
		transition: d 0.6s cubic-bezier(.22, 1, .36, 1);
		animation: breathe 6s ease-in-out infinite;
		animation-delay: calc(var(--i) * -1s);
		transform-origin: 50% 100%;
	}
	@keyframes breathe { 50% { transform: scaleY(0.94); } }
	@media (prefers-reduced-motion: reduce) { .band { animation: none; transition: none; } }

	.empty { color: var(--color-text-muted); text-align: center; padding: 24px 0; font-size: 0.875rem; }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	.crow { display: flex; align-items: center; gap: 6px; min-width: 0; }
	.rank { flex: none; width: 30px; display: flex; flex-direction: column; align-items: center; gap: 1px; }
	.num { font-size: 0.9375rem; font-weight: 700; font-variant-numeric: tabular-nums; }
	.mv { display: inline-flex; align-items: center; font-size: 0.625rem; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
	.mv.up { color: var(--color-primary); }
	.mv.down { color: var(--color-danger-text); }
	.mv.new { color: var(--color-primary); text-transform: uppercase; letter-spacing: 0.02em; }
	/* phone-first room for the title: a smaller cover (SongRow's own --cover-scale knob) */
	.song { flex: 1; min-width: 0; --cover-scale: 0.75; }
	@media (min-width: 640px) { .song { --cover-scale: 1; } }
	/* the momentum line sits ON the pill's column (stacked), so the pair costs one 44px column */
	.side { flex: none; display: flex; flex-direction: column; align-items: center; gap: 2px; }
	@media (min-width: 640px) { .side { flex-direction: row; gap: 6px; } }
	/* phone-first: a 32px sparkline leaves the title its room at 320px (NO STRETCH); wider at sm+ */
	.spark { width: 40px; height: 16px; overflow: visible; }
	@media (min-width: 640px) { .spark { width: 56px; } }
	.spark path { fill: none; stroke: var(--color-primary); stroke-width: 1.6; stroke-linejoin: round; stroke-linecap: round; transition: d 0.6s; }
	.spark.seed path { stroke: var(--color-text-muted); stroke-dasharray: 2 2; }
	.divider { margin: 18px 0 2px; font-size: 0.8125rem; font-weight: 700; color: var(--color-text-muted); text-transform: none; }
	.note { margin: 0 0 8px; font-size: 0.75rem; color: var(--color-text-muted); }
</style>
