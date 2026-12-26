<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { navigating } from '$app/state';
	import { Search, Settings, RotateCw, ChevronRight, MoreVertical, LayoutGrid, Car, Users, BookHeadphones, Drama, ScrollText, Mic, MessagesSquare, Baby, Theater } from '@lucide/svelte';
	import Logo from '$lib/components/Logo.svelte';
	import ShelfChevrons from '$lib/components/ShelfChevrons.svelte';
	import SponsoredStrip from '$lib/components/SponsoredStrip.svelte';
	// quick-261118-free: the slim "Free forever" band → /free (after the first shelf) + footer link.
	import FreeBand from '$lib/components/FreeBand.svelte';
	// quick-261222-deepguide: the dismissible deep-features guide under the search pill.
	import DeepGuide from '$lib/components/DeepGuide.svelte';
	import { firstShelfId } from '$lib/services/free-page';
	import { buildDiversePicks } from '$lib/services/picks';
	import { dedupeShelfList } from '$lib/services/dedupe';
	import { foldArtistName } from '$lib/sync/merge-logic';
	import { buildRadio, reseedRadio } from '$lib/services/radio';
	import type { QueueContext } from '$lib/config/defaults';
	import {
		getChartTopTracks,
		getChartTopArtists,
		getTagTopTracks,
		getGeoTopTracks,
		type DiscoveryTrack,
		type DiscoveryArtist
	} from '$lib/services/lastfm';
	import {
		mapWithConcurrency,
		shuffle,
		pickRandomPage,
		resolveStub,
		DISCOVERY_TAGS,
		DISCOVERY_COUNTRIES
	} from '$lib/services/discovery';
	import {
		resolveSectionOrder,
		resolveSubset,
		clampShelfSize,
		resolveSectionDensity,
		resolveChartRegion,
		resolveExtraRegions,
		resolveChartGenres,
		CHART_SECTIONS,
		CLASSIC_SECTIONS,
		type HomeSectionId,
		type HomeDensity
	} from '$lib/services/home-layout';
	import {
		planChartShelves,
		poolKey,
		genrePoolKey,
		samplePicks,
		regionLabel,
		chartAlbumHref,
		CHART_GENRE_LABEL,
		HOME_CACHE_KEY,
		LEGACY_HOME_CACHE_KEYS,
		POOL_STALE_MS,
		type ChartTask
	} from '$lib/services/home-charts';
	import { fetchChartPool } from '$lib/services/charts';
	import type { ChartAlbum } from '$lib/services/chart-parse';
	// quick-261010-soy: the curated Songs of the Year shelf (v1: Cantopop 2026 pack).
	import { CANTOPOP_2026 } from '$lib/data/cantopop-2026';
	// quick-261010-soy3: the other regional packs.
	import { MANDOPOP_2026 } from '$lib/data/mandopop-2026';
	import { KPOP_2026 } from '$lib/data/kpop-2026';
	import { JPOP_2026 } from '$lib/data/jpop-2026';
	import { WESTERN_2026 } from '$lib/data/western-2026';
	// quick-261006-o9u: shelf tiles now go through sizedCover (mzstatic + dzcdn) instead of
	// resizeMzstatic alone — the resolver stores 400px/500px masters and tiles paint ≤ ~140px.
	import { sizedCover, TILE_COVER_PX } from '$lib/services/cover-size';
	import { settings } from '$lib/stores/settings.svelte';
	// quick-261116-carmode: the Car Mode entry button (below) flips this store.
	import { carMode } from '$lib/stores/car-mode.svelte';
	import { deezerChart } from '$lib/services/deezer';
	// quick-261214-fans / books-home: Fans chart + long-form entrances.
	import { fetchFansChart, readCachedFansChart, formatFans, type FansArtist } from '$lib/services/fans-chart';
	import { BOOK_GENRES, fetchBookShelf, readCachedBookShelf, type BookGenre, type BookShelfSeries } from '$lib/services/books-shelf';
	import { HOME_ENTRANCES, type HomeEntrance } from '$lib/services/home-entrances';
	// feat/home-audio-entrances: entrance id → glyph (one icon language, Lucide).
	const ENTRANCE_ICONS: Record<HomeEntrance['id'], typeof Users> = {
		'fans-chart': Users,
		audiobooks: BookHeadphones,
		'radio-drama': Drama,
		storytelling: ScrollText,
		podcast: Mic,
		crosstalk: MessagesSquare,
		'kids-stories': Baby,
		'cantonese-opera': Theater
	};
	import { backfillCovers, backfillArtistCovers } from '$lib/services/cover-backfill';
	import { lazyCover } from '$lib/actions/lazyCover';
