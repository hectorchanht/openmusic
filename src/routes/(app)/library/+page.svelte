<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import VirtualList from '$lib/components/VirtualList.svelte';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { fly } from '$lib/motion'; // quick-261102-u4t: reduce-motion aware
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Heart, ListMusic, Download, Trash2, Play, Clock, Pencil, Check, Users, ListEnd, ListStart, Shuffle, Ellipsis, X, Radio, CircleAlert, CloudDownload, Sparkles, BookHeadphones, Wrench } from '@lucide/svelte';
	import { library } from '$lib/stores/library.svelte';
	import { downloads } from '$lib/stores/downloads.svelte'; // openmusic-download-centre: THE one download-state reader
	import { history } from '$lib/stores/history.svelte';
	import { player } from '$lib/stores/player.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { shuffle } from '$lib/services/discovery';
	import { backfillArtistCovers } from '$lib/services/cover-backfill';
	import { bumpCoverVersion, readArtistCover } from '$lib/stores/cover-version.svelte';
	import { coverGradient } from '$lib/services/cover-gradient';
	import { t, formatCount } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';
	import StatusCard from '$lib/components/StatusCard.svelte';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { healDownloads, missingDownloads } from '$lib/stores/heal.svelte';
	import { findMissing } from '$lib/backup/sweep';
	import { blobStore } from '$lib/services/blob-store';
	import { canonMigration } from '$lib/stores/canon-migration.svelte';
	import { estimateSizeBytes } from '$lib/services/canon-migration';
	import { formatBytes } from '$lib/services/download-probe';
	import { recordVersion } from '$lib/stores/records.svelte';
	import { tick as hapticTick } from '$lib/util/haptics';
	import SongRow from '$lib/components/SongRow.svelte';
	import SwipeReveal from '$lib/components/SwipeReveal.svelte';
	import TrackMenu from '$lib/components/TrackMenu.svelte';
	import RadioList from '$lib/components/RadioList.svelte';
	import BooksList from '$lib/components/BooksList.svelte';
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';
	// User 2026-10-06 (audit): replace native confirm() with in-app ConfirmModal.
	import SettingsGear from '$lib/components/SettingsGear.svelte';
	import type { Track } from '$lib/sources/types';
	import type { QueueContext } from '$lib/config/defaults';
	// quick-260919-2jo: the shared tab-URL mechanism. This page READ `?tab=` (D-13) but never
	// wrote it back — pickTab is that read, url-tab's write half filled it in.
	// quick-260919-oc6: that write moved off url-tab's raw history.replaceState helper (which
	// SvelteKit never observes) onto goto(), so `page.url` stays truthful for the rail. tabHref
	// still owns the D-5 default-stripping rule, and the helper stays in url-tab.ts for
	// /artist/[name]/albums, whose URL no rail entry reads.
	import { dedupeShelfList } from '$lib/services/dedupe';
	import { pickTab, tabHref } from '$lib/services/url-tab';
	import { LIBRARY_TAB_SET, DEFAULT_LIBRARY_TAB, nextLibraryTab, type LibraryTab } from '$lib/services/library-tabs';
