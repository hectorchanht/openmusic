<script lang="ts">
	import { scrollBehavior } from '$lib/motion';
	import { tick, untrack } from 'svelte';
	import { player, SKIP_REASON_KEY } from '$lib/stores/player.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n';
	import { longpress } from '$lib/actions/longpress';
	import { swipeAction } from '$lib/actions/swipeAction';
	import { readCoverByUidOrName, readChosenCover, bumpCoverVersion } from '$lib/stores/cover-version.svelte';
	import { backfillCovers } from '$lib/services/cover-backfill';
	import { upNextCoverNeeds, UPNEXT_COVER_MAX } from '$lib/services/upnext-covers';
	import { upNextScrollKey } from '$lib/services/upnext-scroll';
	import { firstPaintWindow, growWindow, effectiveWindow, type RenderWindow } from '$lib/services/upnext-render-window';
	import { pickRowCover, queueRowCover } from '$lib/services/row-cover';
	import { sizedCover, ROW_COVER_PX } from '$lib/services/cover-size';
	import { coverGradient } from '$lib/services/cover-gradient';
	import { tick as hapticTick } from '$lib/util/haptics';
	import RowBadges from '$lib/components/RowBadges.svelte';
import CoverArt from '$lib/components/CoverArt.svelte';
	import type { Track } from '$lib/sources/types';

	// quick-260919-np3: the Up-Next pane, lifted OUT of NowPlaying.svelte verbatim. Nothing about the
	// rows, the reorder drag, the swipe actions or the cover fill changed — only their home did. The
	// parent keeps the TrackMenu / VersionPicker mounts (one each, shared with the other panes), so
	// the two gestures that open them arrive as callbacks.
	//
	// `open` replaces the old `sheetState !== 'closed'` read and `rows`/`startIndex` replace the
	// upNextList / upNextStart derivations; `tab === 'queue'` is GONE as a gate because mounting this
	// component IS that gate now (the parent only renders it for the selected tab on mobile, and as
	// one of three columns at >=1280px).
	// upnext-no-scroll-to-current: `open` now means "the pane is ON SCREEN" — the parent computes it
	// via `upNextPaneOpen(wide, sheetState)`, so at >=1280px it is true from mount (the column is
	// visible while sheetState stays 'closed'); on the phone it is unchanged (sheet half/full).
	let {
		rows,
		startIndex,
		resolvedCovers,
		open,
		onMenu,
		onVersions
	}: {
		rows: Track[];
		startIndex: number;
		resolvedCovers: Record<string, string>;
		open: boolean;
		onMenu: (track: Track, onremove?: () => void) => void;
		onVersions: (track: Track) => void;
	} = $props();

	// quick-261019-qkh: index of the currently-playing row WITHIN `rows`. Rows above it
	// (i < currentRowIdx) are already played — rendered dimmed via `is-played`, still fully
	// interactive (a tap replays via the existing non-fresh play). -1 when current isn't in the
	// list; the anchor/clamp keeps it in, so that only happens transiently.
	const currentRowIdx = $derived(rows.findIndex((t) => t.uid === player.current?.uid));
	// quick-261108-h3w: while a Generate tap rebuilds the tail, the upcoming rows are the STALE
	// list — keep only the played rows + current (none until the tapped song lands in the queue)
	// and show skeleton rows in place of the tail. A prefix slice, so `i` still indexes `rows`.
	const shownRows = $derived(player.upNextPending ? rows.slice(0, currentRowIdx + 1) : rows);

	// openmusic-upnext-open-lag-2026-11-23: PROGRESSIVE RENDER. The tap's own frame mounts only the
	// playing row and the rows after it (services/upnext-render-window.ts has the numbers and the
	// why); every other row arrives in after-paint batches. `i` in the template stays an index into
	// `rows`, so the drag, the is-played dim and reorderQueue are unchanged.
	let win = $state<RenderWindow>(
		untrack(() => firstPaintWindow(rows.length, rows.findIndex((t) => t.uid === player.current?.uid)))
	);
	let winFull = $state(false);
	const shown = $derived(effectiveWindow(win, shownRows.length, currentRowIdx, winFull));
	const shownSlice = $derived(shownRows.slice(shown.lo, shown.hi));

	/** Top of the playing row on screen — the anchor a prepend batch must hold still. */
	function playingRowTop(): number | null {
		const li = queueListEl?.querySelector('.q-row.playing')?.closest('li');
		return li ? li.getBoundingClientRect().top : null;
	}

	// The batch loop: starts only AFTER the first paint (rAF → task), one batch per task so a tap or
	// scroll is never queued behind the whole list. Runs once per mount: every read is untracked.
	$effect(() => {
		if (typeof window === 'undefined') return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const step = async () => {
			if (cancelled) return;
			const total = untrack(() => shownRows.length);
			const cur = untrack(() => win);
			const next = growWindow(cur, total);
			if (!next) {
				winFull = true;
				return;
			}
			// Rows prepended ABOVE the playing row would push the list down under the reader: hold the
			// playing row still (the pane pins it to the top on open). Same task, before paint.
			const before = next.lo < cur.lo ? playingRowTop() : null;
			win = next;
			if (before !== null) {
				await tick();
				if (cancelled) return;
				const after = playingRowTop();
				const container = queueListEl?.closest('.panel') as HTMLElement | null;
				if (after !== null && container) container.scrollTop += after - before;
			}
			timer = setTimeout(step, 0);
		};
		const raf = requestAnimationFrame(() => {
			timer = setTimeout(step, 0);
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(raf);
			clearTimeout(timer);
		};
	});

	// quick-260910-q5a / quick-260910-qwt — POST-PAINT cover fill for THIS pane's rows.
	//
	// WHY GATED ON `open`: nothing is fetched until the user actually opens the sheet, so the
	// click-to-play critical path pays zero — a tap with the sheet closed issues no cover call. That
	// is the SAME gate as before (`sheetState !== 'closed'` plus the selected tab); the tab half now
	// lives in the mount.
	// upnext-no-scroll-to-current: at >=1280px `open` is true from mount (the column IS on screen),
	// so this fill now runs there too — which the np3 CEILING below already budgeted for ("both
	// columns mounted → TWO live pools"); before this fix the wide column never filled at all.
	//
	// THE COST NUMBER: <=20 tier-1 /api/deezer/search per fill (UPNEXT_COVER_MAX), <=6 in flight
	// (backfillCovers' CAP=6 pool); the iTunes + CN tiers fire ONLY on a per-row Deezer miss; a
	// re-open issues ~0 (backfillCovers skips cached rows and remembers misses for 5 min).
	//
	// WHY THIS IS *NOT* THE T-26-10-01 FLOOD: that was N uncoordinated per-tile `use:lazyCover`
	// chains, one per rendered row, re-firing on every list render with no shared cap. This is ONE
	// capped pool from ONE site, aborted on re-run, behind the apiFetch governor. The
	// no-`use:lazyCover`-on-Up-Next rule still holds — do not re-introduce it.
	//
	// quick-260919-np3 CEILING: Related owns an IDENTICAL pool of its own now, so at >=1280px (both
	// columns mounted) there are TWO live pools instead of one, i.e. <=40 tier-1 calls per track
	// change instead of <=20. That is deliberate: a single shared pool would have to split one
	// UPNEXT_COVER_MAX budget across both lists, and since a similarity-generated queue has no seeded
	// covers at all (a live probe of 20 `track.getSimilar` pairs returned withImage: 0) Up Next would
	// consume the whole budget and the Related column would render 20 gradients. Both pools stay
	// capped, aborted on re-run, cached, and behind the apiFetch governor's global
	// MAX_CONCURRENT_REQUESTS + circuit breaker, so the ceiling is bounded, not open-ended.
	//
	// SELF-INVALIDATION GUARD (cf. restore-effect-self-invalidation-loop): this effect NEVER reads
	// `coverVersion()` — `upNextCoverNeeds` is cache-free, and the `readCoverByUidOrName` read lives
	// in the template, not here — and `backfillCovers` is called under `untrack`. So `onResolved ->
	// bumpCoverVersion` repaints the tiles but cannot re-trigger the effect that started the fill.
	//
	// PIZ GUARD (quick-260910-piz): `upNextCoverNeeds` skips any row with an https `track.cover`, so
	// an album-installed queue is never even submitted; `backfillCovers` writes the cover cache layers
	// only and never touches `track.cover` / `attachedCover`.
	$effect(() => {
		if (!open) return;
		const list = rows; // the tracked read — a queue change re-runs (and aborts) the fill
		const ac = new AbortController();
		// openmusic-upnext-open-lag-2026-11-23: the fill — even picking the rows — starts AFTER the
		// first paint: zero work and zero network in the tap's frame (rAF → task, the same hop the
		// batch loop uses).
		let timer: ReturnType<typeof setTimeout> | undefined;
		const start = () => {
			if (ac.signal.aborted) return;
			const needs = upNextCoverNeeds(list);
			if (!needs.length) return;
			untrack(() => {
				void backfillCovers(needs, {
					signal: ac.signal,
					onResolved: () => bumpCoverVersion(),
					max: UPNEXT_COVER_MAX
				});
			});
		};
		const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => (timer = setTimeout(start, 0))) : 0;
		// A re-run (queue change / sheet close / unmount) aborts the in-flight fill, so at most ONE
		// pool is ever live per pane. backfillCovers treats abort != miss, so nothing is poisoned.
		return () => {
			if (raf) cancelAnimationFrame(raf);
			clearTimeout(timer);
			ac.abort();
		};
	});

	// quick-261130-heal: the queue rows' heal + TTL retry are no longer this pane's code. Each row's
	// CoverArt carries `heal={track}`, so a dead / stalled row cover goes to the SHARED verified heal
	// pass (services/cover-heal.ts — mark dead, evict, ONE capped backfill, probe-before-commit) and
	// a still-coverless row is retried there after the negative-miss TTL — the same path every other
	// surface (search, library, home, related) uses. ONE PATH: the pane owns only its open-pass above.

	// quick-260910-nx6: the split-by-direction swipe on the UP-NEXT list (right = open the version
	// picker, left = remove). swipeAction is a PURE DOM gesture — the host fires haptics on commit
	// (PATTERNS.md 3.3).
	// quick-260910-omt: the removal used to be silent AND irreversible — a mis-swipe permanently
	// session-excluded the song (D-10 removedUids) with no feedback. It now raises an undo toast:
	// removeFromQueue hands back a receipt, restoreToQueue reverses the queue index, the manual
	// pin and the exclusion. The callback lives HERE because stores stay i18n-free and never
	// import UI; it closes over the receipt only, never over private player state. Per the toast
	// contract a superseding toast DISCARDS a pending undo (it can never fire late).
	function queueSwipeVersions(track: Track) {
		onVersions(track);
		hapticTick();
	}
	// conv-677: ⋮, long-press and right-click all open the menu here, and it carries the swipe-left action.
	function rowMenu(track: Track) {
		onMenu(track, track.uid === player.current?.uid ? undefined : () => queueSwipeRemove(track));
	}
	function queueSwipeRemove(track: Track) {
		const r = player.removeFromQueue(track.uid);
		if (!r) return; // nothing removed (current row / not in queue) -> no toast, nothing to undo
		toast.show(t('toast.removedFromQueue'), {
			action: { label: t('toast.undo'), run: () => player.restoreToQueue(r) }
		});
		hapticTick();
	}

	// ---- Up-Next reorder: custom pointer/touch drag on the far-right grip handle ----
	// (NOT native HTML5 DnD — poor on touch). On drop we call player.reorderQueue,
	// which pins the moved track manual so it survives the next fresh-play regen.
	let queueListEl = $state<HTMLElement | null>(null);
	// quick-260618-ink (tweak 2): one-shot latch — plain let (NOT $state) so reading it does not make
	// the scroll effect re-run.
	// upnext-no-scroll-to-current: the boolean became a uid-KEYED latch — it holds the
	// `upNextScrollKey` last scrolled to, so a song change (new key) scrolls once more while a queue
	// mutation under the same current (same key) is a no-op; null (pane closed) re-arms it.
	let scrolledKey: string | null = null;
	let dragFrom = $state(-1); // source row index while dragging (-1 = idle)
	let dragOver = $state(-1); // current target row index
	let rowDragY = $state(0); // px the lifted row follows the finger
	let rowDragStartY = 0;

	/** Find the queue row index under client-Y `y` by measuring each <li>'s rect. */
	function rowIndexAt(y: number): number {
		if (!queueListEl) return dragFrom;
		const items = queueListEl.querySelectorAll('li');
		for (let i = 0; i < items.length; i++) {
			const r = items[i].getBoundingClientRect();
			if (y < r.top + r.height / 2) return i + shown.lo;
		}
		return items.length - 1 + shown.lo;
	}

	function gripDragDown(e: PointerEvent, index: number) {
		e.stopPropagation(); // don't trigger the row's play onclick
		dragFrom = index;
		dragOver = index;
		rowDragStartY = e.clientY;
		rowDragY = 0;
		try {
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		} catch {
			/* quick-261102-u05 (DECISIONS.md §12): a refused capture must not abort the handler */
		}
	}
	function gripDragMove(e: PointerEvent) {
		if (dragFrom < 0) return;
		rowDragY = e.clientY - rowDragStartY;
		dragOver = rowIndexAt(e.clientY);
	}
	function gripDragUp(commit = true) {
		if (dragFrom < 0) return;
		// list is sliced from the anchor (startIndex); reorderQueue needs queue-absolute indices.
		// quick-261102-u05 (DECISIONS.md §12): a cancel / lost capture never reorders.
		if (commit && dragOver >= 0 && dragOver !== dragFrom)
			player.reorderQueue(dragFrom + startIndex, dragOver + startIndex);
		dragFrom = -1;
		dragOver = -1;
		rowDragY = 0;
	}

	// quick-260618-ink (tweak 2): ONE-SHOT scroll-to-current on Up-Next OPEN. Deliberately NOT a
	// mutation-driven scroll — 260615-mnr removed continuous auto-scroll (overflow-anchor:none) and
	// that must not return.
	//
	// upnext-no-scroll-to-current: now one shot PER (open, current uid). The latch is keyed on the
	// current song instead of a boolean, so next / prev / auto-advance / a row tap re-scroll once each
	// — in the narrow sheet AND the >=1280px column alike (uniform by decision, no `wide` gate here) —
	// while a remove / reorder / regenerate under the same current yields the SAME key and scrolls
	// nothing. That keeps the exact mnr property (no scroll on a mutation), not the per-mutation
	// re-pin it removed. `rows` is a tracked read on purpose: a home-shelf fresh play installs the
	// queue only after the resolve await, i.e. AFTER `current` flipped, so the playing row can be
	// absent at the first rAF — a miss un-latches, and the late weave's re-run then scrolls.
	$effect(() => {
		// TRACKED reads: `open`, `player.current?.uid`, `rows`. The row lookup itself stays inside the
		// rAF callback (untracked DOM read).
		const key = upNextScrollKey(open, player.current?.uid ?? null);
		if (key === null || !rows.length) {
			scrolledKey = null; // closed / nothing playing / nothing rendered — re-arm for the next open
			return;
		}
		if (scrolledKey === key) return; // same song (a queue mutation, a re-tick) — no scroll
		scrolledKey = key; // latch immediately so a reactive re-tick cannot re-scroll
		if (typeof window === 'undefined') return;
		// The DOM may not be laid out the same tick the pane mounts; wait one frame so layout flushed.
		requestAnimationFrame(() => {
			if (scrolledKey !== key) return; // a newer song latched (or the pane closed) meanwhile
			const container = queueListEl?.closest('.panel') as HTMLElement | null;
			const playingRow = queueListEl?.querySelector('.q-row.playing') as HTMLElement | null;
			const li = playingRow?.closest('li') as HTMLElement | null;
			if (!container || !li) {
				scrolledKey = null; // row not rendered yet (fresh play before the weave) — re-arm
				return;
			}
			// Pin the current row to the container TOP (block:'start' semantics) via rect deltas —
			// NOT Element.scrollIntoView() ancestor-walking (it yanks the sheet to full).
			const liRect = li.getBoundingClientRect();
			const cRect = container.getBoundingClientRect();
			const offsetWithin = liRect.top - cRect.top + container.scrollTop;
			// quick-261102-s5t: reduce motion (app flag OR OS) jumps instead of gliding.
			// quick-261102-u4t: the ONE reduce-motion decision ($lib/motion), not an inline copy.
			container.scrollTo({ top: offsetWithin, behavior: scrollBehavior() });
		});
	});
