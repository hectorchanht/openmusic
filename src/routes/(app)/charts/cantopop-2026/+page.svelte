<script lang="ts">
	// 2026 廣東歌年選 — the free Cantopop pack (Hector 2026-10-10: free for everyone, no paywall).
	// A static curated list; each row is a stub that resolves through the normal multi-source
	// search on tap (the charts/top stub pattern), so the pack ships no audio of its own.
	import PageHeader from '$lib/components/PageHeader.svelte';
	import VirtualList from '$lib/components/VirtualList.svelte';
	import SongRow from '$lib/components/SongRow.svelte';
	import TrackMenu from '$lib/components/TrackMenu.svelte';
	import YearSelector from '$lib/components/YearSelector.svelte';
	import { CANTOPOP_2026, PACK_META, type PackSong } from '$lib/data/cantopop-2026';
	import { resolveStub } from '$lib/services/discovery';
	import { nameStub } from '$lib/services/similar';
	import { shuffle } from '$lib/services/shuffle';
	import { player } from '$lib/stores/player.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { Play, Shuffle, Download } from '@lucide/svelte';
	import { downloadAlbum as downloadPackTracks } from '$lib/services/download-album';
	// quick-261023-bulklock: bulk ZIP downloads are a supporter perk.
	import { goto } from '$app/navigation';
	// quick-261010-posthog: pack_download_started when the supporter bulk-download begins.
	import { track } from '$lib/posthog';
	import type { Track } from '$lib/sources/types';

	function stubTrack(s: PackSong): Track {
		return {
			uid: '',
			source: 'netease',
			songid: '',
			title: s.title,
			artist: s.artist,
			album: '',
			cover: null,
			audioUrl: null,
			lrc: null,
			lrcUrl: null,
			detailsLoaded: false,
			quality: null,
			qualityLabel: null,
			keyword: '',
			displayIndex: 0
		};
	}

	async function play(s: PackSong) {
		const tr = await player.tapStub(s.artist, s.title, undefined, 'cantopop-2026');
		// quick-261103-tapsplice (Hector 2026-11-03): a row tap is a song tap, not a list start — it splices
		// into the listener's queue (played history kept), exactly like a Related tap.
		// The pack installs only from the Play / Shuffle buttons. Supersedes the
		// quick-261024-sets row-tap install.
		if (tr === null && player.pendingTrack == null) toast.show(t('home.unplayable'));
	}

	// quick-261010-soy2: header actions — Play the pack from the top, Shuffle the pack.
	// quick-261015-playall: the pack installs as lazy name-only stub tracks (zero network;
	// they resolve when they reach the front).
	// quick-261024-sets (Hector 2026-10-24): NO sameList pin any more — the install is unpinned, so the
	// Up-next sourcing setting decides what Up Next becomes: 'generated' (the default for
	// every non-album/artist context) regenerates the tail from the first song; a user who
	// set this pack's context to 'same-list' in Settings → Playback keeps the whole pack.
	function packQueue(list: PackSong[], at = -1, real: Track | null = null): Track[] {
		return list
			.map((s, i) => (i === at && real ? real : nameStub(s.artist, s.title)))
			.filter((tr): tr is Track => tr !== null);
	}
	// quick-261031-scope (Hector 2026-10-31): the pack's Play / Shuffle BUTTONS are scoped to
	// the pack again — playStub gets { sameList: true }, so Up Next IS this pack (in order /
	// shuffled) whatever the sourcing setting says. Row taps stay unpinned (sets stands).
	async function playAll() {
		const list = CANTOPOP_2026;
		if (!list.length) return;
		// conv-445: start the first PLAYABLE song (a dead one hands over); the tail stays lazy stubs.
		const hit = await player.playFirstPlayable(list, undefined, 'cantopop-2026', { sameList: true });
		if (hit) player.setListQueue(packQueue(list.slice(hit.index), 0, hit.track), 'cantopop-2026');
		else if (player.pendingTrack == null) toast.show(t('home.unplayable'));
	}
	async function shufflePlay() {
		// quick-261015-shuffleall: Shuffle starts from a shuffled COPY (NOT
		// player.toggleShuffle() — that only reorders the tail and is a no-op when shuffle
		// is already on). quick-261024-sets: the shuffled pack installs unpinned, same as Play.
		const shuffled = shuffle(CANTOPOP_2026);
		if (!shuffled.length) return;
		// conv-445: start the first PLAYABLE song (a dead one hands over); the tail stays lazy stubs.
		const hit = await player.playFirstPlayable(shuffled, undefined, 'cantopop-2026', { sameList: true });
		if (hit) player.setListQueue(packQueue(shuffled.slice(hit.index), 0, hit.track), 'cantopop-2026');
		else if (player.pendingTrack == null) toast.show(t('home.unplayable'));
	}

	// quick-261023-chartfree: chart packs stay free for everyone (Hector).
	let downloading = $state(false);
	async function downloadAll() {
		if (downloading) return;
		downloading = true;
		// quick-261010-posthog: a real bulk download is starting.
		track('pack_download_started', { pack: 'cantopop-2026' });
		try {
			// Resolve all stubs (4 concurrent), then bulk-download as a zip named for the pack.
			const stubs = CANTOPOP_2026.map((s) => ({ artist: s.artist, title: s.title }));
			const out: (Track | null)[] = new Array(stubs.length).fill(null);
			let next = 0;
			async function worker() {
				while (next < stubs.length) {
					const i = next++;
					try {
						out[i] = await resolveStub(stubs[i].artist, stubs[i].title);
					} catch {
						out[i] = null;
					}
				}
			}
			await Promise.all([worker(), worker(), worker(), worker()]);
			const resolved = out.filter((tr): tr is Track => tr !== null);
			if (!resolved.length) {
				toast.show(t('home.unplayable'));
				return;
			}
			await downloadPackTracks(resolved, { artist: 'OpenMusic', album: t('pack.title.cantopop') });
		} finally {
			downloading = false;
		}
	}

	let menuTrack = $state<Track | null>(null);
	let menuOpen = $state(false);
	let menuLoading = $state(false);
	let menuGen = 0;
	async function openMenu(s: PackSong) {
		const gen = ++menuGen;
		menuTrack = stubTrack(s);
		menuLoading = true;
		menuOpen = true;
		const tr = await resolveStub(s.artist, s.title);
		if (gen !== menuGen || !menuOpen) return; // superseded / closed mid-resolve
		if (tr) {
			menuTrack = tr;
			menuLoading = false;
		} else {
			// quick-261115-uex: a miss keeps the menu OPEN on the stub (uid-less cells disable
			// themselves) — closing it made the menu of an unplayable song vanish on tap.
			menuLoading = false;
		}
	}
