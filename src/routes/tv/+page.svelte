<script lang="ts">
	// /tv — OpenMusic on the big screen (dawn-tv-big-screen, route 2 "Foundation").
	//
	// Hector 2026-11-19: after the phone, Dawn's next screen is every smart TV. This is the
	// 10-foot web UI the route map puts at the centre — one page every TV shell reuses (a TV
	// browser, the Android TV / Google TV APK via the leanback launcher, later Tizen / webOS
	// packaging). Roku has no browser, so a Roku household plays from the phone and AirPlays
	// (route 1) until the native channel (route 4) exists; the footer says so.
	//
	// Rules of the 10-foot room:
	// - NO touch, NO pointer: every control is reachable with the D-pad, OK and Back. Focus
	//   moves spatially (services/tv-nav.ts pickNext — pure + node-tested) and is drawn as a
	//   big ring + lift, because TV browsers draw no focus ring of their own.
	// - Big type, overscan-safe margins (5vw / 5vh), full-contrast text.
	// - The page lives OUTSIDE the (app) group so none of the phone chrome (tab bar, Nowbar,
	//   sheets) is mounted, but INSIDE the root layout, so it drives the one app-wide <audio>
	//   and the same player store — nothing about playback is forked for TV.
	// - Data is the phone app's own: the five free 2026 packs (zero network to list; each OK
	//   resolves through playStub, exactly like the pack pages) and the same searchAll().
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { player } from '$lib/stores/player.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { library } from '$lib/stores/library.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { t } from '$lib/i18n';
	import { searchAll } from '$lib/services/catalog';
	import { nameStub } from '$lib/services/similar';
	import { coverGradient } from '$lib/services/cover-gradient';
	import { progressFraction } from '$lib/services/car-mode';
	import { keyToAction, pickNext, TV_OPTOUT_KEY, type TvDirection } from '$lib/services/tv-nav';
	import CoverArt from '$lib/components/CoverArt.svelte';
	import type { Track } from '$lib/sources/types';
	import type { QueueContext } from '$lib/config/defaults';
	import { CANTOPOP_2026, PACK_META, type PackSong } from '$lib/data/cantopop-2026';
	import { MANDOPOP_2026, PACK_META_MANDOPOP_2026 } from '$lib/data/mandopop-2026';
	import { KPOP_2026, PACK_META_KPOP_2026 } from '$lib/data/kpop-2026';
	import { JPOP_2026, PACK_META_JPOP_2026 } from '$lib/data/jpop-2026';
	import { WESTERN_2026, PACK_META_WESTERN_2026 } from '$lib/data/western-2026';
	import { Play, Pause, Loader, SkipBack, SkipForward, Search, Smartphone } from '@lucide/svelte';

	const SHELF_LEN = 20;
	type Shelf = { id: QueueContext; title: string; songs: PackSong[] };
	const packs: Shelf[] = [
		{ id: 'cantopop-2026', title: PACK_META.title, songs: CANTOPOP_2026 },
		{ id: 'mandopop-2026', title: PACK_META_MANDOPOP_2026.title, songs: MANDOPOP_2026 },
		{ id: 'kpop-2026', title: PACK_META_KPOP_2026.title, songs: KPOP_2026 },
		{ id: 'jpop-2026', title: PACK_META_JPOP_2026.title, songs: JPOP_2026 },
		{ id: 'western-2026', title: PACK_META_WESTERN_2026.title, songs: WESTERN_2026 }
	];
	const shelves: Shelf[] = packs.map((s) => ({ ...s, songs: s.songs.slice(0, SHELF_LEN) }));

	let root: HTMLElement;
	let searchInput: HTMLInputElement;
	let query = $state('');
	let searching = $state(false);
	let searched = $state(false);
	let results = $state<Track[]>([]);
	let searchGen = 0;

	const np = $derived(player.current ?? player.pendingTrack);
	const cover = $derived(player.displayCover ?? np?.cover ?? null);
	const frac = $derived(progressFraction(player.currentTime, player.duration));

	function packQueue(list: PackSong[], at: number, real: Track): Track[] {
		return list
			.map((s, i) => (i === at ? real : nameStub(s.artist, s.title)))
			.filter((tr): tr is Track => tr !== null);
	}

	async function playPackSong(shelf: Shelf, i: number) {
		const s = shelf.songs[i];
		const first = await player.playStub(s.artist, s.title, undefined, shelf.id, { sameList: true });
		if (first) player.setListQueue(packQueue(shelf.songs, i, first), shelf.id);
	}

	function playResult(i: number) {
		const tr = results[i];
		if (!tr) return;
		player.setListQueue(results, 'search');
		void player.play(tr, { fresh: true, context: 'search' });
	}

	async function runSearch() {
		const q = query.trim();
		if (!q) return;
		const gen = ++searchGen;
		searching = true;
		try {
			const r = await searchAll(q);
			if (gen !== searchGen) return;
			results = r.interleaved.slice(0, 24);
		} catch {
			if (gen !== searchGen) return;
			results = [];
		} finally {
			if (gen === searchGen) {
				searching = false;
				searched = true;
			}
		}
		await tick();
		focusFirst('[data-tv-row="results"] [data-tv-focus]');
	}

	function phoneLayout() {
		try {
			localStorage.setItem(TV_OPTOUT_KEY, '1');
		} catch {
			/* storage blocked — the ?tv=0 in the URL still holds for this visit */
		}
		void goto('/?tv=0');
	}

	function focusables(): HTMLElement[] {
		return Array.from(root.querySelectorAll<HTMLElement>('[data-tv-focus]')).filter(
			(el) => !(el as HTMLButtonElement).disabled
		);
	}

	function focusEl(el: HTMLElement | null | undefined) {
		if (!el) return;
		el.focus({ preventScroll: true });
		el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
	}

	function focusFirst(selector: string) {
		focusEl(root.querySelector<HTMLElement>(selector));
	}

	function move(dir: TvDirection): boolean {
		const all = focusables();
		const cur = document.activeElement as HTMLElement | null;
		if (!cur || !all.includes(cur)) {
			focusEl(all[0]);
			return true;
		}
		const others = all.filter((el) => el !== cur);
		const i = pickNext(cur.getBoundingClientRect(), others.map((el) => el.getBoundingClientRect()), dir);
		if (i >= 0) focusEl(others[i]);
		return true; // a TV arrow never scrolls the page by itself
	}

	function onKey(e: KeyboardEvent) {
		const inText = e.target instanceof HTMLInputElement;
		const action = keyToAction(e, inText);
		if (!action) return;
		switch (action) {
			case 'up':
			case 'down':
			case 'left':
			case 'right':
				if (move(action)) e.preventDefault();
				return;
			case 'select':
				// OK clicks the focused control ourselves: several TV browsers (older Tizen /
				// webOS, some HbbTV) do not turn the remote's OK into a click. The search box
				// keeps its native Enter → form submit.
				if (e.target instanceof HTMLButtonElement) {
					e.preventDefault();
					e.target.click();
				}
				return;
			case 'back':
				if (inText) {
					e.preventDefault();
					focusFirst('[data-tv-row] [data-tv-focus]');
				} else if (results.length || searched) {
					e.preventDefault();
					results = [];
					searched = false;
					focusEl(searchInput);
				}
				return;
			case 'playpause':
				e.preventDefault();
				player.toggle();
				return;
			case 'play':
				e.preventDefault();
				if (!player.playing) player.toggle();
				return;
			case 'pause':
				e.preventDefault();
				if (player.playing) player.toggle();
				return;
			case 'next':
			case 'forward':
				e.preventDefault();
				player.next();
				return;
			case 'prev':
			case 'rewind':
				e.preventDefault();
				player.prev();
				return;
		}
	}

	onMount(() => {
		settings.load();
		library.load();
		document.documentElement.classList.add('tv-mode');
		focusFirst('[data-tv-row] [data-tv-focus]');
		return () => document.documentElement.classList.remove('tv-mode');
	});