</script>

{#if shownRows.length || player.upNextPending}
	<ul class="list" bind:this={queueListEl}>
		{#each shownSlice as track, j (track.uid)}
			{@const i = j + shown.lo}
			{@const reason = player.skipReason(track.uid)}
			{@const skipped = player.isUnplayable(track.uid) || reason !== null}
			<!-- quick-260910-q5a: the tile's three-rung cover read (see the Gap 3 block below).
			     quick-260910-qwt: now the SHARED pickRowCover — the identical read every other row
			     surface uses (resolved → track.cover → shared cache). Behaviour is unchanged here.
			     Phase 40 D-14: rung 0 is readChosenCover — the pin, then the crowd pick. -->
			<!-- quick-261122-npfix: the CURRENT row mirrors the hero (queueRowCover) — same url,
			     verbatim, so hero cover == current row cover by construction. -->
			{@const qArt = queueRowCover(track.uid === player.current?.uid, player.displayCover, sizedCover(pickRowCover(readChosenCover(track.uid, track.artist, track.title), undefined, resolvedCovers[track.uid], track.cover, readCoverByUidOrName(track.uid, track.artist, track.title)), ROW_COVER_PX))}
			<li
				class:lifted={i === dragFrom}
				class:over={i === dragOver && i !== dragFrom}
				class:is-played={currentRowIdx >= 0 && i < currentRowIdx}
				style:transform={i === dragFrom && rowDragY ? `translateY(${rowDragY}px)` : undefined}
			>
				<!-- Gap 4 (26-10): per-row version-picker trigger, still the single lazy fetchVariants
				     fan-out fired ONLY on a deliberate gesture, never on list render (T-26-10-02).
				     quick-260910-nx6: it is no longer an always-visible per-row button — the trigger is now the
				     swipe-RIGHT reveal below (hidden at rest, per the user decision, one fewer 44px control per
				     row). Keyboard/AT reach is unchanged: the long-press / contextmenu TrackMenu still lists
				     "Play from source" (TrackMenu.svelte → openVersions). The wrapper is a <span>, so the
				     Gap 4 no-button-in-button constraint still holds. -->
				<!-- quick-260615-i9u (Feature A): a probe-confirmed-dead Up-Next entry stays IN the queue
				     (nextPlayableIndex just routes past it) — render it dimmed with a leading ✗ and branch
				     the row tap to retry-that-exact-track instead of a fresh play. swipeAction/longpress/grip
				     are deliberately untouched so reorder + swipe actions keep working on a skipped row.
				     quick-260926-l69: a row carrying a skip reason (e.g. skipped via handleTotalFailure without a
				     dead promotion) is a ✗ row too — it shows the localized reason and its tap retries. -->
				<span class="swipe-wrap q-swipe" class:is-current={track.uid === player.current?.uid}>
				<!-- openmusic-upnext-open-lag-2026-11-23: the three per-row icons are STATIC inline SVG (the
				     lucide Layers / Trash2 / GripVertical paths, same attributes) — a lucide component per
				     icon per row was ~40% of the pane's mount cost; static markup is one template clone. -->
				<!-- quick-260910-nx6: reveal layers sit BEHIND the row; the row's translateX exposes one
				     side. Left edge = versions (a RIGHT drag), right edge = remove (a LEFT drag). aria-hidden
				     — decorative only. -->
				<span class="reveal reveal-versions" aria-hidden="true"><svg class="lucide-icon lucide lucide-layers" width="20" height="20" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></svg></span>
				<span class="reveal reveal-remove" aria-hidden="true"><svg class="lucide-icon lucide lucide-trash-2" width="20" height="20" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></span>
				<!-- quick-260910-nx6: swipeAction's `enabled` is GLOBAL (it would also kill swipe-right, which
				     stays available on the current row) — so the current-row remove gate is expressed by leaving
				     onSwipeLeft UNDEFINED instead: swipeAction calls `onSwipeLeft?.()`, i.e. a silent no-op that
				     still springs the row back. Preserves the old swipe-to-remove `enabled: uid !== current` contract
				     (T-nx6-01: the playing track can never be removed by gesture). -->
				<button class="row q-row" aria-current={track.uid === player.current?.uid ? 'true' : undefined} class:playing={track.uid === player.current?.uid} class:skipped use:swipeAction={{ onSwipeRight: () => queueSwipeVersions(track), onSwipeLeft: track.uid === player.current?.uid ? undefined : () => queueSwipeRemove(track) }} use:longpress onlongpress={(e) => { (e.currentTarget as HTMLElement)?.blur(); rowMenu(track); }} oncontextmenu={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement)?.blur(); rowMenu(track); }} onclick={(e) => { (e.currentTarget as HTMLElement)?.blur(); skipped ? player.retryUnplayable(track) : player.play(track, {fresh: false}); }} title={skipped ? t('nowplaying.skippedRetry') : undefined}>
					<!-- Gap 3 (26-10): the Up-Next LIST tile paints from the SEEDED cover (26-07 seeds the
					     name-stub's cover with the Last.fm image; search/resolved tracks carry their real cover),
					     with a gradient on a true miss — NO per-tile use:lazyCover Deezer→iTunes→CN chain (that
					     was the observed /api/deezer/search flood — T-26-10-01). The `resolvedCovers[track.uid] ??`
					     read is KEPT (zero-cost): the map is still fed by the prev/next CAROUSEL neighbors below,
					     so a row that WAS a neighbor keeps its resolved cover, but the list itself resolves nothing.
					     Accepted trade-off: an Up-Next tile no longer self-heals a dead cover via the chain — only the
					     now-playing track gets the optional HQ upgrade (per the UAT). https-only; never throws.

					     quick-260910-q5a: that 26-07 SEED is dead in practice — a live probe of 20 `track.getSimilar`
					     pairs returned withImage: 0, so a similarity-generated list has no seeded cover at all. The tile
					     therefore now reads a THIRD rung, the shared reactive cover cache, via `readCoverByUidOrName`
					     (uid → name layer). That is a reactive READ depending on coverVersion(), NOT a per-tile fetch —
					     T-26-10-01's no-`use:lazyCover`-here rule still holds; the single capped backfillCovers pass in
					     the gated $effect above is the ONLY network path. Same asymmetry class the hero fixed in
					     cover-hero-mediacard-missing. `track.cover` stays AHEAD of the cache so a quick-260910-piz
					     attached album cover always wins over a per-track image. -->
					<span class="q-art" style:background-image={coverGradient(track.uid)}>
						<CoverArt src={qArt} heal={track} />
					</span>
					<span class="q-text">
						<!-- quick-260926-l69: glyph stays aria-hidden; the reason text is read by screen readers. -->
						{#if skipped}<span class="r-skip"><span aria-hidden="true">✗</span>{#if reason}<span class="r-why">{t(SKIP_REASON_KEY[reason])}</span>{/if}</span>{/if}
						<span class="r-title">{names.dnTitle(track.title, track.artist)}</span>
						<span class="r-artist">{names.dnArtist(track.artist)}</span>
					</span>
					<!-- quick-260723: passive liked/downloaded indicators on up-next rows. -->
					<RowBadges uid={track.uid} {track} />
				</button>
				</span>
				{#if settings.showRowMenu}
					<button class="row-menu" aria-label={t('menu.options')} aria-haspopup="dialog" onclick={() => rowMenu(track)}><svg class="lucide-icon lucide lucide-ellipsis-vertical" width="18" height="18" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/></svg></button>
				{/if}
				<button
					class="grip-handle"
					aria-label={t('nowplaying.reorderTrack')}
					onpointerdown={(e) => gripDragDown(e, i)}
					onpointermove={gripDragMove}
					onpointerup={() => gripDragUp()}
					onpointercancel={() => gripDragUp(false)}
					onlostpointercapture={(e) => { if (e.target === e.currentTarget) gripDragUp(false); }}
					onclick={(e) => e.stopPropagation()}
				><svg class="lucide-icon lucide lucide-grip-vertical" width="18" height="18" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/></svg></button>
			</li>
		{/each}
		{#if player.upNextPending}
			<!-- quick-261108-h3w: the SAME skeleton rows as NpRelated's loading list (Hector), in
			     place of the stale tail while a Generate tap rebuilds it. Skeleton only — no
			     spinner (quick-261029-xor1 XOR rule). -->
			<li class="vh">{t('common.loading')}</li>
			{#each Array(8) as _, i (i)}
				<li><span class="row skel" aria-hidden="true"><span class="r-title sk"></span><span class="r-artist sk"></span></span></li>
			{/each}
		{/if}
	</ul>
{:else}<p class="empty">{t('nowplaying.noQueue')}</p>{/if}

<style>
	/* quick-260919-np3: these rules are the Up-Next SUBSET of NowPlaying.svelte's old panel CSS,
	   moved verbatim with the component they style (Svelte scopes styles per component, so they
	   have to travel with the markup). `.list` / `.row` / `.q-art` / `.r-title` / `.r-artist` /
	   `.empty` / the hover rule also exist in NpRelated.svelte — the two row shapes genuinely
	   diverge below that shared base, and hoisting six declarations into app.css would widen the
	   global surface for no behavioural gain. */
	.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
	/* quick-261102-s5t: logical properties here and below so the row mirrors under Arabic (RTL). */
	.row { width: 100%; text-align: start; background: none; border: none; padding: 8px 6px; border-radius: 8px; cursor: pointer; display: flex; flex-direction: column; }
	/* quick-260910-nx6: the reveal pattern on the UP-NEXT list. The wrapper is a <span> (not the
	   <li>, which also holds the always-visible grip) so the grip never slides with the row;
	   flex:1/min-width:0 make it fill the li beside that sibling button, and the old
	   `.q-row { flex: 1; min-width: 0 }` now applies INSIDE the wrapper where `.row { width: 100% }`
	   sizes it. The opaque background is the quick-260910-k45 root-cause fix carried over: z-index
	   only ORDERS layers, only an opaque background OCCLUDES — without it the grip/reveal icons
	   render through the row's title text mid-swipe (confirmed live before this task). */
	.q-swipe { position: relative; overflow: hidden; border-radius: 10px; flex: 1; min-width: 0; }
	.q-swipe .reveal {
		position: absolute; top: 0; bottom: 0; width: 96px; display: flex; align-items: center;
		justify-content: center; color: var(--color-text-muted); pointer-events: none;
	}
	.q-swipe .reveal-versions { left: 0; }
	.q-swipe .reveal-remove { right: 0; }
	/* The current row's swipe-LEFT is a deliberate no-op (T-nx6-01), so never flash a trash icon
	   that cannot do anything. */
	.q-swipe.is-current .reveal-remove { display: none; }
	.q-swipe .q-row { background: var(--color-bg); position: relative; z-index: 1; }
	/* MENU-03 / D-12: hover-capable devices only — touch otherwise latches this :hover
	   background on a queue row under a held finger while the track menu opens. */
	@media (hover: hover) { .row:hover { background: var(--color-surface); } }
	/* quick-261102-s5t: was rgba(124,92,255,.15) — the retired purple accent, which ignored the
	   runtime accent pick. The playing tint now derives from --color-primary. */
	.row.playing { background: color-mix(in srgb, var(--color-primary) 15%, transparent); }
	/* quick-260910-nx6: `.row.playing` is TRANSLUCENT and, later at equal specificity, would beat
	   the opaque `.q-swipe .q-row` on the playing row and re-open the bleed. Same tint, composited
	   over the opaque bg. `.row.playing` itself stays untouched (it is the generic rule). */
	.q-swipe .q-row.playing { background: color-mix(in srgb, var(--color-primary) 15%, var(--color-bg)); }
	/* Queue rows: play-button + far-right grip side by side. */
	.list li { display: flex; align-items: center; gap: 2px; }
	/* quick-261019-qkh: already-played rows sit above the current one — dim them so the eye
	   lands on the playing row. Placed BEFORE the drag states below so a lifted/dragged row
	   (equal specificity, later in the sheet) still wins while dragging. */
	.list li.is-played { opacity: 0.45; }
	.q-row { flex: 1; min-width: 0; }
	/* quick-260629-nyl Task 1: Up-Next rows lay the lazy album-art thumbnail to the LEFT of a
	   min-width:0 text column so the title/artist still stack and ellipsis as before. The art dims
	   with the row via `.q-row.skipped` (child). */
	.q-row { flex-direction: row; align-items: center; gap: 0; }
	.q-art { position: relative; overflow: hidden; width: 36px; height: 36px; border-radius: 6px; background-color: rgba(255,255,255,0.04); flex: none; margin-inline-end: 8px; }
	.q-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
	/* quick-261102-s5t: padding-sized (~30x34) -> a 44px box, the DESIGN.md hit minimum. */
	/* conv-677: the row menu is not long-press only — the same ⋮ SongRow draws, and it follows the
	   same Settings → Appearance switch (settings.showRowMenu). */
	.row-menu { flex: 0 0 auto; width: 36px; min-height: 44px; padding: 0; display: grid; place-items: center; background: none; border: none; border-radius: 8px; color: var(--color-text-muted); cursor: pointer; }
	.grip-handle { flex: 0 0 auto; background: none; border: none; color: var(--color-text-muted); opacity: 0.55; cursor: grab; touch-action: none; display: grid; place-items: center; min-width: 44px; min-height: 44px; padding: 0; border-radius: 8px; }
	.grip-handle:active { cursor: grabbing; opacity: 0.9; }
	.list li.lifted { position: relative; z-index: 2; opacity: 0.92; }
	.list li.lifted .q-row { background: var(--color-surface); }
	/* quick-260910-nx6: the drop shadow moves to the wrapper — `.q-swipe { overflow: hidden }` would
	   clip it off the row during a grip drag. `.list li.over .q-row` is INSET, so it is unaffected. */
	.list li.lifted .q-swipe { box-shadow: 0 6px 18px rgba(0,0,0,0.4); }
	.list li.over .q-row { box-shadow: inset 0 2px 0 var(--color-primary); }
	.r-title { font-size: calc(0.875rem * var(--fs-title, 1)); font-weight: 600; color: var(--color-text);}
	.r-artist { font-size: calc(0.75rem * var(--fs-artist, 1)); color: var(--color-text-muted); }
	/* quick-260615-i9u (Feature A): a probe-confirmed-dead Up-Next row, dimmed + leading ✗. Tapping
	   it retries that exact track. Reuses existing design tokens (no new hardcoded colors).
	   quick-260910-nx6: scoped to the CHILDREN — dimming the button itself made the whole row
	   translucent, letting the reveal layers behind it show through. Art/text/badges dim, the
	   row's own background stays opaque. */
	.q-row.skipped > * { opacity: 0.45; }
	/* quick-260926-l69: the skip reason sits on the ✗ line (inherits these tokens); one line,
	   ellipsised in the min-width:0 column so a long translation never widens the row. */
	.r-skip { font-size: calc(0.75rem * var(--fs-artist, 1)); font-weight: 600; color: var(--color-text-muted); margin-inline-end: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.r-why { margin-inline-start: 6px; }
	.empty { color: var(--color-text-muted); font-size: 0.875rem; text-align: center; padding: 24px; }
	/* quick-261108-h3w: NpRelated's skeleton row rules, copied with the markup (scoped styles). */
	.row.skel { pointer-events: none; gap: 6px; }
	.row.skel .sk { display: block; }
	.row.skel .r-title { width: 55%; height: 14px; }
	.row.skel .r-artist { width: 38%; height: 12px; }
	.vh { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
</style>