</script>

<PageHeader backLabel={t('common.back')} showSettings />

<!-- Year picker: scrollable year pills; other years open the songs-of-year hub route. -->
<YearSelector region="cantopop" year={2026} />

<header class="hero">
	<h1>{t('pack.title.cantopop')}</h1>
	<p class="sub">{PACK_META.titleEn} · {CANTOPOP_2026.length} {t('pack.songs')}</p>
	<p class="desc">{t('pack.desc', { region: t('region.cantopop') })}</p>
	<!-- quick-261010-soy2: Play / Shuffle action bar (album-page visual language). -->
	<!-- quick-261010-soy4: Download button BEFORE Play (tip-jar supporters only). -->
	<div class="actions">
		<button
			type="button"
			class="act download"
			aria-label="Download all"
			title="Download all"
			onclick={downloadAll}
			disabled={downloading}
			use:tapBounce
		>
			<Download size={20} />
		</button>
		<button
			type="button"
			class="act play"
			aria-label={t('pack.play')}
			title={t('pack.play')}
			onclick={playAll}
			use:tapBounce
		>
			<Play size={22} fill="currentColor" />
		</button>
		<button
			type="button"
			class="act"
			aria-label={t('pack.shuffle')}
			title={t('pack.shuffle')}
			onclick={shufflePlay}
			use:tapBounce
		>
			<Shuffle size={20} />
		</button>
	</div>
</header>

<ul class="list">
	<VirtualList items={CANTOPOP_2026} rowHeight={96} key={(s) => s.artist + s.title}>
				{#snippet row(s)}
		<li>
			<SongRow
				track={stubTrack(s)}
				smartArtist
				resolve={() => resolveStub(s.artist, s.title).catch(() => null)}
				onplay={() => play(s)}
				onrequestmenu={() => openMenu(s)}
			/>
		</li>
	{/snippet}
			</VirtualList>
</ul>

<TrackMenu track={menuTrack} open={menuOpen} loading={menuLoading} onclose={() => (menuOpen = false)} />
<style>
	.hero {
		padding: 24px 16px 8px;
		text-align: center;
	}
	.hero h1 {
		font-size: calc(1.6rem * var(--fs-title, 1));
		margin: 0;
	}
	.sub {
		color: var(--color-text-muted);
		font-size: 0.85rem;
		margin: 6px 0 0;
	}
	.desc {
		color: var(--color-text-muted);
		font-size: 0.8rem;
		margin: 4px 0 0;
	}
	/* quick-261010-soy2: Play / Shuffle action bar (album-page visual language). */
	.actions {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 16px;
		margin-top: 16px;
	}
	.act {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text);
		cursor: pointer;
	}
	.act.play {
		width: 56px;
		height: 56px;
		background: var(--color-primary);
		border-color: var(--color-primary);
		color: var(--color-on-primary); /* quick-261102-rrb */
	}
	.act.download {
		border-color: var(--color-primary);
		color: var(--color-primary);
	}
	.act.download:disabled {
		opacity: 0.5;
		cursor: wait;
	}
	.list {
		list-style: none;
		margin: 12px 0 0;
		padding: 0 8px 32px;
	}
	.list li {
		margin: 0;
	}
</style>