</script>

<svelte:head>
	<title>OpenMusic {t('tv.title')}</title>
</svelte:head>

<svelte:window onkeydown={onKey} />

<main class="tv" bind:this={root} data-testid="tv-root">
	<header class="tv-top">
		<h1 class="tv-brand">OpenMusic <span>{t('tv.title')}</span></h1>
		<form
			class="tv-search"
			role="search"
			onsubmit={(e) => {
				e.preventDefault();
				void runSearch();
			}}
		>
			<Search size={36} aria-hidden="true" />
			<input
				bind:this={searchInput}
				bind:value={query}
				data-tv-focus
				type="search"
				enterkeyhint="search"
				aria-label={t('nav.search')}
				placeholder={t('tv.searchHint')}
			/>
		</form>
		<button type="button" class="tv-btn tv-phone" data-tv-focus onclick={phoneLayout}>
			<Smartphone size={30} aria-hidden="true" />
			<span>{t('tv.phoneLayout')}</span>
		</button>
	</header>

	<section class="tv-np" aria-live="polite">
		<div class="tv-np-art" style:background-image={coverGradient(np ? `${np.artist}${np.title}` : 'openmusic')}>
			{#if cover}<CoverArt src={cover} song={np} />{/if}
		</div>
		<div class="tv-np-meta">
			{#if np}
				<p class="tv-np-title">{names.dnTitle(np.title ?? '', np.artist ?? '')}</p>
				<p class="tv-np-artist">{names.dnArtist(np.artist ?? '')}</p>
			{:else}
				<p class="tv-np-title">{t('tv.idle')}</p>
			{/if}
			<div class="tv-prog" class:indet={player.loading}><i style:width={`${frac * 100}%`}></i></div>
			<div class="tv-np-ctrl">
				<button
					type="button"
					class="tv-btn tv-round"
					data-tv-focus
					aria-label={t('nowplaying.previous')}
					disabled={!np}
					onclick={() => player.prev()}><SkipBack size={40} /></button
				>
				<button
					type="button"
					class="tv-btn tv-round tv-play"
					data-tv-focus
					data-testid="tv-playpause"
					aria-label={t('nowplaying.playPause')}
					disabled={!np}
					onclick={() => player.toggle()}
				>
					{#if player.loading}<Loader size={48} />{:else if player.playing}<Pause size={48} />{:else}<Play size={48} />{/if}
				</button>
				<button
					type="button"
					class="tv-btn tv-round"
					data-tv-focus
					aria-label={t('nowplaying.next')}
					disabled={!np}
					onclick={() => player.next()}><SkipForward size={40} /></button
				>
			</div>
		</div>
	</section>

	{#if searching || searched}
		<section class="tv-shelf" data-tv-row="results">
			<h2>{t('tv.results')}{searching ? ' …' : ''}</h2>
			{#if !searching && !results.length}
				<p class="tv-empty">{t('tv.noResults')}</p>
			{/if}
			<div class="tv-row">
				{#each results as tr, i (tr.uid)}
					<button type="button" class="tv-tile" data-tv-focus onclick={() => playResult(i)}>
						<span class="tv-tile-art" style:background-image={coverGradient(`${tr.artist}${tr.title}`)}>
							{#if tr.cover}<CoverArt src={tr.cover} heal={tr} />{/if}
						</span>
						<span class="tv-tile-title">{names.dnTitle(tr.title, tr.artist)}</span>
						<span class="tv-tile-artist">{names.dnArtist(tr.artist)}</span>
					</button>
				{/each}
			</div>
		</section>
	{/if}

	{#each shelves as shelf (shelf.id)}
		<section class="tv-shelf" data-tv-row={shelf.id}>
			<h2>{names.zhLock(shelf.title)}</h2>
			<div class="tv-row">
				{#each shelf.songs as s, i (`${s.artist}|${s.title}`)}
					<button type="button" class="tv-tile" data-tv-focus onclick={() => playPackSong(shelf, i)}>
						<span class="tv-tile-art" style:background-image={coverGradient(`${s.artist}${s.title}`)}>
							<span class="tv-tile-rank">{i + 1}</span>
						</span>
						<span class="tv-tile-title">{names.dnTitle(s.title, s.artist)}</span>
						<span class="tv-tile-artist">{names.dnArtist(s.artist)}</span>
					</button>
				{/each}
			</div>
		</section>
	{/each}

	<footer class="tv-foot">{t('tv.castHint')}</footer>
</main>

<style>
	/* 10-foot tokens: sizes scale with the viewport so 720p, 1080p and 4K TVs all read the
	   same from the sofa; the base unit (--u) is 1/100 of the viewport height. */
	.tv {
		--u: 1vh;
		--gutter-x: 5vw;
		--gutter-y: 5vh;
		--tile: calc(var(--u) * 22);
		--ring: #ffffff;
		min-height: 100vh;
		box-sizing: border-box;
		padding: var(--gutter-y) var(--gutter-x);
		background: var(--color-bg, #0b0b0f);
		color: var(--color-text, #f5f5f7);
		font-size: calc(var(--u) * 2.6);
		overflow-x: hidden;
	}
	:global(html.tv-mode),
	:global(html.tv-mode body) {
		background: var(--color-bg, #0b0b0f);
		cursor: none;
	}
	.tv-top {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 3);
	}
	.tv-brand {
		margin: 0;
		font-size: calc(var(--u) * 4.4);
		font-weight: 800;
		white-space: nowrap;
	}
	.tv-brand span {
		color: var(--color-accent, #a78bfa);
	}
	.tv-search {
		flex: 1;
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 1.5);
		padding: 0 calc(var(--u) * 2);
		border-radius: calc(var(--u) * 4);
		background: rgba(255, 255, 255, 0.08);
	}
	.tv-search input {
		flex: 1;
		min-width: 0;
		height: calc(var(--u) * 8);
		border: 0;
		outline: none;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: calc(var(--u) * 3);
	}
	.tv-search:focus-within {
		box-shadow: 0 0 0 calc(var(--u) * 0.6) var(--ring);
	}
	.tv-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: calc(var(--u) * 1);
		border: 0;
		background: rgba(255, 255, 255, 0.1);
		color: inherit;
		font: inherit;
		border-radius: calc(var(--u) * 4);
		padding: calc(var(--u) * 1.6) calc(var(--u) * 3);
		transition: transform 120ms ease, box-shadow 120ms ease;
	}
	.tv-btn:disabled {
		opacity: 0.35;
	}
	.tv [data-tv-focus]:focus {
		outline: none;
	}
	.tv-btn:focus,
	.tv-tile:focus {
		box-shadow: 0 0 0 calc(var(--u) * 0.6) var(--ring);
		transform: scale(1.06);
	}
	.tv-np {
		display: flex;
		align-items: center;
		gap: calc(var(--u) * 4);
		margin: calc(var(--u) * 4) 0;
	}
	.tv-np-art {
		position: relative;
		flex: none;
		width: calc(var(--u) * 26);
		height: calc(var(--u) * 26);
		border-radius: calc(var(--u) * 2);
		overflow: hidden;
		background-size: cover;
	}
	.tv-np-meta {
		flex: 1;
		min-width: 0;
	}
	.tv-np-title {
		margin: 0;
		font-size: calc(var(--u) * 5.2);
		font-weight: 800;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tv-np-artist {
		margin: calc(var(--u) * 0.8) 0 0;
		font-size: calc(var(--u) * 3.2);
		opacity: 0.85;
	}
	.tv-prog {
		height: calc(var(--u) * 0.6);
		margin: calc(var(--u) * 2.4) 0;
		border-radius: 99px;
		background: rgba(255, 255, 255, 0.15);
		overflow: hidden;
	}
	.tv-prog i {
		display: block;
		height: 100%;
		background: var(--color-accent, #a78bfa);
	}
	.tv-prog.indet i {
		width: 30% !important;
		animation: tv-indet 1.2s linear infinite;
	}
	@keyframes tv-indet {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(340%);
		}
	}
	.tv-np-ctrl {
		display: flex;
		gap: calc(var(--u) * 2.5);
	}
	.tv-round {
		width: calc(var(--u) * 10);
		height: calc(var(--u) * 10);
		padding: 0;
		border-radius: 50%;
	}
	.tv-play {
		width: calc(var(--u) * 12);
		height: calc(var(--u) * 12);
		background: var(--color-accent, #a78bfa);
		color: #0b0b0f;
	}
	.tv-shelf h2 {
		margin: calc(var(--u) * 3) 0 calc(var(--u) * 1.5);
		font-size: calc(var(--u) * 3.4);
	}
	.tv-row {
		display: flex;
		gap: calc(var(--u) * 2.4);
		overflow-x: auto;
		overflow-y: visible;
		padding: calc(var(--u) * 1.4);
		margin: calc(var(--u) * -1.4);
		scrollbar-width: none;
	}
	.tv-row::-webkit-scrollbar {
		display: none;
	}
	.tv-tile {
		flex: none;
		width: var(--tile);
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: calc(var(--u) * 0.6);
		border: 0;
		padding: 0 0 calc(var(--u) * 1);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		border-radius: calc(var(--u) * 1.6);
		transition: transform 120ms ease, box-shadow 120ms ease;
	}
	.tv-tile-art {
		position: relative;
		width: var(--tile);
		height: var(--tile);
		border-radius: calc(var(--u) * 1.6);
		overflow: hidden;
		background-size: cover;
	}
	.tv-tile-rank {
		position: absolute;
		left: calc(var(--u) * 1.4);
		bottom: calc(var(--u) * 0.6);
		font-size: calc(var(--u) * 7);
		font-weight: 900;
		opacity: 0.55;
	}
	.tv-tile-title,
	.tv-tile-artist {
		width: 100%;
		padding: 0 calc(var(--u) * 0.6);
		box-sizing: border-box;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tv-tile-title {
		font-weight: 700;
	}
	.tv-tile-artist {
		font-size: calc(var(--u) * 2.2);
		opacity: 0.8;
	}
	.tv-empty {
		font-size: calc(var(--u) * 2.6);
		opacity: 0.8;
	}
	.tv-foot {
		margin-top: calc(var(--u) * 5);
		font-size: calc(var(--u) * 2.2);
		opacity: 0.75;
	}
	@media (prefers-reduced-motion: reduce) {
		.tv-btn,
		.tv-tile {
			transition: none;
		}
		.tv-btn:focus,
		.tv-tile:focus {
			transform: none;
		}
		.tv-prog.indet i {
			animation: none;
		}
	}
</style>