import { navSignals } from '$lib/stores/nav-signals.svelte';

	// UX-04 / D-03/D-04 swipe-right = like (quick-261104-swipe), swipe-left = play next: the handlers moved INTO
	// SongRow (quick-260919-l9e), so this page no longer declares them. Still wired on the TRACK
	// rows only — fav-artist tiles and playlist FOLDER rows are not tracks and render no SongRow.

	// quick-260919-oc6: the allowlist and its default now live in $lib/services/library-tabs (the
	// desktop rail needs the same two to decide which of its six library entries is lit —
	// quick-260927-2cy added radio). The
	// local names are kept so the ~20 `tab === …` / `VALID_TABS.has` sites below are untouched.
	type Tab = LibraryTab;
	const VALID_TABS = LIBRARY_TAB_SET;
	const TAB_KEY = 'openmusic:library:tab';
	/** Persisted last-viewed tab — restored synchronously on the first read so the page
	 *  renders the correct tab from frame 1. SSR-guarded; corrupt value falls back to 'liked'.
	 *  D-13: a `?tab=` query param (home library-mirror redirects) WINS over the stored value and
	 *  is validated against VALID_TABS — an unknown/garbage tab falls back to the stored/default
	 *  tab and never throws (T-23-10). */
	function loadInitialTab(): Tab {
		if (!browser) return 'liked';
		try {
			// A valid ?playlist deep-link forces the Playlists tab (its detail view lives there).
			if (loadInitialPlaylist()) return 'playlists';
			// quick-260919-2jo: the inline read+validate is now `pickTab` (same allowlist, same
			// T-23-10 fallback). Precedence is UNCHANGED: ?playlist beats ?tab beats the stored tab.
			// A sentinel fallback distinguishes "no usable ?tab=" from a real `?tab=liked`, so the
			// stored tab is still consulted in the former case only.
			const qp = pickTab(page.url, 'tab', VALID_TABS, '' as Tab | '');
			if (qp) return qp;
			const raw = localStorage.getItem(TAB_KEY);
			if (raw && VALID_TABS.has(raw as Tab)) return raw as Tab;
		} catch {
			/* localStorage unavailable / corrupt → default */
		}
		return 'liked';
	}
	/** D-13: per-playlist home shelves deep-link straight to that playlist's detail view (NOT the
	 *  generic Playlists tab). A `?playlist=<id>` param, validated against existing playlist ids,
	 *  pins the Playlists tab to a single playlist; an unknown id falls back to showing all
	 *  playlists without crashing (T-23-10). Read synchronously so frame 1 is correct. */
	function loadInitialPlaylist(): string | null {
		if (!browser) return null;
		try {
			const pid = page.url.searchParams.get('playlist');
			if (pid && library.playlists.some((p) => p.id === pid)) return pid;
		} catch {
			/* malformed url → no detail pin */
		}
		return null;
	}
	// When a valid ?playlist=<id> is present, pin the Playlists tab to that playlist's detail view.
	let detailPlaylistId = $state<string | null>(loadInitialPlaylist());
	let tab = $state<Tab>(loadInitialTab());
	// quick-260919-oc6: "the URL I have already reconciled", compared on `.search` only (the
	// pathname is constant while this page is mounted). PLAIN field, not $state — the UI never
	// reads it, per the store convention for internal guards/counters.
	let appliedSearch: string | null = null;
	const detailPlaylist = $derived(
		detailPlaylistId ? (library.playlists.find((p) => p.id === detailPlaylistId) ?? null) : null
	);
	function setTab(v: Tab) {
		tab = v;
		// A manual tab switch clears any ?playlist deep-link pin so the Playlists tab shows all
		// playlists again (the deep-link is a one-shot entry, not a sticky filter).
		detailPlaylistId = null;
		if (!browser) return;
		try { localStorage.setItem(TAB_KEY, v); } catch { /* quota — non-fatal */ }
		// quick-260919-2jo: …and the address bar, so the tab is linkable and survives a reload.
		// 'liked' is the default and stays OUT of the URL (D-5). No new history entry, so Back
		// still leaves the page rather than replaying tab switches.
		// quick-260919-oc6: the write goes through the ROUTER now (writeTabUrl → goto) instead of
		// raw history.replaceState, because `page.url` must stay truthful — the desktop rail reads
		// it to decide which library entry is lit, and a raw replaceState leaves it stale, so a
		// pill tap would light the wrong rail entry.
		writeTabUrl(v);
	}

	/** quick-260919-oc6: publish `v` into the address bar through the router.
	 *
	 *  `goto(..., { replaceState: true })` is a NORMAL router navigation, not the $app/navigation
	 *  shallow-routing replaceState that url-tab.ts / overlays.svelte.ts warn about (those desync
	 *  the router's history index; goto owns it). replaceState adds no history entry, so the
	 *  overlay-depth == history-depth invariant NowPlaying relies on is untouched. Precedent:
	 *  (app)/+layout.svelte's landing-tab redirect.
	 *
	 *  `appliedSearch` is set BEFORE the goto so the $effect below recognises its own echo and
	 *  does not re-apply it. */
	function writeTabUrl(v: Tab) {
		const href = tabHref(page.url, 'tab', v, DEFAULT_LIBRARY_TAB);
		if (href === page.url.href) return;
		appliedSearch = new URL(href).search;
		void goto(href, { replaceState: true, noScroll: true, keepFocus: true });
	}

	/** quick-260919-oc6: follow the URL on EVERY navigation, not just at mount.
	 *
	 *  The defect this fixes: `loadInitialTab()` runs once at init, but `/library?tab=liked` →
	 *  `/library?tab=downloads` is the SAME route, so SvelteKit does not remount the component and
	 *  nothing re-read the URL — a rail click changed the address bar and nothing else.
	 *
	 *  `page.url` is the ONLY tracked read; everything else is untracked, so a `library.playlists`
	 *  edit or this effect's own `tab` write cannot re-run URL parsing.
	 *
	 *  Loop safety: goto → page.url changes → effect runs → `url.search === appliedSearch` → return.
	 *  And `writeTabUrl` early-returns whenever the href already equals `page.url.href`. */
	$effect(() => {
		const url = page.url;
		untrack(() => {
			if (url.search === appliedSearch) return;
			appliedSearch = url.search;
			// Precedence exactly as loadInitialTab() documents: ?playlist > ?tab > stored tab.
			const pid = loadInitialPlaylist();
			const qp = pickTab(url, 'tab', VALID_TABS, '' as Tab | '');
			if (pid) {
				detailPlaylistId = pid;
				tab = 'playlists';
			} else if (qp) {
				detailPlaylistId = null;
				tab = qp;
			}
			// else: plain /library, or a T-23-10 garbage ?tab= — leave `tab` alone so the stored
			// tab keeps winning, which is what loadInitialTab() does on a cold load.
			if (pid || qp) {
				// A URL-driven switch (rail click) persists like a pill tap; nothing downstream can
				// tell the two apart, and it would be surprising if only one of them stuck.
				try { localStorage.setItem(TAB_KEY, tab); } catch { /* quota — non-fatal */ }
			}
			// Publish the EFFECTIVE tab back so the rail agrees with the page: plain /library with
			// a stored 'history' lights History, ?playlist=X becomes ?playlist=X&tab=playlists (the
			// deep link survives — tabHref keeps every other param), ?tab=liked collapses to the
			// canonical /library (D-5), and a garbage ?tab= is sanitised. Idempotent by the two
			// guards above, so at mount this recomputes what loadInitialTab() already seeded and
			// frame 1 is unchanged.
			writeTabUrl(tab);
		});
	});
	// quick-261116-libcycle: a bottom-nav Library RE-TAP (signalled by the layout through
	// navSignals — it cannot setTab across the route boundary) advances to the NEXT tab
	// in displayed order, wrapping radio → liked. Routing through setTab is the point:
	// a cycle lands EXACTLY like a pill tap — same state write, same stored-tab persist,
	// same ?playlist pin clear, same router URL write — because it is the same function.
	// The seen-value is seeded at init (plain field, per the internal-guard convention),
	// so the effect's first run and any later remount can never replay a stale bump.
	let seenCycleSeq = navSignals.libraryCycleSeq;
	$effect(() => {
		const seq = navSignals.libraryCycleSeq;
		untrack(() => {
			if (seq === seenCycleSeq) return;
			seenCycleSeq = seq;
			setTab(nextLibraryTab(tab));
		});
	});
	// kyf-followup: active-tab label, so the pill row can shrink to icon-only and fit all 6 tabs
	// (quick-260927-2cy: radio is the sixth).
	// quick-260915-vb9: this IS the page heading now — the bottom nav already says "Library", so
	// repeating it above the tab name was the same word twice on a phone-width screen.
	const tabLabel = $derived<string>(
		tab === 'liked' ? t('library.liked')
			: tab === 'playlists' ? t('library.playlists')
			: tab === 'downloads' ? t('library.downloads')
			: tab === 'fav-artists' ? t('library.favArtists')
			: tab === 'radio' ? t('settings.homeSectionRadio')
			: tab === 'books' ? t('library.books')
			: t('history.heading')
	);

	// kyf: per-name lazy-loaded avatars for the fav-artists tab.
	// quick-261102-libaudit: was a page-local Last.fm → Deezer loop into page $state, so every
	// visit re-resolved every avatar and neither direction shared with the artist-cover cache.
	// Now the shared path home's fav-artists shelf already uses: backfillArtistCovers skips
	// cached names (a warm visit issues zero requests), writes the `artist:` cache layer, and
	// the tiles read it reactively via readArtistCover — the gradient stays until a cover lands.
	$effect(() => {
		if (tab !== 'fav-artists' || !library.favArtists.length) return;
		const favs = [...library.favArtists];
		untrack(() => void backfillArtistCovers(favs, { onResolved: () => bumpCoverVersion(), max: favs.length }));
	});

	// COVER-02 D-14 lazy row covers + the shared pickRowCover read now live INSIDE SongRow
	// (quick-260919-l9e), so the four track lists no longer keep a uid→url map here. Unchanged
	// behaviour: a cover resolved on any other surface still paints on first render, no network.

	let menuTrack = $state<Track | null>(null);
	let menuOpen = $state(false);
	function openMenu(t: Track) { menuTrack = t; menuOpen = true; }

	// quick-260915-vb9: the per-tab list sheet (the ⋯ button). Inline rather than a component:
	// TrackMenu is track-scoped (it needs a Track) and a ListMenu.svelte would have exactly one
	// consumer. Copies the album page's playlist-picker idiom verbatim.
	let listMenuOpen = $state(false);
	// Back-to-close overlay. Dep is `listMenuOpen` ONLY, and the cleanup is the SOLE dismiss caller,
	// so scrim / X / drag / hardware Back all converge on one history pop (TrackMenu's rationale).
	// The id must differ from TrackMenu's `trackmenu-*` — both are mounted on this page.
	$effect(() => {
		if (listMenuOpen) {
			untrack(() => overlays.open('library-list-menu', () => (listMenuOpen = false)));
			return () => untrack(() => overlays.dismiss('library-list-menu'));
		}
	});

	// Bulk-edit mode (ii6 / j49). When editMode is true, row click REMOVES the track from
	// the CURRENT list instead of playing it. Per-tab remove dispatched in rowAction; the Edit
	// button appears on every bulk-editable tab. History stays read-only (its own "Clear all"
	// button already covers nuke-everything; per-row remove of a stale entry isn't useful).
	let editMode = $state(false);
	$effect(() => {
		// reactive dependency on `tab`: switching tab leaves edit mode.
		void tab;
		editMode = false;
	});
	// quick-261103-tapsplice (Hector 2026-11-03): a row tap splices the song into the
	// listener's queue after current — played history survives, exactly like a Related
	// tap. The tab lists install only from the Play-all / Shuffle actions (playList).
	function rowAction(track: Track, playlistId?: string) {
		if (editMode) {
			removeWithUndo(track, playlistId);
			return;
		}
		player.tapPlay(track);
	}
	/**
	 * quick-261102-libaudit: a bulk-edit tap removes at once (that IS edit mode), but a mis-tap
	 * must be recoverable — so every removal offers Undo, which puts the row back at its old
	 * position (library.restoreAt). Downloads keep the file through the undo window: the row
	 * goes now with deleteFile:false, and the blob is dropped only if the song is still gone
	 * when the window closes (removeDownload is idempotent on the list). The timer is not tied
	 * to this page — leaving mid-window must still clean the file up.
	 */
	const UNDO_MS = 5000;
	function removeWithUndo(track: Track, playlistId?: string) {
		let undo: () => void;
		if (tab === 'liked') {
			const i = library.liked.findIndex((x) => x.uid === track.uid);
			library.toggleLike(track);
			undo = () => library.restoreAt('liked', track, i);
		} else if (tab === 'downloads') {
			const i = library.downloads.findIndex((x) => x.uid === track.uid);
			library.removeDownload(track.uid, { deleteFile: false });
			setTimeout(() => {
				if (!library.isDownloaded(track.uid)) library.removeDownload(track.uid);
			}, UNDO_MS + 500);
			undo = () => library.restoreAt('downloads', track, i);
		} else if (tab === 'playlists' && playlistId) {
			const i = library.playlists.find((p) => p.id === playlistId)?.tracks.findIndex((x) => x.uid === track.uid) ?? -1;
			library.removeFromPlaylist(playlistId, track.uid);
			undo = () => library.restoreAt({ playlist: playlistId }, track, i);
		} else return;
		toast.show(t('toast.removed'), { action: { label: t('toast.undo'), run: undo }, duration: UNDO_MS });
	}
	function removeFavArtist(name: string) {
		library.toggleFavArtist(name);
		toast.show(t('toast.removed'), {
			action: { label: t('toast.undo'), run: () => library.toggleFavArtist(name) },
			duration: UNDO_MS
		});
	}
	/** A bulk-editable tab is one where the Edit button + per-row remove make sense. */
	const editableTabHasContent = $derived(
		(tab === 'liked' && library.liked.length > 0) ||
			(tab === 'downloads' && library.downloads.length > 0) ||
			(tab === 'playlists' && library.playlists.some((p) => p.tracks.length > 0)) ||
			(tab === 'fav-artists' && library.favArtists.length > 0)
	);
	/**
	 * quick-260915-vb9: the current tab's playable tracks — what Play / Shuffle / Add to queue /
	 * Play next all act on. Empty means those affordances HIDE (not disable — a dead button is
	 * worse than no button).
	 * Deliberately empty on the Playlists tab with no ?playlist detail pin: each folder already has
	 * its own Play button, and flattening every playlist into one queue is not something anyone
	 * asked for. Also empty on fav-artists — artists are not tracks.
	 */
	// quick-261031-dedup (Hector 2026-10-31: "every shelf should be dedup"): the RENDERED lists
	// are dedupeShelfList views of the store lists — one row per song+rendition even if a
	// sync merge or an older build persisted uid-keyed duplicates the store heal hasn't
	// reached (the heal runs at load; these views are the guarantee at paint time). The
	// store lists themselves stay the edit-mode / clear source of truth.
	const likedList = $derived(dedupeShelfList(library.liked));
	const downloadsList = $derived(dedupeShelfList(library.downloads));
	// quick-261105-heal: the FAILED downloads — store records whose file is marked unavailable
	// (the red-glyph rows in the list below). Derived from the store list, not the deduped
	// view: healing acts on records, and a failed record hidden behind a downloaded twin still
	// needs its own repair decision by the sweep's blob re-probe.
	const failedDownloads = $derived(library.downloads.filter((tr) => downloads.stateFor(tr) === 'unavailable'));

	// quick-261105-heal: one-click Heal all — the run itself lives in the heal store (it
	// survives leaving this page); this handler only kicks it off with the current failed
	// snapshot and reports the settled count.
	async function healAllFailed() {
		const r = await healDownloads.healAll(failedDownloads);
		if (r) toast.show(t('toast.healed', { saved: r.saved, total: r.total }));
	}

	// quick-261224-pou35 (F2): downloads the library calls saved whose bytes are not on this device.
	// Failed ones belong to the Heal card and in-flight ones are not missing, so only 'downloaded'
	// records are probed; only with this tab open, never during a run, and debounced so a bulk
	// download does not re-probe the whole list per song.
	const claimedDownloads = $derived(
		tab === 'downloads' ? library.downloads.filter((tr) => downloads.stateFor(tr) === 'downloaded') : []
	);
	let missing = $state<Track[]>([]);
	$effect(() => {
		const list = claimedDownloads;
		if (missingDownloads.job) return;
		let live = true;
		const timer = setTimeout(() => {
			void findMissing(list, (uid) => blobStore.has(uid)).then((m) => {
				if (live) missing = m;
			});
		}, 300);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	});
	async function redownloadMissing() {
		const r = await missingDownloads.run(missing);
		if (r) toast.show(t('backup.sweepDone', { saved: r.saved, failed: r.failed }));
	}

	// quick-261121-canon: the PRE-CANON downloads — songs downloaded before the
	// canonical system existed, whose records are not flagged downloaded yet.
	// recordVersion() is read so the list re-derives the moment a download
	// carries its record (or a migration run lands one).
	const preCanonDownloads = $derived.by(() => {
		void recordVersion();
		return canonMigration.preCanon(library.downloads);
	});
	// The total size of the current copies — shown BEFORE the user starts
	// (Hector's spec: show total size before starting; never a silent run).
	let canonSizeBytes = $state(0);
	$effect(() => {
		const list = preCanonDownloads;
		if (!list.length) {
			canonSizeBytes = 0;
			return;
		}
		let live = true;
		void estimateSizeBytes(list).then((n) => {
			if (live) canonSizeBytes = n;
		});
		return () => {
			live = false;
		};
	});
	async function migrateToCanon() {
		const r = await canonMigration.migrateAll(preCanonDownloads);
		if (r) toast.show(t('toast.canonMigrated', { saved: r.saved, total: r.total }));
	}
	const historyList = $derived(dedupeShelfList(history.entries) as Track[]);
	const playlistLists = $derived(
		new Map(library.playlists.map((p) => [p.id, dedupeShelfList(p.tracks)] as const))
	);
	const tabList = $derived<Track[]>(
		tab === 'liked' ? likedList
			: tab === 'downloads' ? downloadsList
			: tab === 'history' ? historyList
			: tab === 'playlists' ? (detailPlaylistId ? (playlistLists.get(detailPlaylistId) ?? []) : [])
			// quick-260927-2cy: radio is deliberately [] (no Play-all/Shuffle/queue actions and, via
			// listMenuHasItems, no ⋯/Clear) — its rows are lazy name stubs that must only play
			// through playStub, never playList → player.play (quick-260924-pgu: a raw stub play
			// writes a synthetic `similar-` uid into history).
			: []
	);
	/** The ⋯ button hides entirely when every row of its sheet would be hidden. */
	const listMenuHasItems = $derived(
		tabList.length > 0 || (tab === 'fav-artists' && library.favArtists.length > 0) || !!detailPlaylist
	);
	/**
	 * quick-260915-vb9: wipe the CURRENT tab's list only — never the whole library (clearAll exists
	 * for that and lives in Settings → Data). confirm() is the house pattern for a destructive tap
	 * (settings/data/+page.svelte; Capacitor 8 renders it as a native AlertDialog), so a single
	 * mis-tap can never empty a list.
	 * User 2026-10-06 (audit): was native confirm(), now in-app ConfirmModal.
	 */
	let clearListOpen = $state(false);
	function clearCurrentList() {
		clearListOpen = true;
	}
	function confirmClearList() {
		if (tab === 'liked') library.clearLiked();
		else if (tab === 'downloads') library.clearDownloads();
		else if (tab === 'fav-artists') library.clearFavArtists();
		else if (tab === 'history') history.clear();
		else if (detailPlaylist) library.clearPlaylistTracks(detailPlaylist.id);
		editMode = false; // nothing left to edit
		listMenuOpen = false;
		clearListOpen = false;
	}
	// quick-261102-libaudit: one confirm for BOTH delete paths. The edit-mode folder trash used
	// to call library.deletePlaylist straight from a single tap — a whole playlist gone with no
	// confirm, while the ⋯ sheet's delete asked first.
	let deletePlaylistId = $state<string | null>(null);
	const deletePlaylistName = $derived(library.playlists.find((p) => p.id === deletePlaylistId)?.name ?? '');
	function deleteDetailPlaylist() {
		if (detailPlaylist) deletePlaylistId = detailPlaylist.id;
	}
	function confirmDeletePlaylist() {
		if (!deletePlaylistId) return;
		library.deletePlaylist(deletePlaylistId);
		// the detail view's subject is gone — fall back to all playlists
		if (deletePlaylistId === detailPlaylistId) detailPlaylistId = null;
		listMenuOpen = false;
		deletePlaylistId = null;
	}
	// quick-260915-vb9: whole-list queue actions. addToQueue/playNext each persist per call — fine
	// at library sizes. ponytail: N persists, batch if a 1000-song list ever measures slow.
	function queueWholeList() {
		for (const x of tabList) player.addToQueue(x);
		toast.show(t('toast.addedToQueue'));
		hapticTick();
		listMenuOpen = false;
	}
	function playListNext() {
		// Reversed: each playNext splices at current+1, so feeding the list backwards lands it
		// after current in its ORIGINAL order.
		for (const x of tabList.toReversed()) player.playNext(x);
		toast.show(t('toast.playingNext'));
		hapticTick();
		listMenuOpen = false;
	}
	// quick-261102-libnav (library tab felt laggy to open): SvelteKit swaps the route only after
	// the new page has mounted, so a 500-song Liked list mounted 500 SongRows (each with five
	// actions, badges and a download control) before the tap visibly did anything. Mount the
	// first screenful, then the rest on the next task — after the route has painted. Only the
	// RENDER is capped; Play all / Shuffle / queue / edit still act on the full lists.
	// setTimeout, not rAF: the Browser pane's rAF is frozen.
	// quick-261214-virt: VirtualList windows the rows now — the old rowCap staging is gone.
	onMount(() => {
		library.load();
		history.load();
	});

	/**
	 * quick-261031-scope (Hector 2026-10-31) SUPERSEDES quick-261024-sets for the ACTION
	 * BUTTONS: a shelf's own Play / Shuffle buttons are scoped to THAT shelf — Play installs
	 * the shelf as Up Next in order, Shuffle installs it shuffled — regardless of the
	 * per-context Up-next sourcing setting (his report: Shuffle on Downloads generated
	 * Up Next from the first song instead of shuffling Downloads). Callers that are action
	 * buttons pass `{ sameList: true }` (the quick-260915-vb9 pin, restored for buttons).
	 * ROW TAPS stay unpinned exactly as sets left them: a tap means "play this song" and the
	 * context's sourcing setting decides its tail.
	 */
	function playList(list: Track[], t: Track, opts?: { sameList?: boolean }) {
		// Phase 17 (QUEUE-03): pass the active tab's queue context so per-context sourcing
		// resolves. 'playlists' tab → the 'playlist' context (singular QueueContext token).
		// quick-260915-vb9: 'history' added so this one function serves every tab and playEntry
		// cannot drift from it.
		const ctx: QueueContext = tab === 'playlists' ? 'playlist'
			: tab === 'downloads' ? 'downloads'
			: tab === 'history' ? 'history'
			: 'liked';
		// Set queue+context FIRST, then fresh-play so the per-context up-next mode resolves
		// (a 'generated' context regenerates up-next from the seed instead of using `list`).
		player.setListQueue(list, ctx);
		player.play(t, { fresh: true, sameList: opts?.sameList });
	}
	// Listen history: replay slice (audioUrl re-resolves on play), moved here from settings.
	function playEntry(track: Track) {
		// quick-261103-tapsplice: replaying a history row routes through the tap decider
		// like every other song tap — the rest of the history list no longer installs.
		player.tapPlay(track);
	}
	// The action row's Play — the tab IS the queue (quick-261031-scope): starts the tab from
	// the top and Up Next is the rest of the tab, in order.
	function playAll() {
		if (tabList.length) playList(tabList, tabList[0], { sameList: true });
	}
	/**
	 * quick-260915-vb9: Shuffle installs a Fisher-Yates COPY of the tab as the queue — it does NOT
	 * call player.toggleShuffle(). That mode only reorders the tail AFTER the current track and is
	 * a no-op when shuffle is already on, so the result would depend on prior state; a shuffled copy
	 * is deterministic and leaves the user's shuffle setting alone.
	 * quick-261031-scope: the copy is pinned sameList — Up Next is the shuffled tab itself.
	 */
	function shuffleAll() {
		const s = shuffle(tabList);
		if (s.length) playList(s, s[0], { sameList: true });
	}