import { pickRowCover } from '$lib/services/row-cover';
import { markCoverUrlDead } from '$lib/services/dead-cover-urls';
	// quick-260615-hep: read covers through the GLOBAL reactive signal so a cover landing anywhere
	// (now-playing, lazyCover, backfill) repaints homepage tiles live; read uid-first for Track rows.
	import {
		coverVersion,
		readCoverByUidOrName,
		// quick-260915-w4f: the user's pinned cover. These home reads put track.cover FIRST, so a pin
		// folded only into the cache read would lose on every one of them.
		// Phase 40 D-14: readChosenCover — the pin, then the crowd pick — replaces readPinnedCover.
		readChosenCover,
		readArtistCover,
		bumpCoverVersion
	} from '$lib/stores/cover-version.svelte';
	import { decodeShare } from '$lib/services/share';
	// 38-D-12: the legacy `?play=` decoder lands here. A static import is correct on THIS page — it
	// already imports the player store at module top (it is not an SSR landing surface); the
	// lazy-import-inside-onMount contract is specific to the two /song/* routes.
	import { arriveTrack } from '$lib/services/share-arrival';
	import { player } from '$lib/stores/player.svelte';
	import { library } from '$lib/stores/library.svelte';
	import { displayQualityLabel } from '$lib/services/display-quality';
	import { history as playHistory } from '$lib/stores/history.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { t, type TranslationKey } from '$lib/i18n';
	import { longpress } from '$lib/actions/longpress';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { dragScroll } from '$lib/actions/dragScroll';
	import { marquee } from '$lib/actions/marquee';
	import TrackMenu from '$lib/components/TrackMenu.svelte';
	import CompactRow from '$lib/components/CompactRow.svelte';
	import CoverArt from '$lib/components/CoverArt.svelte';
	import CompactPager from '$lib/components/CompactPager.svelte';
	import HomeGridPager from '$lib/components/HomeGridPager.svelte';
	// quick-261102-syk: the placeholder grid uses the same column/row maths as HomeGridPager.
	import { gridColumns, gridRowsPerPage } from '$lib/components/shelf-scroll';
	import PageOg from '$lib/components/PageOg.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import type { PageData } from './$types';
	import type { Track } from '$lib/sources/types';
	import { coverGradient } from '$lib/services/cover-gradient';

	// `data.og` comes from the universal +page.ts load: non-null when this is a shared-song link
	// (`/?play=<token>`), so the shared song gets a crawler-correct OG card in the SSR HTML (GLN-4).
	let { data }: { data: PageData } = $props();

	let menuTrack = $state<Track | null>(null);
	let menuOpen = $state(false);
	// quick-261102-syk: measured content width of a shelf placeholder (every placeholder shares the
	// same width, so one variable is enough); 0 before first measure → gridColumns falls back to 3.
	let phWidth = $state(0);

	const PICK_COUNT = 9;
	// w87: items-per-shelf is now the user setting (clampShelfSize(settings.homeShelfSize)),
	// read inside refresh(); the old hardcoded PER_SHELF=18 is gone (18 is still the default).
	const FANOUT_CAP = 4; // ≤4 in-flight tag/country shelf fetches (Pitfall 11 / DISCO-04)
	// Bumped to v2: the cache now holds the four Last.fm discovery shelves (D-01/D-02),
	// not the flat v1 buildDiversePicks list. A stale v1 entry is simply ignored.
	// w87: the cache is keyed by HOME_CACHE_KEY ONLY (NOT by the home-layout config). A config
	// change (subset / shelf size) is reconciled by the background refresh(false,true) that
	// runs after applyCache — it re-fetches with the CURRENT config and overwrites the cache,
	// so the next paint reflects the change without adding config to the key.
	// 39-D-26: v3 (HOME_CACHE_KEY, shared with the settings Clear-picks button) adds the chart
	// POOLS (≤ POOL_CAP rows per key) and the sampled PICKS (indices into each pool). A v2 blob is
	// not migrated — loadCache rejects it, which simply forces one cold refresh; saveCache removes
	// the legacy keys.

	// A labelled tag/country row paired with its heading.
	type Shelf = { label: string; tracks: DiscoveryTrack[] };
	/** Chart pools by pool key (poolKey / genrePoolKey), one map per item shape. */
	type ChartPools = {
		songs: Record<string, DiscoveryTrack[]>;
		artists: Record<string, DiscoveryArtist[]>;
		albums: Record<string, ChartAlbum[]>;
	};
	// Versioned cache payload: the chart pools + picks, the four classic shelves + the fallback flag.
	// `cfg` (stamped by saveCache) is a signature of the home-layout config the shelves were
	// built with (shelf size + selected tag/country subset). On reload we only background-
	// revalidate when it DIFFERS from the current config — so a Randomize arrangement survives a
	// refresh instead of being clobbered by a fresh page-1 fetch (a non-randomize revalidate is
	// deterministic page 1, so skipping it when config is unchanged loses nothing).
	type ShelfCache = {
		v: 3;
		/** When the pools were fetched — drives the silent POOL_STALE_MS revalidate (39-D-32). */
		fetchedAt: number;
		pools: ChartPools;
		picks: Record<string, number[]>;
		topHits: DiscoveryTrack[];
		topArtists: DiscoveryArtist[];
		tagShelves: Shelf[];
		countryShelves: Shelf[];
		useFallback: boolean;
		fallback: Track[];
		cfg?: string;
	};

	// 39-D-26: chart pools + the sampled picks the shelves render (see sampledSongs & co).
	let pools = $state<ChartPools>({ songs: {}, artists: {}, albums: {} });
	let picks = $state<Record<string, number[]>>({});
	// Plain fields — the UI never reads them. `pendingPools` holds a silently revalidated pool set
	// that must NOT swap tiles on screen; the next mount or a Randomize press adopts it (39-D-32).
	let poolsFetchedAt = 0;
	let pendingPools: { pools: ChartPools; fetchedAt: number } | null = null;

	let topHits = $state<DiscoveryTrack[]>([]);
	let topArtists = $state<DiscoveryArtist[]>([]);
	let tagShelves = $state<Shelf[]>([]);
	let countryShelves = $state<Shelf[]>([]);
	// quick-261010-soy: the Songs of the Year shelf — the curated pack as DiscoveryTracks
	// (no cover/mbid; the shelf's tileCover falls back to the gradient seed).
	const songsOfYearTracks: DiscoveryTrack[] = CANTOPOP_2026.map((s) => ({
		artist: s.artist,
		title: s.title,
		image: null,
		mbid: null
	}));
	// quick-261010-soy3: the 5 regional packs for the hub shelf.
	// quick-261010-soy11: flag artwork per region (static/img/soy/*.png, bundled).
	// Western is US+UK side-by-side — it is a language market, not one country.
	const soyRegions: { id: string; titleKey: TranslationKey; count: number; href: string; img: string }[] = [
		{ id: 'cantopop-2026', titleKey: 'region.cantopop', count: CANTOPOP_2026.length, href: '/charts/cantopop-2026', img: '/img/soy/cantopop.png' },
		{ id: 'mandopop-2026', titleKey: 'region.mandopop', count: MANDOPOP_2026.length, href: '/charts/mandopop-2026', img: '/img/soy/mandopop.png' },
		{ id: 'kpop-2026', titleKey: 'region.kpop', count: KPOP_2026.length, href: '/charts/kpop-2026', img: '/img/soy/kpop.png' },
		{ id: 'jpop-2026', titleKey: 'region.jpop', count: JPOP_2026.length, href: '/charts/jpop-2026', img: '/img/soy/jpop.png' },
		{ id: 'western-2026', titleKey: 'region.western', count: WESTERN_2026.length, href: '/charts/western-2026', img: '/img/soy/western.png' }
	];
	// D-06: when LASTFM_KEY is absent or every shelf is empty, fall back to the random
	// buildDiversePicks grid so the home page is never blank signed-out / no-key.
	let useFallback = $state(false);
	let fallbackSongs = $state<Track[]>([]);

	// --- Library-sourced home shelves (quick-260607-hhd) ---------------------------
	// Local-only shelves built from the user's library + history. They behave like the
	// chart shelves: appear in /settings/home as reorderable + show/hide entries, the
	// Randomize button reshuffles them, and the picked uid sets are cached separately so
	// a page refresh restores the same arrangement. Each shelf is hidden at render time
	// when its source is empty (no header, no row).
	let likedShelf = $state<Track[]>([]);
	let downloadsShelf = $state<Track[]>([]);
	let historyShelf = $state<Track[]>([]);
	// quick-260924-pgu: "Your Radio" — lazy `nameStub` Tracks (resolveByName), similar-but-unheard
	// songs seeded from play history. Built ONCE per mount (see onMount), not on every refresh(),
	// because unlike the other local shelves it costs network. quick-260926-lw8: also rebuilt on
	// Randomize with a fresh session seed — still never on a background refresh().
	let radioShelf = $state<Track[]>([]);
	// quick-260926-lw8: the WR-04 gen-guard idiom — a Randomize press while a build is in flight must
	// not be clobbered by the older result landing late.
	let radioGen = 0;
	function rebuildRadio() {
		if (settings.homeHidden.includes('radio')) return;
		const gen = ++radioGen;
		void buildRadio(playHistory.entries, clampShelfSize(settings.homeShelfSize)).then((r) => {
			if (gen === radioGen) radioShelf = r;
		});
	}
	let playlistShelves = $state<{ id: string; name: string; tracks: Track[] }[]>([]);
	// kmn: favourite artists shelf (round avatars). Covers backfill via the existing
	// backfillArtistCovers chain (Deezer → iTunes) on mount + whenever the list changes.
	let favArtistsShelf = $state<{ name: string }[]>([]);
	const LIBRARY_CACHE_KEY = 'openmusic:home-library:v1';
	type LibraryShelfCache = {
		v: 1;
		liked?: string[];
		downloads?: string[];
		history?: string[];
		playlists?: Record<string, string[]>;
		/** kmn: fav-artists shelf — names only (cover backfills on render). */
		favArtists?: string[];
	};
	function pickN<T>(arr: T[], n: number, randomize: boolean): T[] {
		if (arr.length <= n) return randomize ? shuffle(arr) : [...arr];
		if (!randomize) return arr.slice(0, n);
		// Reservoir-style: shuffle a copy then take N.
		const copy = [...arr];
		for (let i = copy.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[copy[i], copy[j]] = [copy[j], copy[i]];
		}
		return copy.slice(0, n);
	}
	function buildLibraryShelves(randomize: boolean) {
		const cap = clampShelfSize(settings.homeShelfSize);
		// quick-261031-dedup: home library shelves draw from the deduped lists — one tile per
		// song+rendition, same rule as the Library page shelves.
		likedShelf = pickN(dedupeShelfList(library.liked), cap, randomize);
		downloadsShelf = pickN(dedupeShelfList(library.downloads), cap, randomize);
		// History entries carry the full track on `.track`; the latest are at the front.
		// HistoryEntry IS the playable Track whitelist (audioUrl re-resolves on play()).
		const historyTracks = playHistory.entries as unknown as Track[];
		historyShelf = pickN(dedupeShelfList(historyTracks), cap, randomize);
		// quick-260926-lw8 (was quick-260924-pgu's reshuffle of the tiles it already had): Randomize
		// now draws a NEW session seed and rebuilds. Seeds already fetched this session are 6h-cached,
		// so the cost is only the newly-sampled seed artists (still <= RADIO_SEEDS x 2), and the old
		// tiles stay on screen until the new draw lands.
		if (randomize) { reseedRadio(); rebuildRadio(); }
		playlistShelves = library.playlists
			.filter((p) => p.tracks.length > 0)
			.map((p) => ({ id: p.id, name: p.name, tracks: pickN(dedupeShelfList(p.tracks), cap, randomize) }));
		// kmn: favourite artists — same shape as topArtists tiles (name only; cover backfills).
		favArtistsShelf = pickN(library.favArtists, cap, randomize).map((n) => ({ name: n }));
		// Schedule a cover backfill for the rendered fav-artist names (Deezer → iTunes chain,
		// post-paint, capped + cached; same posture as the top-artists tier).
		if (favArtistsShelf.length) {
			void backfillArtistCovers(favArtistsShelf.map((a) => a.name), {
				onResolved: () => bumpCoverVersion(),
				max: favArtistsShelf.length
			});
		}
		saveLibraryCache();
	}
	function saveLibraryCache() {
		const payload: LibraryShelfCache = {
			v: 1,
			liked: likedShelf.map((t) => t.uid),
			downloads: downloadsShelf.map((t) => t.uid),
			history: historyShelf.map((t) => t.uid),
			playlists: Object.fromEntries(playlistShelves.map((s) => [s.id, s.tracks.map((t) => t.uid)])),
			favArtists: favArtistsShelf.map((a) => a.name)
		};
		try {
			localStorage.setItem(LIBRARY_CACHE_KEY, JSON.stringify(payload));
		} catch {
			/* quota — non-fatal */
		}
	}
	function loadLibraryCache(): LibraryShelfCache | null {
		try {
			const raw = localStorage.getItem(LIBRARY_CACHE_KEY);
			if (!raw) return null;
			const v: unknown = JSON.parse(raw);
			if (v && typeof v === 'object' && (v as LibraryShelfCache).v === 1) return v as LibraryShelfCache;
			return null;
		} catch {
			return null;
		}
	}
	function applyLibraryCache(c: LibraryShelfCache) {
		// Resolve cached uids → live Track refs from the live stores. A uid not found in the live
		// store is dropped (e.g. user un-liked the song between sessions); the shelf shrinks but
		// never holds stale Track objects.
		const byUidArr = (src: Track[]) => {
			const idx = new Map(src.map((t) => [t.uid, t]));
			return (uids: string[] | undefined) => (uids ?? []).map((u) => idx.get(u)).filter(Boolean) as Track[];
		};
		// quick-261031-dedup: cached uid picks can still name both copies of a song (a cache
		// written before the dedup) — the resolved shelves pass through dedupeShelfList too.
		likedShelf = dedupeShelfList(byUidArr(library.liked)(c.liked));
		downloadsShelf = dedupeShelfList(byUidArr(library.downloads)(c.downloads));
		// HistoryEntry IS the playable Track whitelist (audioUrl re-resolves on play()).
		const historyTracks = playHistory.entries as unknown as Track[];
		historyShelf = dedupeShelfList(byUidArr(historyTracks)(c.history));
		playlistShelves = library.playlists
			.filter((p) => p.tracks.length > 0)
			.map((p) => ({ id: p.id, name: p.name, tracks: dedupeShelfList(byUidArr(p.tracks)(c.playlists?.[p.id])) }))
			// A playlist whose CACHED picks no longer resolve (e.g. all tracks removed) still
			// renders nothing — let buildLibraryShelves repopulate it next Randomize. Drop empties
			// so the shelf header doesn't render either.
			.filter((s) => s.tracks.length > 0);
		// kmn: fav-artists — restore the saved ordering, filtered to names still in the live
		// library bucket. An entry the user un-favourited between sessions is dropped. When the
		// cache predates this feature (no `favArtists` key) seed from live library — non-destructive
		// migration so existing users see their fav-artists immediately on first load.
		// quick-261102-sjg: the library's own favourite key (foldArtistName), not a lowercase copy —
		// a cached 周杰倫 no longer drops off the shelf once the library holds 周杰伦.
		const liveFav = new Set(library.favArtists.map(foldArtistName));
		const cachedNames = c.favArtists ?? null;
		favArtistsShelf = (cachedNames !== null ? cachedNames.filter((n) => liveFav.has(foldArtistName(n))) : library.favArtists)
			.map((n) => ({ name: n }));
		if (favArtistsShelf.length) {
			void backfillArtistCovers(favArtistsShelf.map((a) => a.name), {
				onResolved: () => bumpCoverVersion(),
				max: favArtistsShelf.length
			});
		}
	}

	let loading = $state(true);
	let error = $state<string | null>(null);

	// D-15: the home local toast copy migrated to the global `toast` store (rendered once by
	// ToastHost in the (app) layout). Call sites use `toast.show(...)`.

	// Shared placeholder gradient (cover-gradient.ts) — was inlined in eight files.
	function fallbackCover(seed: string): string {
		return coverGradient(seed);
	}

	// quick-260606-wv8 (supersedes v7k; extends nza's FIX-B / rvy's FIX-A): prefer a real cover
	// for a discovery item in this EXACT render order (the cheap, synchronous pre-checks):
	//   1. Last.fm image (item.image)                    — already on the row (the "Last.fm" tier
	//                                                       of the Deezer → CN → Last.fm chain,
	//                                                       satisfied here, NOT as a backfill call)
	//   2. CAA-by-mbid (caaReleaseGroupCover)             — nza's MusicBrainz path
	//   3a. TRACK: cached cover (getCachedCover)          — Deezer/CN backfill, keyed by artist|title
	//   3b. ARTIST: cached artist image (getCachedArtistCover) — Deezer backfill, keyed by artistName
	//   4. null → gradient                                — never a broken/blocking image
	// What changed in wv8 is the BACKFILL that fills tiers 3a/3b (Deezer-first → CN for tracks,
	// Deezer for artists); the tileCover render order itself is UNCHANGED. The
	// cached lookups read the GLOBAL coverVersion() signal so Svelte 5 re-evaluates each tile's
	// <img src> when a cover lands ANYWHERE (now-playing/lazyCover/backfill all bump it). Track
	// rows pass {artist,title}; ARTIST tiles pass a dedicated `artistName` (NOT `artist`) so the
	// artist-only cache key is read — never colliding with a {artist,title} track of the same
	// name. Rendered as a lazy <img> over the gradient (NOT a CSS background) so a 404 degrades
	// via onerror.
	function tileCover(item: {
		image: string | null;
		mbid: string | null;
		artist?: string;
		title?: string;
		artistName?: string;
	}): string | null {
		coverVersion(); // reactive dependency on the GLOBAL signal: recompute when a cover lands anywhere
		// quick-261020-dcvr (batch1 C1): delegate the tier ladder to the shared pickRowCover — the
		// tile's Last.fm image is the seeded rung (a probe-dead image is skipped INSIDE pickRowCover,
		// so it can no longer shadow the backfilled cache), and the backfilled name-key read is the
		// cached rung. Render order is now cached-first, matching libraryRowCover's latest-wins
		// read (Hector's 2026-10-20 "same song, same cover everywhere" directive). Pin rung is null:
		// DiscoveryTrack carries NO uid, and pins are track-scoped.
		// NOTE: the CAA-by-mbid tier was REMOVED here — coverartarchive.org image loads are
		// blocked by the browser's Opaque Response Blocking (net::ERR_BLOCKED_BY_ORB), so a CAA
		// URL always renders broken AND shadowed the working Deezer/CN backfilled cover for any
		// item that carried an mbid (the runtime root cause of "most tiles are color blocks").
		// DiscoveryTrack carries NO uid → name-key only (the cross-surface bridge); reactive readers.
		return pickRowCover(
			null, // no pin read on discovery tiles (no uid; pins stay track-scoped)
			undefined, // no host-explicit cover on discovery tiles
			undefined, // no component-local resolved result (backfill only bumps here)
			item.image, // seeded Last.fm image — dead-skipped inside pickRowCover
			item.artist && item.title
				? // quick-261102-tdc: the shared reader (chosen-by-name → name layer), was the name layer alone
					readCoverByUidOrName('', item.artist, item.title)
				: item.artistName
					? readArtistCover(item.artistName)
					: null
		);
	}
	// Hide a cover <img> on load error so the gradient underneath shows (no broken-image icon).
	// quick-261020-dcvr (batch1 C1): an <img> load error is the same dead-URL evidence as an
	// Image() probe — mark the failed src dead so pickRowCover's seeded dead-skip stops shadowing
	// the backfilled cache, then bump the global cover signal so tiles and rows re-render with the
	// healed art. Session-scoped: a wrong mark costs at most one session, and a later passing
	// probe unmarks. Terminates: each re-render dead-skips one more URL, and an unchanged src
	// never reloads (no error refire, no loop).
	function hideOnError(e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		if (img.src) markCoverUrlDead(img.src);
		img.style.display = 'none';
		bumpCoverVersion();
	}

	// quick-260615-hep: the local coverVer was replaced by the GLOBAL coverVersion() signal (see the
	// cover-version.svelte import) so a cover landing on ANY surface — now-playing, lazyCover, this
	// page's backfill — repaints every mounted tile here, not just this page's own backfill resolves.

	// quick-260607-0bb (supersedes wv8): gather every TRACK row across all shelves that still
	// shows a gradient (no Last.fm image AND no mbid) — exactly the tiles nza's CAA path could
	// not cover — and every top-ARTIST tile with no Last.fm image (artist art is deprecated →
	// always null). Then fire BOTH lazy, concurrency-capped backfills OFF the critical path (void,
	// never awaited before paint): track covers (Deezer → iTunes → CN) and artist images
	// (Deezer → iTunes). Both skip already-cached entries, so a warm visit issues ~0 requests. The
	// same bumpCoverVersion() onResolved makes covers — track AND artist — appear progressively as resolves
	// land. Chain: tileCover render = Last.fm image → CAA(mbid) → cached(Deezer/iTunes/CN) →
	// gradient; BACKFILL fill = Deezer → iTunes → CN (track) / Deezer → iTunes (artist).
	//
	// CAP LIFTED (0bb): the cap is now the FULL gathered gradient set — `max: rows.length` /
	// `max: artistNames.length` — so EVERY rendered gradient tile (all ~270 track tiles + ~18 artist
	// tiles in the default config) is attempted, not just a fixed first 24/12 (the wv8 cap stranded
	// every tile past the 24th/12th as a permanent gradient — the grounded root cause of "most tiles
	// are color blocks"). The in-flight CAP=6 pool + per-call AbortSignal.timeout + skip-cached +
	// de-dupe keep this safe: a cold visit stays under Deezer's ~50 req/5s (Deezer is tier-1 + edge-
	// cached; iTunes/CN fire only on a Deezer miss), and a warm visit is ~free (every tile cached).
	function scheduleBackfill() {
		const rows: { artist: string; title: string }[] = [];
		const pushNeeding = (items: DiscoveryTrack[]) => {
			for (const it of items) {
				if (!it.image) rows.push({ artist: it.artist, title: it.title });
			}
		};
		// 39-D-30: a hidden classic section spends nothing — not even the backfill for rows a cache
		// written before it was hidden still holds (the mount runs this before the cfg revalidate).
		if (isVisible('top-hits')) pushNeeding(topHits);
		if (isVisible('tags')) for (const s of tagShelves) pushNeeding(s.tracks);
		if (isVisible('countries')) for (const s of countryShelves) pushNeeding(s.tracks);
		// 39-D-31: chart rows carry EMBEDDED art, so this normally adds nothing — the backfill stays
		// the rare backup for an imageless (or allowlist-rejected) chart row.
		const keys = plannedKeys();
		for (const key of keys) pushNeeding(sampledSongs(key));
		if (rows.length) {
			void backfillCovers(rows, { onResolved: () => bumpCoverVersion(), max: rows.length });
		}

		// 0bb: artist tiles are structurally gradient (Last.fm artist art deprecated → null).
		// Resolve their images via Deezer → iTunes, capped (= full gathered set) + cached + post-paint.
		const artistNames = [...(isVisible('top-artists') ? topArtists : []), ...keys.flatMap((key) => sampledArtists(key))]
			.filter((a) => !a.image)
			.map((a) => a.name);
		if (artistNames.length) {
			void backfillArtistCovers(artistNames, {
				onResolved: () => bumpCoverVersion(),
				max: artistNames.length
			});
		}
	}

	// --- Chart shelves (39-D-26 … 39-D-32) ------------------------------------------------------
	// The resolved chart config. Every value has passed the home-layout resolvers, so nothing a
	// persisted setting holds can reach an upstream URL unchecked.
	const chartRegion = $derived(
		resolveChartRegion(
			settings.homeChartRegion,
			settings.appLang,
			typeof navigator !== 'undefined' ? navigator.language : undefined
		)
	);
	const chartExtraRegions = $derived(resolveExtraRegions(settings.homeExtraRegions, chartRegion));
	const chartGenres = $derived(resolveChartGenres(settings.homeChartGenres));
	const isVisible = (id: HomeSectionId) => !settings.homeHidden.includes(id);
	/** 39-D-30: any classic (Deezer / Last.fm) section visible — the only case that fetches them. */
	const classicVisible = $derived(CLASSIC_SECTIONS.some((id) => isVisible(id)));

	/** The fetches the visible, region-capable chart shelves need. Hidden ⇒ no task ⇒ zero requests. */
	function chartTasks(): ChartTask[] {
		return planChartShelves({
			region: chartRegion,
			extraRegions: chartExtraRegions,
			genres: chartGenres,
			hidden: settings.homeHidden
		});
	}
	/** Distinct pool keys of the current plan (chart-songs plans two tasks under one key). */
	function plannedKeys(): string[] {
		return [...new Set(chartTasks().map((task) => task.key))];
	}
	// 39-D-37 (UI-SPEC §1.7): pool keys a visible refresh is fetching right now. A plain Set is not
	// proxied by $state, hence SvelteSet. Only refresh() fills it — the silent revalidate never does,
	// so a warm load never shows a placeholder.
	const inflight = new SvelteSet<string>();

	// T-39-29: `picks` / `pools` are persisted, so a tampered or stale index is simply skipped and a
	// non-array value yields an empty shelf instead of a render-time throw.
	function sampled<T>(pool: T[] | undefined, key: string): T[] {
		const idx = picks[key];
		if (!Array.isArray(idx) || !Array.isArray(pool)) return [];
		return idx.flatMap((i) => (pool[i] ? [pool[i]] : []));
	}
	const sampledSongs = (key: string) => sampled(pools.songs[key], key);
	const sampledArtists = (key: string) => sampled(pools.artists[key], key);
	const sampledAlbums = (key: string) => sampled(pools.albums[key], key);
	const hasPool = (key: string) =>
		!!(pools.songs[key]?.length || pools.artists[key]?.length || pools.albums[key]?.length);
	/** Something sampled to render for this key (the shelf shows tiles). */
	const hasItems = (key: string) =>
		!!(sampledSongs(key).length || sampledArtists(key).length || sampledAlbums(key).length);
	/** 39-D-37: the placeholder condition — planned, fetch in flight, nothing sampled for its exact key. */
	function isPlanned(key: string): boolean {
		return inflight.has(key) && !hasItems(key);
	}
	/** Any placeholder on screen — it replaces the global "Top picks" skeleton (UI-SPEC §1.7). */
	const anyPlaceholder = $derived(plannedKeys().some(isPlanned));

	// 39-D-37: an entry with no tiles yet stays while it is planned, so genresBlock / regionsBlock
	// render its placeholder in the slot and shelfCount counts it like the real shelf.
	const genreShelves = $derived(
		chartGenres
			.map((g) => {
				const key = genrePoolKey(g);
				return { id: g, key, items: sampledSongs(key), planned: isPlanned(key) };
			})
			.filter((s) => s.items.length || s.planned)
	);
	const regionShelves = $derived(
		chartExtraRegions
			.map((cc) => {
				const key = poolKey('region', cc);
				return { cc, key, items: sampledSongs(key), planned: isPlanned(key) };
			})
			.filter((s) => s.items.length || s.planned)
	);

	// Generation of the chart FETCH, separate from refreshGen: only a newer chart fetch supersedes
	// one in flight. A Randomize press bumps refreshGen but must NOT cancel pools still landing on a
	// cold load (the button stays enabled when no classic section is visible) — they are new content,
	// not stale content. Plain field (never read by the UI).
	let chartGen = 0;

	/**
	 * 39-D-28: run the planned tasks grouped by pool key, FANOUT_CAP groups in flight. Each group's
	 * pool is written AS IT LANDS (chartGen-guarded), so one hanging Apple call never holds back the
	 * KKBOX / YouTube shelves (RESEARCH Pitfall 9). `apply(key)` = also write the reactive state for
	 * that key (the silent revalidate applies only keys with nothing on screen). An EMPTY answer
	 * (upstream failure) keeps the current pool. Fetch, de-dupe and fuse: see fetchChartPool
	 * (quick-260927-1fx — shared with the see-all page so both draw the SAME pool).
	 * `placeholders` (39-D-37, visible refresh only): every group key is in `inflight` until that
	 * group settles — landed, empty or superseded — so a placeholder never outlives its fetch (T-39-33).
	 */
	async function runChartTasks(
		tasks: ChartTask[],
		gen: number,
		apply: (key: string) => boolean,
		placeholders = false
	) {
		const groups = new Map<string, ChartTask[]>();
		for (const task of tasks) groups.set(task.key, [...(groups.get(task.key) ?? []), task]);
		if (placeholders) for (const key of groups.keys()) inflight.add(key);
		const out: ChartPools = { songs: {}, artists: {}, albums: {} };
		const outPicks: Record<string, number[]> = {};
		const n = clampShelfSize(settings.homeShelfSize);
		async function runGroup(group: ChartTask[], key: string) {
			const r = await fetchChartPool(group);
			if (gen !== chartGen) return; // superseded by a newer chart fetch (WR-04 idiom)
			const live = apply(key);
			if (!r.items.length) return;
			// Three branches: TS cannot correlate a union-indexed write.
			if (r.kind === 'artists') {
				out.artists[key] = r.items;
				if (live) pools.artists[key] = r.items;
			} else if (r.kind === 'albums') {
				out.albums[key] = r.items;
				if (live) pools.albums[key] = r.items;
			} else {
				out.songs[key] = r.items;
				if (live) pools.songs[key] = r.items;
			}
			outPicks[key] = samplePicks(r.items.length, n);
			if (live) picks[key] = outPicks[key];
		}
		await mapWithConcurrency([...groups.values()], FANOUT_CAP, async (group) => {
			const key = group[0].key;
			try {
				await runGroup(group, key);
			} finally {
				// Same tick as the pool write, so the real shelf replaces the placeholder in place.
				// ponytail: two overlapping visible refreshes share one Set, so the older one settling
				// drops the newer one's placeholder early (cosmetic); refcount keys if that ever happens.
				if (placeholders) inflight.delete(key);
			}
		});
		return { pools: out, picks: outPicks };
	}

	/**
	 * 39-D-29: Randomize for the chart shelves is a LOCAL re-draw — zero requests. A pool set the
	 * silent revalidate parked in `pendingPools` is adopted first, so the press samples fresh charts.
	 */
	function redrawPicks() {
		if (pendingPools) {
			pools = pendingPools.pools;
			poolsFetchedAt = pendingPools.fetchedAt;
			pendingPools = null;
		}
		const n = clampShelfSize(settings.homeShelfSize);
		const next: Record<string, number[]> = {};
		for (const map of [pools.songs, pools.artists, pools.albums]) {
			for (const [key, pool] of Object.entries(map)) {
				next[key] = samplePicks(Array.isArray(pool) ? pool.length : 0, n); // T-39-29
			}
		}
		picks = next;
	}

	/**
	 * 39-D-32 (CONTEXT: a stale refresh lands on the NEXT visit): refetch every planned pool in the
	 * background and write it to the cache WITHOUT touching the pools on screen, so nothing swaps
	 * under the user. A planned key with NO pool yet (its earlier fetch failed or was cut short) has
	 * nothing to swap, so it is shown as it lands. `onlyMissing` fetches just those keys (fresh pools,
	 * one failed shelf) instead of the whole plan. It bumps neither generation — it must never
	 * supersede a user action — and bails if anything else started meanwhile.
	 */
	async function revalidatePools(onlyMissing = false) {
		const gen = refreshGen;
		const cg = chartGen;
		const tasks = chartTasks().filter((task) => !onlyMissing || !hasPool(task.key));
		const fresh = await runChartTasks(tasks, cg, (key) => !hasPool(key));
		if (gen !== refreshGen || cg !== chartGen) return;
		// A cached D-06 fallback grid hides every shelf; once a pool exists it has served its purpose,
		// or the grid would be persisted (and shown) again on every later visit.
		if (useFallback && hasAnyContent()) {
			useFallback = false;
			fallbackSongs = [];
		}
		if (onlyMissing) {
			saveCache(); // every fetched key was missing, so all of them are already on screen
			return;
		}
		const merged: ChartPools = {
			songs: { ...pools.songs, ...fresh.pools.songs },
			artists: { ...pools.artists, ...fresh.pools.artists },
			albums: { ...pools.albums, ...fresh.pools.albums }
		};
		pendingPools = { pools: merged, fetchedAt: Date.now() };
		saveCache({ pools: merged, picks: { ...picks, ...fresh.picks }, fetchedAt: pendingPools.fetchedAt });
	}

	// D-06 / UI-SPEC §1.8 (RESEARCH Pitfall 2): the fallback grid replaces EVERY section, so it may only
	// win when every VISIBLE shelf — chart, classic and library — is empty. Also gates the cold skeleton.
	function hasAnyContent(): boolean {
		const library: [HomeSectionId, number][] = [
			['liked', likedShelf.length],
			['downloads', downloadsShelf.length],
			['history', historyShelf.length],
			['radio', radioShelf.length],
			['playlists', playlistShelves.length],
			['fav-artists', favArtistsShelf.length]
		];
		return (
			plannedKeys().some(hasItems) ||
			(isVisible('top-hits') && topHits.length > 0) ||
			(isVisible('top-artists') && topArtists.length > 0) ||
			(isVisible('tags') && tagShelves.some((s) => s.tracks.length)) ||
			(isVisible('countries') && countryShelves.some((s) => s.tracks.length)) ||
			library.some(([id, n]) => n > 0 && isVisible(id))
		);
	}

	// localStorage is browser-only; these run inside onMount / click handlers (never SSR).
	// Signature of the home-layout config the shelves depend on. Two cached payloads with the
	// same cfg would re-fetch (non-randomized) to the identical page-1 surface, so a reload can
	// safely skip the revalidate and keep whatever is cached (incl. a Randomize arrangement).
	// 39-D-27 (RESEARCH Pitfall 4): hidden now GATES fetching, so the visible network-backed set is
	// part of the signature — un-hiding a section must revalidate, or the reload keeps a cache that
	// never fetched it. Region / extra regions / genres are in it for the same reason.
	function configSig(): string {
		return JSON.stringify({
			s: clampShelfSize(settings.homeShelfSize),
			t: isVisible('tags') ? resolveSubset(settings.homeTags, DISCOVERY_TAGS) : [],
			c: isVisible('countries') ? resolveSubset(settings.homeCountries, DISCOVERY_COUNTRIES) : [],
			r: chartRegion,
			x: chartExtraRegions,
			g: chartGenres,
			v: [...CHART_SECTIONS, ...CLASSIC_SECTIONS].filter((id) => isVisible(id))
		});
	}

	/**
	 * Persist the current home surface. `over` substitutes the pools/picks/fetchedAt (the silent
	 * revalidate writes fresh pools without assigning them). Only the CURRENT plan's pool keys are
	 * kept, so switching regions never grows the blob past ~one plan's worth of pools.
	 */
	function saveCache(over?: { pools: ChartPools; picks: Record<string, number[]>; fetchedAt: number }) {
		const keep = new Set(plannedKeys());
		function only<T>(m: Record<string, T>): Record<string, T> {
			return Object.fromEntries(Object.entries(m).filter(([k]) => keep.has(k)));
		}
		const src = over?.pools ?? pools;
		const payload: ShelfCache = {
			v: 3,
			cfg: configSig(),
			fetchedAt: over?.fetchedAt ?? poolsFetchedAt,
			pools: { songs: only(src.songs), artists: only(src.artists), albums: only(src.albums) },
			picks: only(over?.picks ?? picks),
			topHits,
			topArtists,
			tagShelves,
			countryShelves,
			useFallback,
			fallback: fallbackSongs
		};
		try {
			localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(payload));
		} catch {
			/* quota or unavailable — non-fatal */
		}
		for (const key of LEGACY_HOME_CACHE_KEYS) {
			try {
				localStorage.removeItem(key);
			} catch {
				/* unavailable — non-fatal */
			}
		}
	}
	const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
	function loadCache(): ShelfCache | null {
		try {
			const raw = localStorage.getItem(HOME_CACHE_KEY);
			if (!raw) return null;
			const v: unknown = JSON.parse(raw);
			// T-39-28: v3 + shape guard; anything else (incl. an old v2 blob) → null → cold refresh.
			if (!isRecord(v) || v.v !== 3 || typeof v.fetchedAt !== 'number' || !isRecord(v.picks)) return null;
			const p = v.pools;
			if (!isRecord(p) || !isRecord(p.songs) || !isRecord(p.artists) || !isRecord(p.albums)) return null;
			return v as unknown as ShelfCache;
		} catch {
			return null;
		}
	}

	function applyCache(c: ShelfCache) {
		pools = c.pools;
		picks = c.picks;
		poolsFetchedAt = c.fetchedAt;
		topHits = c.topHits ?? [];
		topArtists = c.topArtists ?? [];
		tagShelves = c.tagShelves ?? [];
		countryShelves = c.countryShelves ?? [];
		useFallback = c.useFallback ?? false;
		fallbackSongs = c.fallback ?? [];
	}

	// Randomize page bound (VX2): how many Last.fm chart/tag/geo pages to draw from. Kept
	// SMALL so a randomly-picked page still has data on these high-traffic methods — going
	// deeper risks empty pages (→ a blank shelf). The fan-out WIDTH is unchanged (one
	// request per existing shelf, FANOUT_CAP in flight); only WHICH page each shelf fetches
	// varies, and each (method+params+page) stays edge-cached (T-vx2-03 — no new fan-out).
	const RANDOM_PAGE_BOUND = 5;

	// Fetch the chart pools and the visible classic shelves (concurrency-capped), fall back to
	// buildDiversePicks when every visible shelf is empty, cache the displayed result, and seed the
	// player queue. Used by Randomize + cold start + background revalidate.
	//
	// `background` (WR-02): a post-cache-hit revalidate does NOT toggle `loading`, so the
	// Randomize button stays enabled and shows live content rather than "Loading…".
	// `refreshGen` (WR-04): only the LATEST refresh writes state — a stale background call
	// that finishes after a manual Randomize is discarded, so they never clobber each other.
	// `randomize` (VX2): the 隨機推薦 button passes true to genuinely VARY the surface — each
	// chart/tag/geo call draws a fresh random page AND the shelf order + within-shelf tile
	// order + topHits/topArtists are shuffled, so consecutive presses look different even
	// when an overlapping page comes back. A NON-randomize (cold/background) call passes the
	// default page 1 → identical request + edge cache key as before, AND no shuffle, so the
	// cache-friendly fast path is untouched. Randomize never reads loadCache(); it always
	// FETCHES and OVERWRITES the cache below with the freshly-shuffled arrangement. (The chart
	// shelves are the exception: their Randomize re-samples the cached pools locally — 39-D-29.)
	let refreshGen = 0;
	async function refresh(seedQueue = true, background = false, randomize = false) {
		// quick-260607-hhd: library-sourced shelves rebuild on every refresh. They cost ~0
		// (pure JS reads of in-memory stores + a localStorage write) so we don't gate by
		// `background`. Randomize=true picks fresh random subsets; otherwise stable order.
		buildLibraryShelves(randomize);
		const gen = ++refreshGen;
		if (!background) loading = true;
		error = null;
		try {
			// (a) CHART SHELVES. Randomize re-draws the picks locally (39-D-29, zero requests); every
			// other call runs the planned tasks, assigning each pool as it lands.
			if (randomize) {
				redrawPicks();
				// Persist the new sample NOW: a visible classic section keeps this refresh in flight for
				// seconds, and a reload before it settles must still show the tiles the user just saw
				// ("set B, not A"). The save at the end rewrites it with the fresh classic shelves.
				saveCache();
			} else {
				const tasks = chartTasks();
				if (tasks.length) {
					// 39-D-37: a visible fetch — keys with nothing on screen show their placeholder meanwhile.
					await runChartTasks(tasks, ++chartGen, () => true, true);
					if (gen !== refreshGen) return;
					poolsFetchedAt = Date.now();
					pendingPools = null; // this fetch is newer than anything a revalidate parked
				}
			}

			// (b) CLASSIC shelves. 39-D-30 (RESEARCH Pitfall 1): a hidden classic section issues ZERO
			// requests — Deezer /chart only for a visible top-hits / top-artists, the tag and country
			// fan-outs only for their own visible section. Hidden → the shelf state is emptied.
			let hits: DiscoveryTrack[] = [];
			let artists: DiscoveryArtist[] = [];
			let tags: Shelf[] = [];
			let countries: Shelf[] = [];
			if (classicVisible) {
				const hitsVisible = isVisible('top-hits');
				const artistsVisible = isVisible('top-artists');
				// w87: per-shelf tile count is the user setting, clamped to [6,24] (T-w87-01 — a
				// poisoned/old value can never produce a giant or NaN page size). Tag/country
				// fan-out runs over the SELECTED subset (resolveSubset falls back to the full pool
				// when none/garbage are selected, T-w87-03), so config can only NARROW the
				// surface — fan-out width stays ≤ the pool size, behind FANOUT_CAP (Pitfall 11).
				const perShelf = clampShelfSize(settings.homeShelfSize);
				const tagPool = isVisible('tags') ? resolveSubset(settings.homeTags, DISCOVERY_TAGS) : [];
				const countryPool = isVisible('countries')
					? resolveSubset(settings.homeCountries, DISCOVERY_COUNTRIES)
					: [];
				// Shelves 1+2 (chart) + the capped tag/country fan-out (shelves 3+4). All
				// builders never throw (→ [] on failure / absent key), so this never rejects.
				// On a randomize press, draw a fresh random page PER call so different shelves
				// pull from different pages; on a normal call pass page 1 (cache-friendly).
				const pg = () => (randomize ? pickRandomPage(RANDOM_PAGE_BOUND) : 1);
				// TOP-HITS + TOP-ARTISTS source from the Deezer /chart: covers + artist pictures are
				// EMBEDDED, so ONE request yields a fully-covered shelf and the per-tile cover backfill
				// is demoted to a rare backup (user: "less requests, backfill as backup not norm").
				// Tag/country shelves stay Last.fm (their imageless tiles are the backup backfill's job).
				const dzChart =
					hitsVisible || artistsVisible ? await deezerChart(perShelf) : { tracks: [], artists: [] };
				if (gen !== refreshGen) return;
				const [tagRows, countryRows] = await Promise.all([
					mapWithConcurrency(tagPool, FANOUT_CAP, (tag) =>
						getTagTopTracks(tag, perShelf, pg())
					),
					mapWithConcurrency(countryPool, FANOUT_CAP, (c) =>
						getGeoTopTracks(c, perShelf, pg())
					)
				]);
				if (gen !== refreshGen) return; // superseded by a newer refresh (WR-04)

				// Deezer PRIMARY; fall back to the Last.fm chart PER SOURCE only when Deezer is empty
				// (and only for a visible section).
				const rawHits = !hitsVisible
					? []
					: dzChart.tracks.length
						? dzChart.tracks
						: await getChartTopTracks(perShelf, pg());
				const rawArtists = !artistsVisible
					? []
					: dzChart.artists.length
						? dzChart.artists
						: await getChartTopArtists(perShelf);
				if (gen !== refreshGen) return;

				// On randomize, shuffle the chart shelves' tile order so even an overlapping page
				// renders visibly differently. (Non-randomize leaves them in Last.fm rank order.)
				hits = randomize ? shuffle(rawHits) : rawHits;
				artists = randomize ? shuffle(rawArtists) : rawArtists;

				// Build the tag/country shelves; on randomize also shuffle the tile order WITHIN
				// each shelf. w87: map over the resolved SUBSET (tagPool/countryPool) so the
				// shelves match the rows we fetched above — a deselected tag simply has no shelf.
				tags = tagPool.map((label, i) => ({
					label,
					tracks: randomize ? shuffle(tagRows[i] ?? []) : (tagRows[i] ?? [])
				})).filter((s) => s.tracks.length);
				countries = countryPool.map((label, i) => ({
					label,
					tracks: randomize ? shuffle(countryRows[i] ?? []) : (countryRows[i] ?? [])
				})).filter((s) => s.tracks.length);

				// On randomize, also shuffle the ORDER of the shelves themselves (which tag/country
				// shelf appears first) — done on the local vars BEFORE assignment + saveCache so the
				// persisted cache and the rendered UI carry the identical shuffled arrangement.
				if (randomize) {
					tags = shuffle(tags);
					countries = shuffle(countries);
				}
			}
			topHits = hits;
			topArtists = artists;
			tagShelves = tags;
			countryShelves = countries;

			// (c) FALLBACK gate — hasAnyContent() sees chart, classic AND library shelves (Pitfall 2).
			if (hasAnyContent()) {
				// PRIMARY: the chart / classic / library surface (D-01/D-02).
				useFallback = false;
				fallbackSongs = [];
				saveCache();
				scheduleBackfill(); // FIX-A: fill gradients with real CN covers, post-paint, capped
			} else {
				// D-06 FALLBACK: absent key / all-empty → keep the home page populated.
				const diverse = await buildDiversePicks(PICK_COUNT);
				if (gen !== refreshGen) return; // superseded during the fallback fetch (WR-04)
				if (diverse.length) {
					useFallback = true;
					fallbackSongs = diverse;
					topHits = [];
					topArtists = [];
					tagShelves = [];
					countryShelves = [];
					if (seedQueue) player.setQueue(diverse, 'home-discovery');
					saveCache(); // pools stay in the payload, even when empty
				} else if (!background) {
					error = t('home.noResults');
				}
			}
		} catch (e) {
			// Background-revalidate failures stay silent — cached content remains visible.
			if (gen === refreshGen && !background) error = e instanceof Error ? e.message : String(e);
		} finally {
			if (gen === refreshGen && !background) loading = false;
		}
	}

	// Resolve-on-tap (D-03) — now OPTIMISTIC (FIX-A). Delegate to player.playStub, which
	// locks the tapped {artist,title,cover} into the now-bar with a loading indicator
	// instantly, dedupes a same-song double-tap, and supersedes an in-flight resolve when a
	// different song is tapped. playStub returns null for BOTH a genuine miss AND a
	// supersede, so gate the toast on pendingTrack: a supersede leaves pendingTrack pointing
	// at the NEWER song (no toast), a miss clears pendingTrack (toast). Cover-if-known is
	// passed so the optimistic bar shows real art immediately when available.
	// `cover` defaults to the tile's own art; Trending passes null (39-D-34, see ytTrendingBlock).
	// quick-261103-tapsplice (Hector 2026-11-03): a discovery-tile tap splices the resolved
	// track into the listener's queue after current (spliceStub) — played history and the
	// existing tail survive, exactly like a Related tap. Supersedes the playStub install.
	async function playDiscovery(item: DiscoveryTrack, cover: string | null = item.image) {
		const tr = await player.tapStub(item.artist, item.title, cover, 'home-discovery');
		if (tr === null && player.pendingTrack == null) toast.show(t('home.unplayable'));
	}

	// Long-press a discovery tile → open the track menu. The tile is an unresolved stub, so the
	// menu opens INSTANTLY with a display stub + loading skeleton (predictable, never delayed by
	// the network — so a slow re-search can't eat the long-press), then resolveStub fills in the
	// real Track + actions in the background. A generation guard discards a stale resolve if the
	// user closed / reopened the menu meanwhile; a miss toasts but keeps the menu open (quick-261115-uex).
	let menuLoading = $state(false);
	let menuGen = 0;
	function stubTrack(item: DiscoveryTrack): Track {
		return {
			uid: '', source: 'netease', songid: '', title: item.title, artist: item.artist,
			album: '', cover: item.image ?? null, audioUrl: null, lrc: null, lrcUrl: null,
			detailsLoaded: false, quality: null, qualityLabel: null, keyword: '', displayIndex: 0
		};
	}
	async function tileMenu(item: DiscoveryTrack) {
		const gen = ++menuGen;
		menuTrack = stubTrack(item); // header shows title/artist immediately
		menuLoading = true;
		menuOpen = true;
		const tr = await resolveStub(item.artist, item.title);
		if (gen !== menuGen || !menuOpen) return; // superseded or closed while resolving
		if (tr) {
			menuTrack = tr;
			menuLoading = false;
		} else {
			// quick-261115-uex: a miss keeps the menu OPEN on the stub (uid-less cells disable
			// themselves) — closing it made the menu of an unplayable song vanish on tap.
			menuLoading = false;
			toast.show(t('home.unplayable'));
		}
	}

	// --- Home density modes (HOME-02/03, D-05/07/10; quick-260618-goe renamed list/pile/grid) ---
	// ALL sections 'list' BY DEFAULT — we pass 'list' as resolveSectionDensity's globalDefault
	// (the migrated equivalent of the legacy compact-by-default), so a section is 'pile'/'grid'
	// only when the user explicitly overrides it in /settings/home. A corrupt/garbage override
	// falls back to 'list' (resolveSectionDensity, T-23-09 — never blanks).
	function densityOf(id: HomeSectionId): HomeDensity {
		return resolveSectionDensity(id, settings.homeSectionDensity, 'list');
	}
	// D-10: compact item count = homeShelfSize rounded UP to the nearest full column of 4, so a
	// pager never shows a ragged trailing column shorter than the others would imply.
	const compactCount = $derived(Math.ceil(clampShelfSize(settings.homeShelfSize) / 4) * 4);
	function compactSlice<T>(arr: T[]): T[] {
		return arr.slice(0, compactCount);
	}

	// debug page-switch-lag-tap-dead (cycle 3): PROGRESSIVE SHELF MOUNT. The default config is 29
	// shelves × 24 rows = 692 CompactRows (9392 DOM nodes, 1374 ResizeObservers) mounted in ONE
	// synchronous render for a viewport that shows ~3 shelves. On a 4x-throttled prod build that was a
	// 455 ms long task between the Home-tab tap and the first frame — "tap Home, nothing happens" —
	// versus 54–109 ms and NO long task with three shelves. So shelves now mount against a flat
	// budget consumed in the user's section order (above-the-fold first): REVEAL_INITIAL with the
	// page, then REVEAL_PER_FRAME more per animation frame until every shelf is in, after which the
	// budget is Infinity so a later Randomize / revalidate renders in full as before. Every shelf still
	// ends up in the DOM — this is staging, not windowing.
	//
	// Back/forward (`popstate`) mounts everything at once: SvelteKit restores scrollY synchronously
	// after the render, and a three-shelf page would clamp that position to ~0.
	// One shelf per frame: 24 rows ≈ 30 ms at 4x CPU, so a step stays under a frame-ish and taps
	// land between steps; two per frame measured as 55–100 ms tasks at 4x for the same total time.
	const REVEAL_INITIAL = 3;
	const REVEAL_PER_FRAME = 1;
	let revealed = $state(navigating.type === 'popstate' ? Infinity : REVEAL_INITIAL);
	function shelfCount(id: HomeSectionId): number {
		if (id === 'tags') return tagShelves.length;
		if (id === 'countries') return countryShelves.length;
		if (id === 'playlists') return playlistShelves.length;
		// genreShelves / regionShelves already include their planned (placeholder) entries.
		if (id === 'genres') return genreShelves.length;
		if (id === 'regions') return regionShelves.length;
		// 39-D-37 (UI-SPEC §1.7): a single chart shelf counts once whether it shows tiles or its
		// placeholder, so the first REVEAL_INITIAL slots fill the viewport on a cold load. With no
		// planned task, or settled empty, it renders nothing and must not use up a reveal frame.
		if (
			id === 'chart-songs' ||
			id === 'new-releases' ||
			id === 'yt-trending' ||
			id === 'chart-artists' ||
			id === 'chart-albums'
		) {
			const key = poolKey(id, chartRegion);
			return hasItems(key) || isPlanned(key) ? 1 : 0;
		}
		// Same rule for the classic and library singles, which also render nothing while empty: on a
		// fresh profile liked / downloads / radio lead the default order and would otherwise take every
		// REVEAL_INITIAL slot before the first chart placeholder.
		if (id === 'top-hits') return topHits.length ? 1 : 0;
		if (id === 'top-artists') return topArtists.length ? 1 : 0;
		if (id === 'liked') return likedShelf.length ? 1 : 0;
		if (id === 'downloads') return downloadsShelf.length ? 1 : 0;
		if (id === 'history') return historyShelf.length ? 1 : 0;
		if (id === 'radio') return radioShelf.length ? 1 : 0;
		if (id === 'fav-artists') return favArtistsShelf.length ? 1 : 0;
		return 1;
	}
	/** Per visible section: how many of its shelves may mount right now, plus the grand total. */
	const shelfBudget = $derived.by(() => {
		const per: Partial<Record<HomeSectionId, number>> = {};
		let used = 0;
		for (const id of resolveSectionOrder(settings.homeSectionOrder)) {
			if (settings.homeHidden.includes(id)) continue;
			per[id] = Math.max(0, revealed - used);
			used += shelfCount(id);
		}
		return { per, total: used };
	});
	// quick-261118-free: the FIRST section that actually paints a shelf — the Free band renders
	// right after it (Hector via Muse: after the first content shelf, never above it / at the top).
	// quick-261214-fans/books-home: entrance shelves load lazily once revealed (never in the
	// first burst), seeded instantly from their localStorage stale cache (offline-first).
	let fansArtists = $state<FansArtist[]>([]);
	let bookShelves = $state<Partial<Record<string, BookShelfSeries[]>>>({});
	const entranceLoaded = new Set<string>();
	$effect(() => {
		for (const id of ['fans-chart', ...BOOK_GENRES.map((g) => g.id)] as const) {
			if (entranceLoaded.has(id) || settings.homeHidden.includes(id)) continue;
			if ((shelfBudget.per[id] ?? 0) <= 0) continue;
			entranceLoaded.add(id);
			if (id === 'fans-chart') {
				fansArtists = readCachedFansChart();
				void fetchFansChart().then((r) => { if (r.length) fansArtists = r; });
			} else {
				const genre = BOOK_GENRES.find((g) => g.id === id)!;
				bookShelves = { ...bookShelves, [id]: readCachedBookShelf(id) };
				void fetchBookShelf(genre).then((r) => { if (r.length) bookShelves = { ...bookShelves, [id]: r }; });
			}
		}
	});
	const firstShelf = $derived(
		firstShelfId(resolveSectionOrder(settings.homeSectionOrder), settings.homeHidden, shelfCount, shelfBudget.per)
	);
	function revealShelves() {
		if (revealed >= shelfBudget.total) {
			revealed = Infinity;
			return;
		}
		revealed += REVEAL_PER_FRAME;
		requestAnimationFrame(revealShelves);
	}

	// Library-track row play (matches librarySongRow's comfortable behavior) + its menu open.
	// quick-261103-tapsplice (Hector 2026-11-03): a shelf row tap splices the song into the
	// listener's queue after current (spliceAndPlay) — played history and the existing tail
	// survive, exactly like a Related tap. The ctx parameter is retained for the call
	// sites' signature parity but is deliberately no longer applied: a splice carries the
	// queue's own context (supersedes the quick-260831-sp9 fresh-play context pass and the
	// quick-261024-sets radio install below).
	function playLibraryTrack(track: Track, ctx: QueueContext) {
		void ctx;
		// quick-260924-pgu: a radio row is a lazy name stub. play() records history with the
		// PRE-resolve object (player.svelte.ts `history.record(track)`), so a raw stub play would
		// write a synthetic `similar-` uid into history whose replay cannot resolve (toEntry drops
		// `resolveByName`). Keyed on the TRACK, not on ctx, so the rule reads "stubs resolve
		// before they splice" wherever a stub shows up; real library tracks splice directly.
		if (track.resolveByName) {
			void playRadioTrack(track);
			return;
		}
		player.tapPlay(track);
	}
	// quick-261103-tapsplice: the radio shelf no longer installs after a tap either — the
	// resolved track splices into the listener's queue like every other song tap.
	// Toast gate copied from playDiscovery(item) above (null = miss OR supersede; only a
	// miss clears pendingTrack).
	async function playRadioTrack(track: Track) {
		const tr = await player.tapStub(track.artist, track.title, track.cover, 'home-discovery');
		if (!tr) {
			if (player.pendingTrack == null) toast.show(t('home.unplayable'));
			return;
		}
	}
	function openTrackMenu(track: Track) {
		menuTrack = track;
		menuOpen = true;
	}
	function libraryRowCover(track: Track): string | null {
		// quick-260615-hep: library rows carry a full Track (uid present) → read through the global
		// reactive signal so a cover resolved elsewhere repaints this row live.
		// quick-261020-latest: the shared pickRowCover read — the cache (name-first = latest write
		// wins) outranks the track's implicit source art, so every tile shows the same latest art
		// as the nowbar (Hector's 2026-10-20 "same song, same cover everywhere" directive). A
		// probe-dead track.cover is skipped inside pickRowCover (quick-261020-dcvr).
		// psi-home-163mb-payload-lcp follow-up: the cache USED to hold the HERO-sized iTunes cover
		// (upgradeArtwork → 1200x1200bb, ~330 KB); these shelf tiles are ≤ ~140 CSS px, so mzstatic
		// URLs were resized to 600px (~45–100 KB). quick-261006-o9t: the resolver now STORES the
		// 400px display variant; quick-261006-o9u: sizedCover downsizes mzstatic AND dzcdn masters
		// to the 400px tile target at render (render-only — the cache keeps the master). Non-mzstatic/
		// non-dzcdn URLs (QQ, netease, YTM, Last.fm) carry no size token and pass through unchanged.
		return sizedCover(
			pickRowCover(
				readChosenCover(track.uid, track.artist, track.title),
				undefined, // no host-explicit cover on home tiles
				undefined, // no component-local lazyCover result (the action only bumps here)
				track.cover,
				readCoverByUidOrName(track.uid, track.artist, track.title)
			),
			TILE_COVER_PX
		);
	}

	onMount(() => {
		// w87: ensure the home-layout config is loaded before cache/refresh reads it. load()
		// is idempotent (its own `loaded` guard), so the layout's onMount call is harmless.
		settings.load();
		// hhd: library + history feed the new local-source shelves. load() is idempotent on both.
		library.load();
		playHistory.load();
		// Hydrate the library shelves instantly from the persisted uid set so the same picks
		// survive page refresh. Falls back to a fresh non-randomize build when no cache exists.
		const libCache = loadLibraryCache();
		if (libCache) applyLibraryCache(libCache);
		else buildLibraryShelves(false);
		// quick-260924-pgu: fires in the first request burst (ahead of the tag/country fan-out) so the
		// shelf lands early; a hidden section spends nothing. buildRadio never throws and returns []
		// on empty history (zero requests), so there is no error path — an empty shelf renders nothing.
		rebuildRadio();

		// Shared link: /?play=<token>. 38-D-11: the DECODER is kept — nothing emits this shape any
		// more, but old links are in the wild and must keep working. 38-D-12: what changed is where
		// it lands. Its payload is now ONLY `current`; the sender's queue is deliberately DROPPED,
		// because the RECIPIENT's queue shape is what survives an arrival (38-D-02/D-07). The old
		// body here did a `setQueue(...)` install plus a FRESH play of the decoded track — a full queue
		// replacement plus a tail regeneration, i.e. exactly the queue nuke this phase exists to stop
		// (GLN-1/GLN-2 wanted continuity, but paid for it with the recipient's whole up-next).
		// Routing through `arriveTrack` gives one behaviour instead of three: cold → armed, paused,
		// no autoplay (38-D-06); warm → splice in after current and play, queue rows intact —
		// identical to a /song/* arrival and to the Android deep link.
		const token = new URLSearchParams(location.search).get('play');
		if (token) {
			const { current } = decodeShare(token);
			if (current) {
				void arriveTrack(current).then((o) => {
					// 38-D-20: only a WARM arrival changed the music under the user, so only it toasts.
					if (o === 'played') toast.show(t('toast.sharedPlaying'));
				});
			}
			// Clear the params via the global window.history (the play-history store is imported as
			// `playHistory`, so `window.history` is the real History API here).
			window.history.replaceState(null, '', location.pathname);
		}

		// Instant render from the cached shelves, then revalidate in the background.
		const cached = loadCache();
		if (cached) {
			applyCache(cached);
			// Re-seed the queue only for the fallback grid (discovery taps resolve-on-tap).
			if (!token && cached.useFallback && cached.fallback.length) {
				player.setQueue(cached.fallback, 'home-discovery');
			}
			loading = false;
			scheduleBackfill(); // FIX-A: backfill covers for the just-applied cached shelves
			// Background revalidate ONLY when the home-layout config changed since the cache was
			// built. When it's unchanged, a non-randomize revalidate would just re-fetch the same
			// deterministic page-1 surface AND overwrite a prior Randomize arrangement — so we
			// keep the cached set instead (user: "after refresh it should show the latest set B,
			// not A"). A config change still revalidates to reconcile the new shelf size/subset.
			if (cached.cfg !== configSig()) void refresh(false, true);
			// 39-D-32: pools older than POOL_STALE_MS revalidate SILENTLY — the fresh pools land in the
			// cache (and a Randomize press) but tiles on screen do not swap until the next app open.
			else if (Date.now() - cached.fetchedAt > POOL_STALE_MS) void revalidatePools();
			// A planned key with no pool (a failed or cut-short first fetch) is fetched on its own, so
			// a transient upstream miss cannot blank a shelf for the whole six hours.
			else if (chartTasks().some((task) => !hasPool(task.key))) void revalidatePools(true);
		} else {
			// Cold cache: full fetch. Seed the queue unless a shared link is taking over.
			refresh(!token);
		}
		// Cycle 3: stage the remaining shelves in over the next frames (see shelfBudget).
		requestAnimationFrame(revealShelves);
	});
	// quick-261102-to0: the download record's quality pair for a fallback tile (display-quality input).
	function homeDlQuality(track: Track) {
		const uid = library.downloadUidFor(track);
		return uid ? library.qualityForDownload(uid) : null;
	}