</script>

<svelte:head><title>{t('library.title')}</title></svelte:head>

<!-- quick-260915-vb9: the heading is the active tab's label alone. Edit moved to the action row
     below; the history-only Clear button became the sheet's per-tab "Clear all" row. -->
<!-- quick-261006-gear: settings gear at the top-right corner (every page). -->
<header class="head">
	<h1>{tabLabel}</h1>
	<SettingsGear />
</header>

<!-- kyf-followup: icon-only pills (text moved to the header sub-label) so all 7 tabs (quick-261122-books)
     fit in a single row at any reasonable viewport width. aria-label preserves the
     accessible name for screen readers + tooltips. -->
<nav class="tabs">
	<button class="btn-default btn-muted" class:active={tab === 'liked'} aria-pressed={tab === 'liked'} aria-current={tab === 'liked' ? 'page' : undefined} aria-label={t('library.liked')} title={t('library.liked')} onclick={() => setTab('liked')} use:tapBounce><Heart size={16} /></button>
	<button class="btn-default btn-muted" class:active={tab === 'playlists'} aria-pressed={tab === 'playlists'} aria-current={tab === 'playlists' ? 'page' : undefined} aria-label={t('library.playlists')} title={t('library.playlists')} onclick={() => setTab('playlists')} use:tapBounce><ListMusic size={16} /></button>
	<button class="btn-default btn-muted" class:active={tab === 'downloads'} aria-pressed={tab === 'downloads'} aria-current={tab === 'downloads' ? 'page' : undefined} aria-label={t('library.downloads')} title={t('library.downloads')} onclick={() => setTab('downloads')} use:tapBounce><Download size={16} /></button>
	<button class="btn-default btn-muted" class:active={tab === 'fav-artists'} aria-pressed={tab === 'fav-artists'} aria-current={tab === 'fav-artists' ? 'page' : undefined} aria-label={t('library.favArtists')} title={t('library.favArtists')} onclick={() => setTab('fav-artists')} use:tapBounce><Users size={16} /></button>
	<button class="btn-default btn-muted" class:active={tab === 'history'} aria-pressed={tab === 'history'} aria-current={tab === 'history' ? 'page' : undefined} aria-label={t('history.heading')} title={t('history.heading')} onclick={() => setTab('history')} use:tapBounce><Clock size={16} /></button>
	<button class="btn-default btn-muted" class:active={tab === 'radio'} aria-pressed={tab === 'radio'} aria-current={tab === 'radio' ? 'page' : undefined} aria-label={t('settings.homeSectionRadio')} title={t('settings.homeSectionRadio')} onclick={() => setTab('radio')} use:tapBounce><Radio size={16} /></button>
	<!-- quick-261122-books: the seventh pill — Books (廣播劇 / 有聲書 / 說書), last after radio. -->
	<button class="btn-default btn-muted" class:active={tab === 'books'} aria-pressed={tab === 'books'} aria-current={tab === 'books' ? 'page' : undefined} aria-label={t('library.books')} title={t('library.books')} onclick={() => setTab('books')} use:tapBounce><BookHeadphones size={16} /></button>
</nav>

<!-- quick-260915-vb9: per-tab action row. Every button is conditional — a tab with nothing to
     play shows no Play/Shuffle at all rather than dead greyed-out controls. -->
<div class="actions">
	{#if tabList.length}
		<button class="edit-btn btn-tonal" aria-label={t('library.playAll')} title={t('library.playAll')} onclick={playAll} use:tapBounce><Play size={18} /></button>
		<button class="edit-btn btn-tonal" aria-label={t('nowplaying.shuffle')} title={t('nowplaying.shuffle')} onclick={shuffleAll} use:tapBounce><Shuffle size={18} /></button>
	{/if}
	{#if editableTabHasContent}
		<button class="edit-btn btn-tonal" aria-pressed={editMode} aria-label={editMode ? t('common.done') : t('library.edit')} title={editMode ? t('common.done') : t('library.edit')} onclick={() => (editMode = !editMode)} use:tapBounce>
			{#if editMode}<Check size={18} />{:else}<Pencil size={18} />{/if}
		</button>
	{/if}
	{#if listMenuHasItems}
		<button class="edit-btn btn-tonal" aria-label={t('menu.options')} title={t('menu.options')} onclick={() => (listMenuOpen = true)} use:tapBounce><Ellipsis size={18} /></button>
	{/if}
</div>

{#if tab === 'liked'}
	{#if library.liked.length}
		<ul class="list" class:editing={editMode}>
			<VirtualList items={likedList} rowHeight={100} gap={4} key={(track) => track.uid}>
				{#snippet row(track)}
				<li class="row-line">
					<div class="swipe-wrap">
						<SwipeReveal />
						<!-- quick-260919-l9e: the shared row. `swipe` is omitted — the app convention
						     (right = like, left = play next — quick-261104-swipe) now lives in the component. `onplay` still
						     routes through rowAction, so in bulk-edit mode a row tap REMOVES; `danger`
						     is what makes that visible, replacing the old .edit-row tint and the
						     Trash-instead-of-Play trailing glyph. The row's own inline Download button
						     (settings.rowActions) replaces the sibling DownloadControl that used to sit
						     outside the swipe-wrap — one download affordance per row, not two. -->
						<!-- quick-261010-sar: the artist-name rule, app-wide — SMART-resolved artist name. -->
						<SongRow
							{track}
							danger={editMode}
							smartArtist
							onplay={() => rowAction(track)}
							onrequestmenu={() => openMenu(track)}
						/>
					</div>
				</li>
			{/snippet}
			</VirtualList>
		</ul>
	{:else}<p class="empty"><Heart size={28} /><span>{t('library.noLiked')}</span></p>{/if}
{:else if tab === 'playlists'}
	{#if library.playlists.length}
		<!-- D-13: when deep-linked via ?playlist=<id> show ONLY that playlist's detail; otherwise
		     all playlist folders. An unknown/removed id resolves detailPlaylist to null → falls back
		     to the full list (never an empty crash). -->
		{#each (detailPlaylist ? [detailPlaylist] : library.playlists) as pl (pl.id)}
			{@const plList = playlistLists.get(pl.id) ?? []}
			<section class="pl">
				<div class="pl-head">
					<h2>{names.zhLock(pl.name)} <span class="count">{plList.length}</span></h2>
					{#if editMode}
						<button class="del" aria-label={t('library.deletePlaylist')} onclick={() => (deletePlaylistId = pl.id)} use:tapBounce><Trash2 size={16} /></button>
					{:else if plList.length}
						<!-- quick-261031-scope: a folder's own Play is an action button on that playlist
						     shelf — scoped (sameList) like the action row's Play, so the playlist itself
						     is Up Next. (quick-261024-sets had it unpinned; superseded for buttons.) -->
						<button class="del" aria-label={t('library.playAll')} title={t('library.playAll')} onclick={() => playList(plList, plList[0], { sameList: true })} use:tapBounce><Play size={16} /></button>
					{/if}
				</div>
				{#if plList.length}
					<ul class="list">
						<VirtualList items={plList} rowHeight={100} gap={4} key={(track) => track.uid}>
				{#snippet row(track)}
							<li class="row-line">
								<div class="swipe-wrap">
									<SwipeReveal />
									<!-- The shared row (see the liked list above). rowAction carries pl.id so
									     a bulk-edit tap removes from THIS playlist. -->
									<!-- quick-261010-sar: the artist-name rule, app-wide — SMART-resolved artist name. -->
									<SongRow
										{track}
										danger={editMode}
							smartArtist
										onplay={() => rowAction(track, pl.id)}
										onrequestmenu={() => openMenu(track)}
									/>
								</div>
							</li>
						{/snippet}
			</VirtualList>
					</ul>
				{:else}<p class="empty-sm">{t('library.emptyPlaylist')}</p>{/if}
			</section>
		{/each}
	{:else}<p class="empty"><ListMusic size={28} /><span>{t('library.noPlaylists')}</span></p>{/if}
{:else if tab === 'downloads'}
	{#if library.downloads.length}
		<!-- quick-261105-heal: when failed downloads exist, they are the red-glyph rows in the
		     list below — this bar sits on top of that list with the one-click repair for all
		     of them. While a run is in flight it shows the store's live counter instead. -->
		{#if failedDownloads.length > 0 || healDownloads.job}
			<StatusCard
				icon={CircleAlert}
				actionIcon={Wrench}
				title={healDownloads.job ? t('heal.progress', { n: formatCount(healDownloads.job.done), total: formatCount(healDownloads.job.total) }) : t('heal.failedCount', { n: formatCount(failedDownloads.length) })}
				actionLabel={t('heal.all')}
				busy={healDownloads.job !== null}
				onaction={healAllFailed}
			/>
		{/if}
		{#if missing.length > 0 || missingDownloads.job}
			<StatusCard
				icon={CloudDownload}
				actionIcon={Download}
				title={t('backup.redownload', { n: formatCount(missingDownloads.job?.total ?? missing.length) })}
				detail={missingDownloads.job ? `${formatCount(missingDownloads.job.done)} / ${formatCount(missingDownloads.job.total)}` : ''}
				actionLabel={t('backup.redownload', { n: formatCount(missing.length) })}
				busy={missingDownloads.job !== null}
				onaction={redownloadMissing}
				onstop={missingDownloads.stopping ? undefined : () => missingDownloads.stop()}
				stopLabel={t('backup.stop')}
			/>
		{/if}
		<!-- quick-261121-canon: Re-download to Canon — pre-Canon downloads re-based
		     on their golden records (canonical cover/title/lyrics + official-first
		     default variant), verify-then-replace so a failed upgrade keeps the
		     old copy, and uid-keyed user data (likes, plays, pins, playlists)
		     untouched. User-initiated ONLY, with count + total size up front. -->
		{#if preCanonDownloads.length > 0 || canonMigration.job}
			<StatusCard
				icon={Sparkles}
				actionIcon={Download}
				title={canonMigration.job ? t('canon.progressTitle') : t('canon.title')}
				detail={canonMigration.job ? t('canon.progress', { n: formatCount(canonMigration.job.done), total: formatCount(canonMigration.job.total) }) : t('canon.preCount', { n: formatCount(preCanonDownloads.length), size: formatBytes(canonSizeBytes) ?? '0 B' })}
				actionLabel={t('canon.redownload')}
				busy={canonMigration.job !== null}
				onaction={migrateToCanon}
			/>
		{/if}
		<ul class="list">
			<VirtualList items={downloadsList} rowHeight={100} gap={4} key={(track) => track.uid}>
				{#snippet row(track)}
				<li class="row-line">
					<div class="swipe-wrap">
						<SwipeReveal />
						<!-- The shared row (see the liked list above). On THIS tab the inline Download
						     button renders its greyed "downloaded" state, which is what the sibling
						     control used to show. -->
						<!-- quick-261010-sar: the artist-name rule, app-wide — SMART-resolved artist name. -->
						<SongRow
							{track}
							danger={editMode}
							smartArtist
							onplay={() => rowAction(track)}
							onrequestmenu={() => openMenu(track)}
						/>
					</div>
				</li>
			{/snippet}
			</VirtualList>
		</ul>
		<p class="note">{t('library.downloadsNote')}</p>
	{:else}<p class="empty"><Download size={28} /><span>{t('library.noDownloads')}</span></p>{/if}
{:else if tab === 'fav-artists'}
	{#if library.favArtists.length}
		<div class="fav-grid">
			{#each library.favArtists as name (name)}
				<button class="fav-tile" class:edit-row={editMode} use:tapBounce onclick={() => {
					if (editMode) removeFavArtist(name);
					else goto(names.artistHref(name));
				}}>
					<span class="fav-avatar" style:background-image={readArtistCover(name) ? `url(${readArtistCover(name)})` : coverGradient(name)}></span>
					<span class="fav-name">{names.dnArtist(name)}</span>
					{#if editMode}<span class="fav-trash"><Trash2 size={14} /></span>{/if}
				</button>
			{/each}
		</div>
	{:else}<p class="empty"><Users size={28} /><span>{t('library.noFavArtists')}</span></p>{/if}
{:else if tab === 'radio'}
	<!-- quick-260927-2cy: this branch MUST sit before the final else — that else IS History. -->
	<RadioList onrequestmenu={openMenu} />
{:else if tab === 'books'}
	<!-- quick-261122-books: like radio, this branch MUST sit before the final else (History).
	     tabList stays [] here — the series view owns its own Play / Play-from-here (chapter
	     order, sameList), so the generic Play-all / Shuffle row never shuffles a book. -->
	<BooksList onrequestmenu={openMenu} initialGenre={page.url.searchParams.get('genre')} />
{:else}
	{#if history.entries.length}
		<ul class="list">
			<VirtualList items={historyList} rowHeight={100} gap={4} key={(track) => track.uid}>
				{#snippet row(track)}
				<li class="row-line">
					<div class="swipe-wrap">
						<SwipeReveal />
						<!-- The shared row (see the liked list above). History is deliberately NOT
						     bulk-editable (it has its own Clear all), so no `danger` here. -->
						<!-- quick-261010-sar: the artist-name rule, app-wide — SMART-resolved artist name. -->
						<SongRow
							{track}
							smartArtist
							onplay={() => playEntry(track)}
							onrequestmenu={() => openMenu(track)}
						/>
					</div>
				</li>
			{/snippet}
			</VirtualList>
		</ul>
	{:else}<p class="empty"><Clock size={28} /><span>{t('history.empty')}</span></p>{/if}
{/if}

<!-- quick-260915-vb9: per-tab list sheet (⋯). Only applicable rows render — no dead entries. -->
{#if listMenuOpen}
	<ModalScrim label={t('menu.close')} onclose={() => (listMenuOpen = false)} />
	<div class="sheet" role="dialog" aria-modal="true" aria-label={tabLabel} transition:fly={{ y: 240, duration: 200 }} use:dragClose={{ onclose: () => (listMenuOpen = false) }} use:focusTrap>
		<div class="sheet-head">{tabLabel}</div>
		{#if tabList.length}
			<button class="mi" aria-label={t('menu.addToQueue')} title={t('menu.addToQueue')} onclick={queueWholeList} use:tapBounce><ListEnd size={18} /></button>
			<button class="mi" aria-label={t('menu.playNext')} title={t('menu.playNext')} onclick={playListNext} use:tapBounce><ListStart size={18} /></button>
		{/if}
		{#if detailPlaylist}
			<button class="mi danger" aria-label={t('library.deletePlaylist')} title={t('library.deletePlaylist')} onclick={deleteDetailPlaylist} use:tapBounce><Trash2 size={18} /></button>
		{/if}
		{#if listMenuHasItems}
			<button class="mi danger" aria-label={t('library.clearList')} title={t('library.clearList')} onclick={clearCurrentList} use:tapBounce><Trash2 size={18} /></button>
		{/if}
		<button class="mi close" aria-label={t('menu.close')} title={t('menu.close')} onclick={() => (listMenuOpen = false)} use:tapBounce><X size={18} /></button>
	</div>
{/if}

<TrackMenu track={menuTrack} open={menuOpen} onclose={() => (menuOpen = false)} />

<!-- User 2026-10-06 (audit): in-app confirms replacing native confirm(). -->
<!-- quick-261102-libaudit: title is the action, body the question — they were the same string,
     so the modal (and a screen reader) said it twice. -->
<ConfirmModal
	open={clearListOpen}
	title={t('library.clearList')}
	body={t('library.clearListConfirm', { name: detailPlaylist ? names.zhLock(detailPlaylist.name) : tabLabel })}
	confirmLabel={t('library.clearList')}
	confirmIcon={Trash2}
	onconfirm={confirmClearList}
	onclose={() => (clearListOpen = false)}
/>
<ConfirmModal
	open={deletePlaylistId !== null}
	title={t('library.deletePlaylist')}
	body={t('library.deletePlaylistConfirm', { name: deletePlaylistName })}
	confirmLabel={t('library.deletePlaylist')}
	confirmIcon={Trash2}
	onconfirm={confirmDeletePlaylist}
	onclose={() => (deletePlaylistId = null)}
/>

<style>
	.head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 16px 0 12px; flex-wrap: wrap; }
	.head h1 { font-size: calc(1.4rem * var(--fs-title, 1)); margin: 0; min-width: 0; }
	/* quick-261006-actrow: the action bar is the page's SECOND row (below the tab pills) and it
	   now stretches across the FULL row width on every library tab — each button grows equally
	   (`flex: 1` on `.actions .edit-btn`), so whether 2 or 4 buttons render they always span the
	   row. Pills, not circles: a circle cannot stretch. 44px touch height, icon grid-centred,
	   labelled via aria-label + title. `.edit-btn` lives only in `.actions`. */
	.edit-btn { display: grid; place-items: center; min-width: 44px; height: 44px; padding: 0; border-radius: 12px; cursor: pointer; transition: background 0.15s, transform 0.1s; }
	@media (hover: hover) { .edit-btn:active { transform: scale(0.92); } }
	.edit-btn[aria-pressed='true'] { background: var(--color-primary); color: var(--color-on-primary); /* quick-261102-rrb */ border-color: transparent; }
	.actions { display: flex; gap: 8px; margin-bottom: 14px; }
	.actions .edit-btn { flex: 1 1 0; min-width: 0; }
	/* fav-artists tiles only — the track rows' copy of this is SongRow's `danger`. */
	.edit-row { color: var(--color-danger-text); }
	.edit-row:hover { background: color-mix(in srgb, var(--color-danger-text) 8%, transparent); }
	.tabs { display: flex; gap: 8px; margin-bottom: 14px; }
	.tabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; padding: 14px 0; border-radius: 999px; cursor: pointer; min-width: 0; }
	/* User 2026-10-06 (audit): 10px -> 14px padding for 44px minimum touch target. */
	.tabs button.active { background: var(--color-primary); color: var(--color-on-primary); /* quick-261102-rrb */ border-color: transparent; }
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
	/* D-11 used to lay out the swipe-wrap beside a trailing DownloadControl. quick-260919-l9e
	   moved that control INSIDE the row (settings.rowActions), so the wrap is now the only child
	   and this rule survives purely to give it `flex: 1` over the li's full width. */
	.row-line { display: flex; align-items: center; gap: 6px; }
	.row-line .swipe-wrap { flex: 1; min-width: 0; }
	/* UX-04: positioning context for the swipe reveal layers. The reveal spans sit BEHIND the row
	   (the row carries an opaque background); the row's translateX (use:swipeAction) slides to
	   expose the correct side. overflow:hidden masks the reveal at rest + clips the row travel. */
	.swipe-wrap { position: relative; overflow: hidden; border-radius: 10px; }
	/* quick-260919-l9e: every track row on this page is SongRow.svelte now (its styles travelled
	   with it — Svelte scopes per component), and unlike the artist / album / charts / search pages
	   this one renders NO row skeleton, so the whole `.row` / `.art` / `.meta` / `.r-*` block went
	   with the markup. `.edit-row` stays below: the fav-artists tiles still use it, and the
	   in-row half of it (red text, is-active suppressed) is now SongRow's `danger` prop. */
	.pl { margin-bottom: 18px; }
	.pl-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
	.pl-head h2 { font-size: 1rem; margin: 0; }
	.count { color: var(--color-text-muted); font-size: 0.75rem; font-weight: 400; }
	.del { background: none; border: none; color: var(--color-text-muted); cursor: pointer; display: grid; place-items: center; padding: 6px; min-width: 44px; min-height: 44px; }
	/* User 2026-10-06 (audit): 28px -> 44px minimum touch target (destructive action needs accuracy). */
	.empty { display: flex; flex-direction: column; align-items: center; gap: 10px; color: var(--color-text-muted); padding: 48px 16px; text-align: center; font-size: 0.875rem; }
	.empty-sm { color: var(--color-text-muted); font-size: 0.8125rem; padding: 4px 8px; }
	.note { color: var(--color-text-muted); font-size: 0.6875rem; margin-top: 12px; }
	/* kyf: fav-artists tab grid — responsive round-avatar tiles. */
	.fav-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 14px; }
	.fav-tile { position: relative; background: none; border: none; padding: 6px; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 6px; color: var(--color-text); border-radius: 12px; }
	.fav-tile:hover { background: var(--color-surface); }
	.fav-avatar { width: 88px; height: 88px; border-radius: 50%; background-size: cover; background-position: center; }
	.fav-name { font-size: 0.8125rem; font-weight: 600; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
	.fav-tile.edit-row .fav-name { color: var(--color-danger-text); }
	.fav-tile.edit-row .fav-avatar { filter: brightness(0.65); }
	.fav-trash { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -60%); color: #fff; pointer-events: none; }
	/* ---- quick-260915-vb9: per-tab list sheet (mirrors the album page's playlist picker) ---- */
	.sheet { position: fixed; left: 12px; right: 12px; bottom: 16px; z-index: 81; background: var(--color-surface-2); border: 1px solid var(--color-border); border-radius: 16px; padding: 8px; max-width: 680px; margin: 0 auto; box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.5); max-height: 70vh; overflow-y: auto; }
	.sheet-head { font-size: 0.8125rem; color: var(--color-text-muted); padding: 8px 10px; }
	.mi { width: 100%; display: flex; align-items: center; gap: 12px; background: none; border: none; color: var(--color-text); font-size: 0.9375rem; padding: 12px; border-radius: 10px; cursor: pointer; text-align: start; }
	.mi:hover { background: var(--color-surface); }
	.mi.danger { color: var(--color-danger-text); }
	.mi.close { color: var(--color-text-muted); }
</style>