</script>

{#if data.og}
	<PageOg og={data.og} />
{/if}

<header class="topnav">
	<div class="brand"><Logo /><span class="brand-name"><span>Open</span><span class="brand-music">Music</span></span></div>
	<div class="top-actions">
		<!-- quick-261119-tiponly: SponsoredStrip is now ONLY the ☕ Tip jar pill (all
		     referral sponsors cancelled, Hector 2026-11-19) and lives HERE in the
		     header row, right of the brand and left of the gear — Home's top is
		     one row tall, with no separate strip row below the header. Hiding is
		     still the supporter's choice via Settings → Supporter. -->
		<SponsoredStrip />
		<!-- quick-261224-pou35 (D1-D12): Home's own layout controls, one tap from Home. Opens the ONE
		     editor; the Settings index row is a pointer to that same page, not a copy. -->
		<button class="gear" data-pou="home-customize" aria-label={t('home.customize')} title={t('home.customize')} use:tapBounce onclick={() => goto('/settings/home?from=home')}><LayoutGrid size={20} /></button>
		<button class="gear" aria-label={t('home.settings')} use:tapBounce onclick={() => goto('/settings')}><Settings size={20} /></button>
	</div>
</header>

{#if settings.homeShowSearchPill}
	<button class="searchpill" use:tapBounce onclick={() => goto('/search')}>
		<Search size={16} /> <span>{t('home.searchPill')}</span>
	</button>
{/if}

<!-- quick-261222-deepguide (入門容易，精通艱難）: UNDER search, never over it —
     search-and-play is the first minute; this only signposts the deep layer
     (lyrics / translation / playlists / sync) and dismisses for good. -->
<DeepGuide />

<!-- feat/home-audio-entrances (Hector 2026-12-23): the always-visible quick-entrance
     row — fans chart + every long-form audio family + Cantonese opera, one tap to the
     real destination. It needs no data, so it renders even when a shelf fetch is empty
     or offline (the shelves below still hide when empty). Fixed-size tiles in a
     horizontal scroll row: content never stretches a tile (Dawn NO-STRETCH). -->
<nav class="entrances" aria-label={t('home.audioEntrances')} data-testid="home-entrances">
	{#each HOME_ENTRANCES as e (e.id)}
		{@const Icon = ENTRANCE_ICONS[e.id]}
		<button class="entrance" use:tapBounce onclick={() => goto(e.dest)}>
			<span class="entrance-icon"><Icon size={22} /></span>
			<span class="entrance-label">{t(e.label)}</span>
		</button>
	{/each}
</nav>

<section class="section" class:compact={settings.homeDensity === 'list'}>
	<div class="head">
		<h2>{t('home.topPicks')}</h2>
		{#if settings.showCarModeButton}
			<!-- quick-261116-carmode (Q5): the Car Mode entry — immediately LEFT of the
			     Randomize/refresh button, rendered ONLY when the user opted in via
			     Settings → Car Mode button (default hidden). Entering arms the
			     adaptive pre-buffer via the carMode store; the panel itself is
			     mounted by the (app) layout. Same .more box as Randomize so the
			     pair reads as one control cluster. -->
			<button class="more" use:tapBounce onclick={() => carMode.enter()} aria-label={t('home.carMode')} title={t('home.carMode')}><Car size={16} /></button>
		{/if}
		{#if settings.homeShowRandomize}
			<!-- UI-SPEC §1.7: the chart shelves re-sample locally, so the disabled "Loading…" state is
			     confined to a visible classic section (the only case that still fetches).
			     quick-260927-1fx: press bounce + hover dim, like the shelf headings. -->
			<!-- quick-261006-ico: icon-only Randomize (icon-first UI pass) — the glyph spins while a
			     refresh is in flight, so the loading state stays visible without any text. Labelled
			     via aria-label + title. -->
			<button class="more" class:spinning={loading && classicVisible} use:tapBounce onclick={() => refresh(true, false, true)} disabled={loading && classicVisible} aria-label={t('home.randomize')} title={t('home.randomize')}><RotateCw size={16} /></button>
		{/if}
	</div>

	{#if loading && !useFallback && !hasAnyContent() && !fallbackSongs.length && !anyPlaceholder}
		<!-- Cold-load skeleton: compact-by-default, so match the compact pager shape — a column
		     of 4 compact-row placeholders (40px art + 2 bars), with the next column peeking.
		     39-D-37: never alongside a per-shelf placeholder, so in practice only a classic-only
		     config's first fetch shows it. -->
		<div class="compact-skel-pager">
			{@render compactSkeletonColumn()}
			{@render compactSkeletonColumn()}
		</div>
	{:else if error}
		<!-- quick-261006-ico: icon-only Retry (icon-first UI pass), labelled via aria-label + title. -->
		<p class="error">{error} <button class="retry" use:tapBounce onclick={() => refresh(true)} aria-label={t('common.retry')} title={t('common.retry')}><RotateCw size={16} /></button></p>
	{:else if useFallback}
		<!-- D-06 fallback: the random buildDiversePicks grid (real Tracks → tap-to-play). -->
		<div class="grid">
			{#each fallbackSongs as track (track.uid)}
				<!-- quick-260915-w4f: a pin outranks the tile's inline cover. {@const} must be the immediate
				     child of the {#each}, not of the <button>. -->
				{@const art = readCoverByUidOrName(track.uid, track.artist, track.title) ?? track.cover}
				<!-- quick-261102-syk: .tilewrap carries the sibling ⋮ (see tileMenuBtn). -->
				<div class="tilewrap">
				<button class="tile" use:tapBounce use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); menuTrack = track; menuOpen = true; }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); menuTrack = track; menuOpen = true; }} onclick={() => player.tapPlay(track)}>
					<!-- quick-261102-sfc: cover as a lazy <img> over the gradient (was a CSS url() background,
					     which is never lazy and has no onerror — a dead URL left a blank tile and never reached
					     hideOnError's dead-URL marking). Inserted before .q/.scrim so DOM paint order keeps the
					     badge and scrim above it. -->
					<div class="art" style:background-image={fallbackCover(track.uid)}></div>
					{#if art}<CoverArt src={art} onerror={hideOnError} heal={track} />{/if}
					<!-- quick-261102-to0 (DECISIONS.md §7): the ONE quality derivation (download record > stamps)
					     and the Now Playing tag toggle, like every other quality pill -->
					{#if settings.showQualityTag && displayQualityLabel(track, homeDlQuality(track))}<span class="q">{displayQualityLabel(track, homeDlQuality(track))}</span>{/if}
					<div class="scrim"></div>
					<div class="label">
						<div class="t-title">{names.dnTitle(track.title, track.artist)}</div>
						<div class="t-artist">{names.dnArtist(track.artist)}</div>
					</div>
				</button>
				{@render tileMenuBtn(() => { menuTrack = track; menuOpen = true; })}
				</div>
			{/each}
		</div>
		<FreeBand />
	{:else}
		<!-- PRIMARY: the four Last.fm discovery shelves (D-01/D-02). w87: render each
		     section block in the user's RESOLVED order (resolveSectionOrder drops unknown /
		     appends missing known ids, so a corrupt saved order never blanks the home),
		     skipping any id in settings.homeHidden. The per-section markup lives in the
		     snippets below; only ORDER + the hidden-skip are new. -->
		{#each resolveSectionOrder(settings.homeSectionOrder) as id (id)}
			{#if !settings.homeHidden.includes(id) && (shelfBudget.per[id] ?? 0) > 0}
				{#if id === 'top-hits'}{@render topHitsBlock()}
				{:else if id === 'top-artists'}{@render topArtistsBlock()}
				{:else if id === 'tags'}{@render tagsBlock()}
				{:else if id === 'countries'}{@render countriesBlock()}
				{:else if id === 'songs-of-year'}{@render songsOfYearBlock()}
				{:else if id === 'liked'}{@render likedBlock()}
				{:else if id === 'downloads'}{@render downloadsBlock()}
				{:else if id === 'fav-artists'}{@render favArtistsBlock()}
				{:else if id === 'playlists'}{@render playlistsBlock()}
				{:else if id === 'history'}{@render historyBlock()}
				{:else if id === 'radio'}{@render radioBlock()}
				{:else if id === 'chart-songs'}{@render chartSongsBlock()}
				{:else if id === 'new-releases'}{@render newReleasesBlock()}
				{:else if id === 'chart-artists'}{@render chartArtistsBlock()}
				{:else if id === 'fans-chart'}{@render fansChartBlock()}
				{:else if BOOK_GENRES.some((g) => g.id === id)}{@render bookGenreBlock(BOOK_GENRES.find((g) => g.id === id)!)}
				{:else if id === 'chart-albums'}{@render chartAlbumsBlock()}
				{:else if id === 'yt-trending'}{@render ytTrendingBlock()}
				{:else if id === 'genres'}{@render genresBlock()}
				{:else if id === 'regions'}{@render regionsBlock()}
				{/if}
				{#if id === firstShelf}<FreeBand />{/if}
			{/if}
		{/each}
	{/if}
</section>

<!-- quick-261118-free: Home's footer — one quiet link to the /free manifesto page. -->
<footer class="home-footer">
	<a href="/free" data-testid="footer-free-link">{t('free.footerLink')}</a>
	<a href="/academy" data-testid="footer-academy-link">{t('academy.title')}</a>
</footer>

<!-- D-14: the whole section-title row is one tap target → its destination (chart page /
     library tab / playlist detail). `dest` is built from FIXED in-app paths with any dynamic
     segment encodeURIComponent-wrapped (T-23-08 — same-origin goto, no open redirect).
     quick-260927-1fx: use:tapBounce with no `only` — the button is a LEAF (label + chevron), so the
     whole row bouncing moves no other control under the finger (see tapBounce.ts quick-260919-l9e). -->
<!-- quick-261102-sfc: the 18 shelf titles were bare buttons, so Home's outline had a single h2.
     Wrapping in an <h3> (margin:0, one block child) gives screen readers real headings with zero
     visual change — the button keeps its own type and margins. -->
<!-- quick-261102-syk: pointer/keyboard ⋮ for grid + pile SONG tiles. The tiles are themselves
     <button>s, so the ⋮ cannot nest inside them; it is an absolutely-positioned SIBLING inside a
     .tilewrap wrapper. Mirrors CompactRow's .opt (same label + icon) and opens the same menu the
     long-press / right-click already opens — long-press stays the touch gesture (MENU-03 / D-12). -->
{#snippet tileMenuBtn(open: () => void)}
	<button type="button" class="tilemenu" aria-label={t('menu.options')} title={t('menu.options')} onclick={open}><MoreVertical size={18} /></button>
{/snippet}

{#snippet titleNav(label: string, dest: string)}
	<h3 class="subhead">
		<button class="subhead-nav" use:tapBounce aria-label={`${label}, ${t('home.seeAll')}`} onclick={() => goto(dest)}>
			<span class="subhead-label">{label}</span>
			<ChevronRight class="subhead-chev dir-flip" size={18} />
		</button>
	</h3>
{/snippet}

<!-- quick-260927-1fx: 39-D-33 (UI-SPEC §1.2) is SUPERSEDED — every chart shelf now has a see-all
     page (/charts/shelf/[kind]/[id] lists the whole POOL the shelf samples from, 39-D-26), so the
     plain <h3> titleStatic heading is gone and chart headings are titleNav like every other shelf.
     `.subhead-label` still gives the single-line ellipsis ("Trending on YouTube · United Arab Emirates"). -->

<!-- quick-260618-goe: one ARTIST tile for the 3×3 grid mode — round cover + centered name,
     tap opens the artist page (artists are name-only: no ⋮, no long-press, mirroring CompactRow's
     artist variant). Reuses the .tile shell with .art.round + a name-only .label. -->
{#snippet artistGridTile(name: string, cover: string | null)}
	<!-- quick-260910-qjv: artist tap feedback, parity with song rows -->
	<button class="tile artist-tile" use:tapBounce onclick={() => goto(names.artistHref(name))}>
		<div class="art round" style:background-image={fallbackCover(name)}>
			{#if cover}<img class="al-cover-img" src={cover} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
		</div>
		<div class="artist-name" use:marquee><span class="marquee-inner">{names.dnArtist(name)}</span></div>
	</button>
{/snippet}

<!-- Compact-row skeleton (UI-SPEC §2): 40px art + 2 bars (62%/40%), 4 per column. -->
{#snippet compactSkeletonColumn()}
	<div class="compact-skel-col" aria-hidden="true">
		{#each Array(4) as _, i (i)}
			<div class="compact-skel-row">
				<span class="cs-art sk"></span>
				<span class="cs-meta">
					<span class="cs-bar cs-bar-title sk"></span>
					<span class="cs-bar cs-bar-sub sk"></span>
				</span>
			</div>
		{/each}
	</div>
{/snippet}

<!-- 39-D-38 (UI-SPEC §1.7): a planned chart shelf with nothing sampled holds its slot in section order,
     so a slow Top songs never pops in above shelves that already landed. Heading bar + a body matched
     to the shelf's density; replaced in place by the real shelf, or removed when it settles empty. -->
{#snippet shelfPlaceholder(density: HomeDensity, round = false)}
	<!-- quick-261102-syk: bind:clientWidth feeds the grid branch's column maths. -->
	<div class="ph" aria-hidden="true" bind:clientWidth={phWidth}>
		<div class="ph-head"><span class="sk ph-bar"></span></div>
		{#if density === 'list'}
			<div class="compact-skel-pager">
				{@render compactSkeletonColumn()}
				{@render compactSkeletonColumn()}
			</div>
		{:else if density === 'grid'}
			{@const phCols = gridColumns(phWidth)}
			<!-- quick-261102-syk: same cols × rows as the real HomeGridPager page, so no height jump. -->
			<div class="grid ph-grid" style:--cols={phCols}>
				{#each Array(phCols * gridRowsPerPage(phCols)) as _, i (i)}<span class="sk ph-cell"></span>{/each}
			</div>
		{:else}
			<div class="albumrow">
				{#each Array(4) as _, i (i)}
					<span class="ph-tile">
						<span class="sk ph-cover" class:round></span>
						<span class="cs-bar cs-bar-title sk"></span>
						<span class="cs-bar cs-bar-sub sk"></span>
					</span>
				{/each}
			</div>
		{/if}
	</div>
{/snippet}

{#snippet topHitsBlock()}
	{#if topHits.length}
		{@render titleNav(t('home.topHits'), '/charts/top')}
		{@render discoveryShelf(topHits, densityOf('top-hits'))}
	{/if}
{/snippet}

{#snippet topArtistsBlock()}
	{#if topArtists.length}
		{@render titleNav(t('home.topArtists'), '/charts/top?tab=artists')}
		{@render artistShelf(topArtists, densityOf('top-artists'))}
	{/if}
{/snippet}

<!-- quick-261214-fans: Fans chart shelf — artist tiles ranked by Deezer fan count. -->
{#snippet fansChartBlock()}
	{#if fansArtists.length}
		{@render titleNav(t('home.fansChart'), '/charts/fans')}
		{#if densityOf('fans-chart') === 'list'}
			<CompactPager items={compactSlice(fansArtists)} key={(a) => a.name}>
				{#snippet row(a: FansArtist)}
					<CompactRow
						variant="album"
						title={names.dnArtist(a.name)}
						subtitle={a.fans != null ? `${formatFans(a.fans)} ${t('deezer.fans')}` : ''}
						cover={a.image}
						seed={a.name}
						onopen={() => goto(names.artistHref(a.name))}
					/>
				{/snippet}
			</CompactPager>
		{:else}
			<div class="albumrow" use:dragScroll>
				{#each fansArtists as a (a.name)}
					<button class="album" use:tapBounce onclick={() => goto(names.artistHref(a.name))}>
						<span class="al-cover round" style:background-image={fallbackCover(a.name)}>
							{#if a.image}<img class="al-cover-img" src={a.image} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
						</span>
						<span class="al-name center" use:marquee><span class="marquee-inner">{names.dnArtist(a.name)}</span></span>
						{#if a.fans != null}<span class="al-sub center">{formatFans(a.fans)} {t('deezer.fans')}</span>{/if}
					</button>
				{/each}
			</div>
			<ShelfChevrons />
		{/if}
	{/if}
{/snippet}

<!-- quick-261214-books-home: one long-form entrance shelf (series tiles -> Books tab genre). -->
{#snippet bookGenreBlock(genre: BookGenre)}
	{@const series = bookShelves[genre.id] ?? []}
	{#if series.length}
		{@render titleNav(t(genre.label), `/library?tab=books&genre=${encodeURIComponent(genre.q)}`)}
		<div class="albumrow" use:dragScroll>
			{#each series as s (s.key)}
				<button class="album" use:tapBounce onclick={() => goto(`/library?tab=books&genre=${encodeURIComponent(genre.q)}`)}>
					<span class="al-cover" style:background-image={fallbackCover(s.name)}>
						{#if s.cover}<img class="al-cover-img" src={s.cover} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
					</span>
					<span class="al-name" use:marquee><span class="marquee-inner">{names.dnTitle(s.name)}</span></span>
					{#if s.narrator}<span class="al-sub" use:marquee><span class="marquee-inner">{names.dnArtist(s.narrator)}</span></span>{/if}
				</button>
			{/each}
		</div>
		<ShelfChevrons />
	{/if}
{/snippet}

<!-- A list/pile/grid ARTIST shelf (classic Top artists + chart Top artists share it). Artists are
     name-only: tap opens the artist page, no ⋮, no long-press. -->
{#snippet artistShelf(artists: DiscoveryArtist[], density: HomeDensity)}
	{#if density === 'list'}
		<CompactPager items={compactSlice(artists)} key={(a) => a.name}>
			{#snippet row(a: DiscoveryArtist)}
				<CompactRow
					variant="artist"
					title={names.dnArtist(a.name)}
					cover={tileCover({ image: a.image, mbid: a.mbid, artistName: a.name })}
					seed={a.name}
					onopen={() => goto(names.artistHref(a.name))}
				/>
			{/snippet}
		</CompactPager>
	{:else if density === 'grid'}
		<!-- 3×3 artist grid (decision documented in SUMMARY): reuse the .tile shell with a
		     ROUND .art cover + a centered name label (artists are name-only, no ⋮/long-press). -->
		<HomeGridPager items={artists.slice(0, 27)} key={(a) => a.name}>
			{#snippet row(a: DiscoveryArtist)}
				{@const artistCover = tileCover({ image: a.image, mbid: a.mbid, artistName: a.name })}
				{@render artistGridTile(a.name, artistCover)}
			{/snippet}
		</HomeGridPager>
	{:else}
		<div class="albumrow" use:dragScroll>
			{#each artists as a (a.name)}
				{@const artistCover = tileCover({ image: a.image, mbid: a.mbid, artistName: a.name })}
				<button class="album" use:tapBounce onclick={() => goto(names.artistHref(a.name))}>
					<span class="al-cover round" style:background-image={fallbackCover(a.name)}>
						{#if artistCover}<img class="al-cover-img" src={artistCover} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
					</span>
					<span class="al-name center" use:marquee><span class="marquee-inner">{names.dnArtist(a.name)}</span></span>
				</button>
			{/each}
		</div>
		<!-- quick-260919-et3: ShelfChevrons resolves its target as root.previousElementSibling,
		     so it MUST stay the IMMEDIATE sibling after the .albumrow it drives. It renders
		     nothing below 1024px (display:none), so the mobile DOM gains one inert element
		     per shelf and no layout space at all. -->
		<ShelfChevrons />
	{/if}
{/snippet}

<!-- A reusable list/pile/grid discovery shelf (top-hits / tags / countries share it).
     quick-260618-goe: param is now a HomeDensity ('list'|'pile'|'grid'), not a boolean. -->
{#snippet discoveryShelf(items: DiscoveryTrack[], density: HomeDensity, coverOnPlay = true)}
	{#if density === 'list'}
		<CompactPager items={compactSlice(items)} key={(item) => item.artist + ' ' + item.title}>
			{#snippet row(item: DiscoveryTrack)}
				<CompactRow
					title={names.dnTitle(item.title, item.artist)}
					subtitle={names.dnArtist(item.artist)}
					cover={tileCover(item)}
					seed={item.artist + item.title}
					onplay={() => playDiscovery(item, coverOnPlay ? item.image : null)}
					onrequestmenu={() => tileMenu(item)}
				/>
			{/snippet}
		</CompactPager>
	{:else if density === 'grid'}
		<!-- 3×3 paginated cover grid (decision #1). Reuses the .tile/.scrim/.label markup;
		     capped at 27 by both the slice here and the component (belt-and-braces). -->
		<HomeGridPager items={items.slice(0, 27)} key={(item) => item.artist + ' ' + item.title}>
			{#snippet row(item: DiscoveryTrack)}
				<!-- quick-261102-syk: .tilewrap carries the sibling ⋮ (see tileMenuBtn). -->
				<div class="tilewrap">
				<button class="tile" use:tapBounce use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); tileMenu(item); }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); tileMenu(item); }} onclick={() => playDiscovery(item, coverOnPlay ? item.image : null)}>
					<div class="art" style:background-image={fallbackCover(item.artist + item.title)}></div>
					{#if tileCover(item)}<CoverArt src={tileCover(item)} onerror={hideOnError} heal={item} />{/if}
					<div class="scrim"></div>
					<div class="label">
						<div class="t-title">{names.dnTitle(item.title, item.artist)}</div>
						<div class="t-artist">{names.dnArtist(item.artist)}</div>
					</div>
				</button>
				{@render tileMenuBtn(() => tileMenu(item))}
				</div>
			{/snippet}
		</HomeGridPager>
	{:else}
		<div class="albumrow" use:dragScroll>
			{#each items as item (item.artist + ' ' + item.title)}
				<!-- DiscoveryTrack carries NO uid → resolve-on-view is via scheduleBackfill + the global
				     reactive signal (NOT use:lazyCover, which needs a Track); no synthetic uid stub. -->
				<!-- quick-261102-syk: .tilewrap carries the sibling ⋮ (see tileMenuBtn). -->
				<div class="tilewrap">
				<button class="album" use:tapBounce use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); tileMenu(item); }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); tileMenu(item); }} onclick={() => playDiscovery(item, coverOnPlay ? item.image : null)}>
					<span class="al-cover" style:background-image={fallbackCover(item.artist + item.title)}>
						{#if tileCover(item)}<CoverArt src={tileCover(item)} onerror={hideOnError} heal={item} />{/if}
					</span>
					<span class="al-name" use:marquee><span class="marquee-inner">{names.dnTitle(item.title, item.artist)}</span></span>
					<span class="al-count" use:marquee><span class="marquee-inner">{names.dnArtist(item.artist)}</span></span>
				</button>
				{@render tileMenuBtn(() => tileMenu(item))}
				</div>
			{/each}
		</div>
		<ShelfChevrons />
	{/if}
{/snippet}

{#snippet tagsBlock()}
	{#each tagShelves.slice(0, shelfBudget.per.tags ?? 0) as shelf (shelf.label)}
		{@render titleNav(t('home.tagShelf', { tag: shelf.label }), '/charts/tags/' + encodeURIComponent(shelf.label))}
		{@render discoveryShelf(shelf.tracks, densityOf('tags'))}
	{/each}
{/snippet}

{#snippet countriesBlock()}
	{#each countryShelves.slice(0, shelfBudget.per.countries ?? 0) as shelf (shelf.label)}
		{@render titleNav(t('home.countryShelf', { country: shelf.label }), '/charts/countries/' + encodeURIComponent(shelf.label))}
		{@render discoveryShelf(shelf.tracks, densityOf('countries'))}
	{/each}
{/snippet}

{#snippet songsOfYearBlock()}
	{@render titleNav(t('home.songsOfYear'), '/charts/songs-of-year')}
	<div class="soy-regions">
		{#each soyRegions as r (r.id)}
			<button type="button" class="soy-card" onclick={() => goto(r.href)} use:tapBounce aria-label={t(r.titleKey)}>
				<img class="soy-flag" src={r.img} alt="" draggable="false" />
				<span class="soy-label">
					<span class="soy-title">{t(r.titleKey)}</span>
					<span class="soy-count">{r.count} {t('pack.songs')}</span>
				</span>
			</button>
		{/each}
	</div>
{/snippet}

<!-- Chart shelves (UI-SPEC §1.1): each renders NOTHING — no header — while its sampled pool is
     empty, like the library blocks, except for its placeholder while a visible fetch for it is in
     flight (39-D-38). Titles are region-qualified with the localized region name. -->
{#snippet chartSongsBlock()}
	{@const items = sampledSongs(poolKey('chart-songs', chartRegion))}
	{#if items.length}
		{@render titleNav(t('home.chartSongs', { region: regionLabel(chartRegion, settings.appLang) }), '/charts/shelf/chart-songs/' + encodeURIComponent(chartRegion))}
		{@render discoveryShelf(items, densityOf('chart-songs'))}
	{:else if isPlanned(poolKey('chart-songs', chartRegion))}
		{@render shelfPlaceholder(densityOf('chart-songs'))}
	{/if}
{/snippet}

{#snippet newReleasesBlock()}
	{@const items = sampledSongs(poolKey('new-releases', chartRegion))}
	{#if items.length}
		{@render titleNav(t('home.newReleases', { region: regionLabel(chartRegion, settings.appLang) }), '/charts/shelf/new-releases/' + encodeURIComponent(chartRegion))}
		{@render discoveryShelf(items, densityOf('new-releases'))}
	{:else if isPlanned(poolKey('new-releases', chartRegion))}
		{@render shelfPlaceholder(densityOf('new-releases'))}
	{/if}
{/snippet}

{#snippet chartArtistsBlock()}
	{@const items = sampledArtists(poolKey('chart-artists', chartRegion))}
	{#if items.length}
		{@render titleNav(t('home.chartArtists', { region: regionLabel(chartRegion, settings.appLang) }), '/charts/shelf/chart-artists/' + encodeURIComponent(chartRegion))}
		{@render artistShelf(items, densityOf('chart-artists'))}
	{:else if isPlanned(poolKey('chart-artists', chartRegion))}
		{@render shelfPlaceholder(densityOf('chart-artists'), true)}
	{/if}
{/snippet}

{#snippet chartAlbumsBlock()}
	{@const items = sampledAlbums(poolKey('chart-albums', chartRegion))}
	{#if items.length}
		{@render titleNav(t('home.chartAlbums', { region: regionLabel(chartRegion, settings.appLang) }), '/charts/shelf/chart-albums/' + encodeURIComponent(chartRegion))}
		{@render albumShelf(items, densityOf('chart-albums'))}
	{:else if isPlanned(poolKey('chart-albums', chartRegion))}
		{@render shelfPlaceholder(densityOf('chart-albums'))}
	{/if}
{/snippet}

<!-- A list/pile/grid ALBUM shelf, structurally the discoveryShelf skeleton.
     39-D-36: a tap opens the existing name-only album page through chartAlbumHref
     (/album/{name}?artist= → Last.fm album.getinfo tracklist + enrichAlbum + deezerAlbum), so the
     tap itself costs zero calls; Apple's ' - EP' / ' - Single' is stripped at parse AND in the href
     builder. No long-press anywhere here: an album has no song to resolve (UI-14).
     quick-260926-hze: all three taps go through names.lockUrl, so the title and artist follow the
     script lock; getAlbumTracklist rescues a reloaded locked title that Last.fm keys in the other
     script. -->
{#snippet albumShelf(items: ChartAlbum[], density: HomeDensity)}
	{#if density === 'list'}
		<CompactPager items={compactSlice(items)} key={(a) => a.artist + ' ' + a.name}>
			{#snippet row(a: ChartAlbum)}
				<CompactRow
					variant="album"
					title={names.dnTitle(a.name)}
					subtitle={names.dnArtist(a.artist)}
					cover={a.image}
					seed={a.artist + a.name}
					onopen={() => goto(names.lockUrl(chartAlbumHref(a)))}
				/>
			{/snippet}
		</CompactPager>
	{:else if density === 'grid'}
		<HomeGridPager items={items.slice(0, 27)} key={(a) => a.artist + ' ' + a.name}>
			{#snippet row(a: ChartAlbum)}
				<button class="tile" use:tapBounce onclick={() => goto(names.lockUrl(chartAlbumHref(a)))}>
					<div class="art" style:background-image={fallbackCover(a.artist + a.name)}></div>
					{#if a.image}<CoverArt src={a.image} onerror={hideOnError} />{/if}
					<div class="scrim"></div>
					<div class="label">
						<div class="t-title">{names.dnTitle(a.name)}</div>
						<div class="t-artist">{names.dnArtist(a.artist)}</div>
					</div>
				</button>
			{/snippet}
		</HomeGridPager>
	{:else}
		<div class="albumrow" use:dragScroll>
			{#each items as a (a.artist + ' ' + a.name)}
				<button class="album" use:tapBounce onclick={() => goto(names.lockUrl(chartAlbumHref(a)))}>
					<span class="al-cover" style:background-image={fallbackCover(a.artist + a.name)}>
						{#if a.image}<CoverArt src={a.image} onerror={hideOnError} />{/if}
					</span>
					<span class="al-name" use:marquee><span class="marquee-inner">{names.dnTitle(a.name)}</span></span>
					<span class="al-count" use:marquee><span class="marquee-inner">{names.dnArtist(a.artist)}</span></span>
				</button>
			{/each}
		</div>
		<!-- quick-260919-et3: must stay the IMMEDIATE sibling after the .albumrow it drives. -->
		<ShelfChevrons />
	{/if}
{/snippet}

<!-- 39-D-34 (UI-15 / research A12): a Trending tap passes a NULL cover. Google-hosted thumbnails
     (some are 16:9 i.ytimg frames, often unloadable for CN-facing users) blank the NowPlaying hero,
     which paints the cover as a CSS background with no error event. With null, play() runs the
     normal iTunes-first cover chain while the tile itself still shows the thumbnail. A deliberate
     deviation from CONTEXT's tap line, accepted at plan review. -->
{#snippet ytTrendingBlock()}
	{@const items = sampledSongs(poolKey('yt-trending', chartRegion))}
	{#if items.length}
		{@render titleNav(t('home.ytTrending', { region: regionLabel(chartRegion, settings.appLang) }), '/charts/shelf/yt-trending/' + encodeURIComponent(chartRegion))}
		{@render discoveryShelf(items, densityOf('yt-trending'), false)}
	{:else if isPlanned(poolKey('yt-trending', chartRegion))}
		{@render shelfPlaceholder(densityOf('yt-trending'))}
	{/if}
{/snippet}

{#snippet genresBlock()}
	{#each genreShelves.slice(0, shelfBudget.per.genres ?? 0) as shelf (shelf.key)}
		{#if shelf.items.length}
			{@render titleNav(t(CHART_GENRE_LABEL[shelf.id]), '/charts/shelf/genre/' + encodeURIComponent(shelf.id))}
			{@render discoveryShelf(shelf.items, densityOf('genres'))}
		{:else}
			{@render shelfPlaceholder(densityOf('genres'))}
		{/if}
	{/each}
{/snippet}

{#snippet regionsBlock()}
	{#each regionShelves.slice(0, shelfBudget.per.regions ?? 0) as shelf (shelf.key)}
		{#if shelf.items.length}
			{@render titleNav(t('home.chartSongs', { region: regionLabel(shelf.cc, settings.appLang) }), '/charts/shelf/region/' + encodeURIComponent(shelf.cc))}
			{@render discoveryShelf(shelf.items, densityOf('regions'))}
		{:else}
			{@render shelfPlaceholder(densityOf('regions'))}
		{/if}
	{/each}
{/snippet}

{#snippet librarySongRow(track: Track, ctx: QueueContext)}
	<!-- quick-260615-hep: uid-first reactive read; lazyCover resolves-on-view (writes both cache layers
	     internally) and bumps the global signal so this reactive rowCover recomputes + the <img> paints. -->
	{@const rowCover = libraryRowCover(track)}
	<!-- quick-261102-syk: .tilewrap carries the sibling ⋮ (see tileMenuBtn); the stray second `>` that
	     followed this button's opening tag (a literal text node in the flex column) is gone. -->
	<div class="tilewrap">
	<button class="album" use:tapBounce use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); menuTrack = track; menuOpen = true; }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); menuTrack = track; menuOpen = true; }} onclick={() => playLibraryTrack(track, ctx)}>
		<!-- psi-home-163mb-payload-lcp follow-up: gradient-only background; the lazy <img> paints the
		     cover (a CSS url() background is never lazy, so every off-screen pile cover loaded eagerly). -->
		<span class="al-cover" use:lazyCover={{ track, onResolved: () => bumpCoverVersion() }} style:background-image={fallbackCover(track.uid)}>
			{#if rowCover}<CoverArt src={rowCover} onerror={hideOnError} heal={track} />{/if}
		</span>
		<span class="al-name" use:marquee><span class="marquee-inner">{names.dnTitle(track.title, track.artist)}</span></span>
		<span class="al-count" use:marquee><span class="marquee-inner">{names.dnArtist(track.artist)}</span></span>
	</button>
	{@render tileMenuBtn(() => { menuTrack = track; menuOpen = true; })}
	</div>
{/snippet}

<!-- A reusable list/pile/grid library track shelf (liked / downloads / history / playlists).
     quick-260618-goe: param is now a HomeDensity ('list'|'pile'|'grid'), not a boolean. -->
{#snippet libraryShelf(tracks: Track[], density: HomeDensity, ctx: QueueContext)}
	{#if density === 'list'}
		<CompactPager items={compactSlice(tracks)} key={(track) => track.uid}>
			{#snippet row(track: Track)}
				<CompactRow
					title={names.dnTitle(track.title, track.artist)}
					subtitle={names.dnArtist(track.artist)}
					cover={libraryRowCover(track)}
					seed={track.uid}
					track={track}
					onplay={() => playLibraryTrack(track, ctx)}
					onrequestmenu={() => openTrackMenu(track)}
				/>
			{/snippet}
		</CompactPager>
	{:else if density === 'grid'}
		<!-- 3×3 paginated cover grid (decision #1). Library tracks carry a uid → key by uid and
		     resolve covers via use:lazyCover (like librarySongRow), reusing the .tile markup. -->
		<HomeGridPager items={tracks.slice(0, 27)} key={(track) => track.uid}>
			{#snippet row(track: Track)}
				{@const rowCover = libraryRowCover(track)}
				<!-- quick-261102-syk: .tilewrap carries the sibling ⋮ (see tileMenuBtn). -->
				<div class="tilewrap">
				<button class="tile" use:tapBounce use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); openTrackMenu(track); }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); openTrackMenu(track); }} onclick={() => playLibraryTrack(track, ctx)}>
					<!-- quick-261102-sfc: same lazy <img> + onerror as the pile row above — a CSS url()
					     background was eager and a dead URL left a blank tile instead of the gradient. -->
					<div class="art" use:lazyCover={{ track, onResolved: () => bumpCoverVersion() }} style:background-image={fallbackCover(track.uid)}></div>
					{#if rowCover}<CoverArt src={rowCover} onerror={hideOnError} heal={track} />{/if}
					<div class="scrim"></div>
					<div class="label">
						<div class="t-title">{names.dnTitle(track.title, track.artist)}</div>
						<div class="t-artist">{names.dnArtist(track.artist)}</div>
					</div>
				</button>
				{@render tileMenuBtn(() => openTrackMenu(track))}
				</div>
			{/snippet}
		</HomeGridPager>
	{:else}
		<div class="albumrow" use:dragScroll>
			{#each tracks as track (track.uid)}{@render librarySongRow(track, ctx)}{/each}
		</div>
		<ShelfChevrons />
	{/if}
{/snippet}

{#snippet likedBlock()}
	{#if likedShelf.length}
		{@render titleNav(t('settings.homeSectionLiked'), '/library?tab=liked')}
		{@render libraryShelf(likedShelf, densityOf('liked'), 'liked')}
	{/if}
{/snippet}

{#snippet downloadsBlock()}
	{#if downloadsShelf.length}
		{@render titleNav(t('settings.homeSectionDownloads'), '/library?tab=downloads')}
		{@render libraryShelf(downloadsShelf, densityOf('downloads'), 'downloads')}
	{/if}
{/snippet}

{#snippet historyBlock()}
	{#if historyShelf.length}
		{@render titleNav(t('settings.homeSectionHistory'), '/library?tab=history')}
		{@render libraryShelf(historyShelf, densityOf('history'), 'history')}
	{/if}
{/snippet}

<!-- quick-260924-pgu: libraryShelf gives list/grid/pile density, long-press
     TrackMenu (which resolves `resolveByName` stubs on demand, same as album rows), and
     use:lazyCover on-view cover resolution for stubs whose Last.fm/Deezer image was missing.
     quick-260927-1fx: the header opens the same buildRadio draw in full rows; it used to fall back to
     /library?tab=history only because no radio page existed.
     quick-260927-2cy: that page is now the Library's Radio tab (/library?tab=radio) — the one-day-old
     /radio route was folded in so the desktop rail's one-entry-per-tab model and the mobile Library
     tab both light correctly. -->
{#snippet radioBlock()}
	{#if radioShelf.length}
		{@render titleNav(t('settings.homeSectionRadio'), '/library?tab=radio')}
		{@render libraryShelf(radioShelf, densityOf('radio'), 'home-discovery')}
	{/if}
{/snippet}

{#snippet favArtistsBlock()}
	{#if favArtistsShelf.length}
		{@render titleNav(t('settings.homeSectionFavArtists'), '/library?tab=fav-artists')}
		{#if densityOf('fav-artists') === 'list'}
			<CompactPager items={compactSlice(favArtistsShelf)} key={(a) => a.name}>
				{#snippet row(a: { name: string })}
					<CompactRow
						variant="artist"
						title={names.dnArtist(a.name)}
						cover={tileCover({ image: null, mbid: null, artistName: a.name })}
						seed={a.name}
						onopen={() => goto(names.artistHref(a.name))}
					/>
				{/snippet}
			</CompactPager>
		{:else if densityOf('fav-artists') === 'grid'}
			<HomeGridPager items={favArtistsShelf.slice(0, 27)} key={(a) => a.name}>
				{#snippet row(a: { name: string })}
					{@render artistGridTile(a.name, tileCover({ image: null, mbid: null, artistName: a.name }))}
				{/snippet}
			</HomeGridPager>
		{:else}
			<div class="albumrow" use:dragScroll>
				{#each favArtistsShelf as a (a.name)}
					{@const artistCover = tileCover({ image: null, mbid: null, artistName: a.name })}
					<button class="album" use:tapBounce onclick={() => goto(names.artistHref(a.name))}>
						<span class="al-cover round" style:background-image={fallbackCover(a.name)}>
							{#if artistCover}<img class="al-cover-img" src={artistCover} loading="lazy" decoding="async" alt="" onerror={hideOnError} />{/if}
						</span>
						<span class="al-name center" use:marquee><span class="marquee-inner">{names.dnArtist(a.name)}</span></span>
					</button>
				{/each}
			</div>
			<ShelfChevrons />
		{/if}
	{/if}
{/snippet}

{#snippet playlistsBlock()}
	{#each playlistShelves.slice(0, shelfBudget.per.playlists ?? 0) as shelf (shelf.id)}
		<!-- D-13: per-playlist shelf deep-links to THAT playlist's detail (tab=playlists +
		     the playlist id), NOT the generic Playlists tab. id is encodeURIComponent-wrapped. -->
		{@render titleNav(shelf.name, '/library?tab=playlists&playlist=' + encodeURIComponent(shelf.id))}
		{@render libraryShelf(shelf.tracks, densityOf('playlists'), 'playlist')}
	{/each}
{/snippet}

<TrackMenu track={menuTrack} open={menuOpen} loading={menuLoading} onclose={() => { menuOpen = false; menuLoading = false; menuGen++; }} />

<style>
	/* quick-261118-free: Home footer link to /free. */
	.home-footer { text-align: center; margin: 28px 0 8px; font-size: 0.8125rem; }
	.home-footer a { color: var(--color-text-muted); text-decoration: none; font-weight: 600; display: inline-block; padding: 12px 8px; }
	.home-footer a:hover { color: var(--color-text); }
	.topnav { display: flex; align-items: center; justify-content: space-between; padding: 14px 0 10px; }
	/* quick-261119-tiponly: the header's right-side cluster — tip-jar pill + gear, one row. */
	.top-actions { display: flex; align-items: center; gap: 8px; }
	.brand { display: flex; align-items: center; gap: 8px; font-weight: 800; font-size: 1.35rem; }
	.brand-music { color: var(--color-primary); }
	/* quick-261224-pou35: the row holds two 48px buttons now, so on a small phone the wordmark gives up
	   the room: it scales down with the viewport, then (when it cannot fit whole) wraps out of the
	   one-line box and leaves the logo alone. Intrinsic, no new breakpoint; no button leaves the screen. */
	.topnav .brand { flex: 0 1 auto; min-width: 40px; height: 40px; flex-wrap: wrap; overflow: hidden; font-size: clamp(1.15rem, 10.7vw - 20px, 1.35rem); }
	.topnav .brand-name { line-height: 40px; white-space: nowrap; }
	.topnav .top-actions { flex: none; gap: 0; }
	/* openmusic-pilot-fixes #1: the BOX is the 48px floor (a11y node bounds), the visible 38px
	   hover circle is the padding box inside a 5px transparent border. */
	.gear { position: relative; background: none; border: 5px solid transparent; background-clip: padding-box; color: var(--color-text); cursor: pointer; width: var(--tap-min); height: var(--tap-min); display: grid; place-items: center; border-radius: 50%; transition: opacity 0.15s ease; }
	/* quick-261102-sfc: Android 48dp touch floor (PRODUCT.md: APK is first-class); hit box only,
	   glyph/circle unchanged — the ::after belongs to the button for hit-testing. 38 + 2×5 = 48. */
	.gear:hover { background: var(--color-surface-2); }
	.searchpill {
		width: 100%; text-align: start; background: var(--color-surface-2);
		border: 1px solid var(--color-border); border-radius: 999px;
		padding: 11px 16px; color: var(--color-text-muted); font-size: 0.8125rem;
		/* quick-261102-sfc: Android 48dp touch floor (was ~37px tall from padding alone). */
		min-height: 48px;
		display: flex; align-items: center; gap: 8px; cursor: pointer; margin-bottom: 18px;
		transition: opacity 0.15s ease;
	}
	/* feat/home-audio-entrances: fixed tiles, horizontal scroll, label clamps to two
	   lines — a long locale label can never stretch or overflow the tile/row. */
	.entrances {
		display: flex; gap: 10px; overflow-x: auto; padding: 2px 2px 14px;
		scrollbar-width: none; -webkit-overflow-scrolling: touch;
	}
	.entrances::-webkit-scrollbar { display: none; }
	.entrance {
		flex: 0 0 76px; width: 76px; min-width: 0; min-height: 76px;
		display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px;
		background: var(--color-surface-2); border: 1px solid var(--color-border);
		border-radius: 16px; padding: 10px 6px; cursor: pointer; color: var(--color-text);
	}
	.entrance-icon { display: flex; color: var(--color-accent, var(--color-text)); }
	.entrance-label {
		font-size: 0.72rem; line-height: 1.25; text-align: center; max-width: 100%;
		display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2;
		-webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
	}
	/* quick-261006-ico: center (was baseline) — the Randomize slot is an icon-only circle now,
	   and baseline alignment sat it oddly low next to the h2. */
	.section .head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
	.section h2 { font-size: calc(1.1rem * var(--fs-title, 1)); margin: 0; }
	/* D-14: section title is a full-row tap target (title + trailing chevron). Keeps the old
	   .subhead typography (0.95rem/700); ≥44px touch height. quick-260927-1fx: the chevron now
	   trails the title text directly (no margin-inline-start:auto); the button stays full-width, so the tap
	   target is unchanged, and .subhead-label still ellipsizes a long title with the chevron visible. */
	/* 39-D-33 superseded by quick-260927-1fx: the static variant is gone. */
	.subhead { margin: 0; }
	.subhead-nav {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: var(--tap-min);
		margin: 12px 16px 12px 0;
		padding: 0;
		padding-inline-end: 6px;
		background: none;
		border: none;
		text-align: start;
		color: var(--color-text);
		font-size: calc(0.95rem * var(--fs-title, 1));
		font-weight: 700;
		cursor: pointer;
		transition: opacity 0.15s ease;
	}
	.subhead-label { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.subhead-nav :global(.subhead-chev) { flex: none; color: var(--color-text-muted); height: 18px; width: 18px;}
	/* quick-260927-1fx: hover dim on the whole row (headings, Randomize, Retry, gear, search pill),
	   behind (hover: hover) so it never latches under a finger on touch (MENU-03 / D-12). */
	@media (hover: hover) {
		.subhead-nav:hover, .more:not(:disabled):hover, .retry:hover, .gear:hover, .searchpill:hover { opacity: 0.7; }
	}
	/* Compact-row cold-load skeleton (UI-SPEC §2): mirrors the compact pager column shape. */
	.compact-skel-pager { display: flex; gap: 12px; overflow: hidden; }
	.compact-skel-col { flex: 0 0 90vw; max-width: 90vw; display: flex; flex-direction: column; gap: 8px; }
	@media (min-width: 640px) { .compact-skel-col { flex-basis: 420px; max-width: 420px; } }
	.compact-skel-row { display: flex; align-items: center; gap: 8px; min-height: 44px; }
	.cs-art { width: 40px; height: 40px; border-radius: 6px; flex: none; }
	.cs-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
	/* quick-261102-syk: on the --radius-sm token (was an off-scale 5px). */
	.cs-bar { height: 11px; border-radius: var(--radius-sm); }
	.cs-bar-title { width: 62%; }
	.cs-bar-sub { width: 40%; height: 9px; }
	/* 39-D-38: per-shelf placeholder (UI-SPEC §1.7). The heading row copies .subhead-nav's box; the
	   pile tile copies .album / .al-cover sizes; list and grid reuse the skeleton pager and .grid. */
	.ph-head { min-height: 44px; display: flex; align-items: center; margin: 14px 16px 14px 0; }
	.ph-bar { height: 12px; width: 40%; border-radius: var(--radius-sm); } /* quick-261102-syk: token, was 6px */
	.ph-tile { flex: 0 0 calc(130px * var(--cover-scale, 1)); display: flex; flex-direction: column; gap: 4px; }
	/* quick-261102-syk: 8px like .al-cover (see there). */
	.ph-cover { width: calc(130px * var(--cover-scale, 1)); height: calc(130px * var(--cover-scale, 1)); border-radius: 8px; }
	.ph-cover.round { border-radius: 50%; }
	.section.compact .ph-tile { flex-basis: calc(96px * var(--cover-scale, 1)); }
	.section.compact .ph-cover { width: calc(96px * var(--cover-scale, 1)); height: calc(96px * var(--cover-scale, 1)); }
	.ph-cell { aspect-ratio: 1 / 1; border-radius: var(--radius-md); }
	/* quick-261006-ico: icon-only ghost circles (40px targets) — the Randomize / Retry labels
	   now live in aria-label + title. The Randomize glyph spins while a refresh is in flight. */
	/* openmusic-pilot-fixes #1: 48px box (a11y node bounds); the visible 40px ring is an inset
	   shadow on the padding box inside a 4px transparent border — same look, real hit box. */
	.more, .retry {
		background: none; border: 4px solid transparent; background-clip: padding-box; box-shadow: inset 0 0 0 1px var(--color-border); color: var(--color-text-muted);
		width: var(--tap-min); height: var(--tap-min); padding: 0; border-radius: 50%; cursor: pointer;
		display: inline-grid; place-items: center; transition: opacity 0.15s ease;
		vertical-align: middle;
		position: relative;
	}
	/* quick-261102-sfc: Android 48dp touch floor (PRODUCT.md: APK is first-class); hit box only,
	   glyph/circle unchanged.
	   quick-261102-syk: the old "40 + 2×4 = 48" was wrong — app.css sets `* { box-sizing:
	   border-box }`, so the 40px box includes the 1px border and an absolute ::after resolves
	   against the 38px PADDING box: 38 + 2×4 = 46. Now 38 + 2×5 = 48. */
	.more:disabled { opacity: 0.55; cursor: default; }
	/* :global(svg) — the svg is rendered by the Lucide component, same idiom as
	   `.subhead-nav :global(.subhead-chev)` below. */
	.more.spinning :global(svg) { animation: ico-rot 1s linear infinite; }
	@keyframes ico-rot { to { transform: rotate(360deg); } }
	/* Horizontal scroll row (copied from the artist page .albumrow pattern). */
	/* quick-260919-et3 (D-8): VERIFIED to need no desktop rule — do not "fix" this. `.album` below
	   is a fixed 130px flex basis, so a container that is 1900px instead of 390px simply fits ~13
	   tiles instead of ~5, for free. Same for CompactPager, whose column is already capped at
	   420px above 640px. The desktop affordance these shelves DO need is a pointer one, and that
	   is <ShelfChevrons /> sitting after each row, not a CSS change here. */
	.albumrow { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 4px; }
	/* min-width:0 is REQUIRED: without it the flex item's default min-width:auto lets the
	   nowrap .al-name/.al-count grow the tile past its 130px basis to fit the full text — which
	   both widened the row AND defeated the marquee (its clientWidth grew to the text width so
	   scrollWidth>clientWidth never tripped). Pinning min-width:0 holds the 130px basis, so the
	   labels clip to the cover width and the marquee correctly detects + scrolls the overflow. */
	.album { flex: 0 0 calc(130px * var(--cover-scale, 1)); min-width: 0; max-width: calc(130px * var(--cover-scale, 1)); background: none; border: none; padding: 0; cursor: pointer; text-align: start; display: flex; flex-direction: column; gap: 4px; transition: transform 0.12s ease; }
	/* MENU-03 / D-12: hover-capable devices only — a touch long-press otherwise latches the
	   :active scale under the held finger while the track menu opens. */
	@media (hover: hover) { .album:active { transform: scale(0.96); } }
	/* quick-261102-syk: 10px → 8px. DESIGN.md rounded.row = 8px and "covers 8px in the Nowbar": the
	   130px pile cover is the mid-size cover scale; the full-bleed grid .tile (with overlay) stays on
	   --radius-md 12px as the large-cover scale. */
	.al-cover { position: relative; overflow: hidden; width: calc(130px * var(--cover-scale, 1)); height: calc(130px * var(--cover-scale, 1)); border-radius: 8px; background-size: cover; background-position: center; background-color: var(--color-surface-2); }
	.al-cover.round { border-radius: 50%; }
	/* w87: COMPACT density — tighter tiles + gaps so more fit per shelf row. Comfortable
	   (the default) keeps the values above. The class is set on .section from
	   settings.homeDensity, so toggling the setting re-sizes every shelf/grid live.
	   quick-261102-sfc: settings UI now calls this 'Tile size' (Compact = 'list', Comfortable =
	   any other value); the stored enum is unchanged. */
	.section.compact .albumrow { gap: 8px; }
	.section.compact .album { flex-basis: calc(96px * var(--cover-scale, 1)); max-width: calc(96px * var(--cover-scale, 1)); }
	/* quick-261102-syk: compact basis for the song-tile wrapper (see .albumrow > .tilewrap below). */
	.section.compact .albumrow > .tilewrap { flex-basis: calc(96px * var(--cover-scale, 1)); max-width: calc(96px * var(--cover-scale, 1)); }
	.section.compact .al-cover { width: calc(96px * var(--cover-scale, 1)); height: calc(96px * var(--cover-scale, 1)); }
	.section.compact .grid { gap: 8px; }
	/* FIX-B: real cover (Last.fm or CAA) layered over the gradient span; onerror hides it
	   (a 404 → the gradient shows). inherit border-radius so the round variant clips it.
	   Hector 2026-11-20: SQUARE covers now render through CoverArt (Apple no-crop); this
	   rule remains ONLY for the round artist tiles (a filled circle has no letterbox). */
	.al-cover-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
	.al-name { font-size: calc(0.75rem * var(--fs-title, 1)); font-weight: 600; color: var(--color-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.al-sub { font-size: 0.72rem; color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
	.al-sub.center { text-align: center; }
	.al-name.center { text-align: center; }
	.al-count { font-size: calc(0.6875rem * var(--fs-artist, 1)); color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	/* Marquee animation now lives globally in app.css (transform-based .marquee-inner). The
	   clip element keeps overflow:hidden + white-space:nowrap above; when text overflows the
	   use:marquee action sets --marquee-dx + .marquee-on and the inner span scrolls. */
	/* Fallback grid (D-06). */
	.grid { display: grid; grid-template-columns: repeat(var(--home-grid-cols, 3), 1fr); gap: 12px; }
	.tile {
		position: relative; aspect-ratio: 1 / 1; border-radius: var(--radius-md);
		overflow: hidden; cursor: pointer; border: none; padding: 0; background: var(--color-surface-2);
		transition: transform 0.12s ease;
	}
	/* MENU-03 / D-12: hover-capable devices only (see .album:active above). */
	@media (hover: hover) { .tile:active { transform: scale(0.96); } }
	.art { position: absolute; inset: 0; background-size: cover; background-position: center; }
	/* quick-261102-syk: the label band (2-line title + artist + 6px inset) covers ~the bottom 40% of a
	   111px phone tile, where the old 0.8→0 @55% gradient had already thinned to ~0.35 — white text
	   sat on near-raw art. Now a plateau holds ~0.8 through the band, then eases out. White over
	   0.78-black on a pure-white cover leaves ≈0.22 luminance behind the text → ≈4:1 from the
	   gradient alone; the .label text-shadow lifts that worst case past 4.5:1, and any darker art is
	   comfortably above. Applies to every scrimmed .tile (discovery/album/library/fallback grids). */
	.scrim { position: absolute; inset: 0; background: linear-gradient(to top, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.78) 40%, rgba(0,0,0,0) 78%); }
	.label { position: absolute; left: 7px; right: 7px; bottom: 6px; text-align: start; text-shadow: 0 1px 2px rgba(0,0,0,0.7); }
	.t-title { font-size: calc(0.6875rem * var(--fs-title, 1)); font-weight: 700; line-height: 1.2; color: #fff; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
	/* quick-261102-syk: full opacity — the colour carries the hierarchy; the 0.85 was eating contrast. */
	.t-artist { font-size: calc(0.625rem * var(--fs-artist, 1)); color: #e4e4ea; margin-top: 2px; opacity: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	/* quick-261102-syk: top-LEFT — the top-right corner now belongs to the hover/focus ⋮ (.tilemenu). */
	.q { position: absolute; top: 6px; inset-inline-start: 6px; font-size: 0.5rem; font-weight: 700; padding: 2px 5px; border-radius: 4px; background: rgba(0,0,0,0.55); color: #fff; }
	/* quick-260618-goe: artist grid tile — round cover + centered name BELOW (no overlay/scrim),
	   so it overrides the square aspect-ratio .tile shell with a flex-column layout. */
	.artist-tile { position: static; aspect-ratio: auto; background: none; border-radius: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
	.artist-tile .art { position: relative; inset: auto; width: 100%; aspect-ratio: 1 / 1; border-radius: 50%; overflow: hidden; background-size: cover; background-position: center; background-color: var(--color-surface-2); }
	.artist-name { width: 100%; min-width: 0; overflow: hidden; white-space: nowrap; text-align: center; font-size: calc(0.6875rem * var(--fs-title, 1)); font-weight: 600; color: var(--color-text); }
	/* quick-261102-sfc: theme token (dark ≈7.8:1, light #c62a47 ≈5.5:1) — the raw dark-theme coral
	   was ~3:1 on the light theme. */
	.error { color: var(--color-danger-text); font-size: 0.875rem; }

	/* quick-260919-et3 (D-8): at desktop the fallback grid holds the TILE SIZE and lets the COUNT
	   follow the window, instead of inflating three tiles to 600px each in a 1900px column.
	   --home-grid-cols (the user's column-count setting) stays authoritative below 1024px and is
	   deliberately overridden above it — a calc() is not valid as a repeat() count, so there is no
	   way to honour the setting AND derive columns from the width in one rule. --cover-scale stays
	   inside the minmax so the cover-size setting still scales desktop tiles. */
	@media (min-width: 1024px) {
		.grid { grid-template-columns: repeat(auto-fill, minmax(calc(150px * var(--cover-scale, 1)), 1fr)); }
	}
	/* quick-261102-syk: the grid placeholder mirrors HomeGridPager's `.page` column rule + GRID_GAP
	   (10px), with --cols from gridColumns(phWidth), so a loaded shelf replaces it with the same
	   column count, row count and tile size — no height jump. Placed after the 1024px .grid override
	   and at (0,3,0) so it also beats `.section.compact .grid`. */
	.ph .grid.ph-grid { grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr)); gap: 10px; }

	/* quick-261102-syk: ⋮ on grid + pile SONG tiles (tileMenuBtn). The wrapper holds the tile and
	   its sibling ⋮; in a grid cell it stretches to the minmax(0,1fr) column, so the tile button
	   (inline-block by default) must fill it — aspect-ratio on .tile still sets the height. */
	.tilewrap { position: relative; min-width: 0; }
	.tilewrap > .tile { display: block; width: 100%; }
	/* Pile: the wrapper is now .albumrow's flex child, so it takes the 130px basis .album had. */
	.albumrow > .tilewrap { flex: 0 0 calc(130px * var(--cover-scale, 1)); max-width: calc(130px * var(--cover-scale, 1)); }
	.tilewrap > .album { width: 100%; }
	/* 44px hit, 32px dark circle so the glyph reads over any art. */
	.tilemenu {
		position: absolute; top: 2px; inset-inline-end: 2px; width: 44px; height: 44px;
		display: grid; place-items: center; padding: 0; border: none; background: none;
		color: #fff; cursor: pointer; opacity: 0; visibility: hidden;
		transition: opacity 0.15s ease; z-index: 1;
	}
	.tilemenu::before { content: ''; position: absolute; width: 32px; height: 32px; border-radius: var(--radius-full); background: rgba(0, 0, 0, 0.62); }
	.tilemenu :global(svg) { position: relative; }
	/* Reveal on hover (pointer devices only) and on keyboard focus. visibility:hidden keeps the
	   hidden ⋮ out of the tab order: Tab onto the tile button (:focus-visible → the wrapper's :has
	   reveals the ⋮), the next Tab lands on the now-visible ⋮, which stays visible through its own
	   :focus-visible. A touch tap never matches :focus-visible on a button, so touch-only devices
	   never see it — long-press remains their route to the menu. */
	@media (hover: hover) { .tilewrap:hover .tilemenu { opacity: 1; visibility: visible; } }
	.tilewrap:has(:focus-visible) .tilemenu { opacity: 1; visibility: visible; }
	/* quick-261010-soy3: Songs of the Year region hub cards. */
	/* quick-261102-syk: no horizontal padding — the section already carries the page gutter, so the
	   extra 16px pushed the first card right of every shelf heading and .albumrow. */
	.soy-regions {
		padding: 4px 0 16px; display: flex; gap: 12px; overflow-x: auto;
		scrollbar-width: none;
	}
	.soy-regions::-webkit-scrollbar { display: none; }
	.soy-card {
		flex: 0 0 auto; position: relative; overflow: hidden;
		width: 168px; aspect-ratio: 16 / 10; padding: 0;
		border-radius: 12px; border: 1px solid var(--color-border);
		background: var(--color-surface); cursor: pointer;
	}
	.soy-flag {
		position: absolute; inset: 0; width: 100%; height: 100%;
		object-fit: cover; pointer-events: none;
	}
	.soy-label {
		position: absolute; left: 0; right: 0; bottom: 0;
		display: flex; flex-direction: column; gap: 2px;
		padding: 20px 10px 8px; text-align: start;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.78), transparent);
		pointer-events: none;
	}
	.soy-title { font-size: 0.95rem; font-weight: 700; color: #fff; }
	.soy-count { font-size: 0.75rem; color: rgba(255, 255, 255, 0.85); }
</style>
