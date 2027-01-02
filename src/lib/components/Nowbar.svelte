<script lang="ts">
    // Reusable compact "now bar" (mtv-followup). Originally lived inline in (app)/+layout.svelte;
    // extracted here so NowPlaying.svelte can reuse the same shape as the YT-Music-style sticky
    // mini-bar when the queue/lyrics sheet is fully open. Two variants:
    //   - 'docked' (default): position:fixed near the bottom of the viewport, the original
    //     layout-level mini-player. `.np-open` calls player.expand() unless overridden.
    //   - 'embed': position:static, sits in the parent's normal flow. Used inside NowPlaying.svelte
    //     in the fullshrink layout so the cover/title/artist/play row stays visible above the
    //     open subnav sheet.
    import {
        MoreVertical,
        Play,
        Pause,
        Loader,
        Moon,
        SkipBack,
        SkipForward,
        Volume1,
        Volume2,
        VolumeX,
        Heart,
    } from "@lucide/svelte";
    import { fade } from "$lib/motion"; // quick-261102-u4t: reduce-motion aware
    import SeekBar from "$lib/components/SeekBar.svelte";
    import { player, fmtTime } from "$lib/stores/player.svelte";
    import { openIntent, settleDeferredOpen } from "$lib/services/open-intent";
    import { names } from "$lib/stores/names.svelte";
    import { settings, effectiveTarget } from "$lib/stores/settings.svelte";
    // quick-261116-lyrux (Fix 2): the generated-translation publication (NpLyrics
    // publishes; this bar reads) — see stores/lyrics-translation.svelte.ts.
    import { lyricsTranslation, publishedLineFor } from "$lib/stores/lyrics-translation.svelte";
    import { sleepTimer } from "$lib/stores/sleepTimer.svelte";
    import { coverSwipe } from "$lib/actions/coverSwipe";
    // quick-261116-dtap: cover double-tap → random discovery dive (Phase 3). The handler
    // (coverRandom) sits beside handleOpen below; the action lives on .np-art ONLY.
    import { doubleTap } from "$lib/actions/doubleTap";
    import { playRandomDiscovery } from "$lib/services/random-discovery";
    import { CHART_GENRE_LABEL } from "$lib/services/home-charts";
    import { playerSwipe } from "$lib/components/swipe-act";
    import CoverArt from "$lib/components/CoverArt.svelte";
    import { tapBounce } from "$lib/actions/tapBounce";
    import KeyTip from "$lib/components/KeyTip.svelte";
    import { t, tMaybeKey } from "$lib/i18n";
    import { marquee } from "$lib/actions/marquee";
    // quick-261115-inj: desktop bar — right-click / long-press opens the TrackMenu, plus Like +
    // Download beside the track info (the same per-song pair NowPlaying's transport carries).
    import { longpress } from "$lib/actions/longpress";
    import { library } from "$lib/stores/library.svelte";
    import { toast } from "$lib/stores/toast.svelte";
    import { tick as hapticTick } from "$lib/util/haptics";
    import TrackMenu from "$lib/components/TrackMenu.svelte";
    import DownloadControl from "$lib/components/DownloadControl.svelte";
    // quick-260919-1we (F2): the docked mini player's lyric line. parseLRC + the SHARED active-line
    // scan, over the SHARED pin-aware lyrics read — so the line shown here is the same LRC the
    // NowPlaying pane shows, including a user's Fix-lyrics pick (D-4).
    // quick-260919-2jo: `parseLyrics`, NOT the raw `parseLRC` — the one lyric seam that applies the
    // Chinese script lock (and repaints live when it is flipped). Same signature, same output shape.
    import { activeLineAt, lineProgressAt, lyricSongRate, type LyricLine } from "$lib/services/lrc";
    import { parseLyrics } from "$lib/stores/lyric-script.svelte";
    import { readLyrics } from "$lib/stores/lyric-pins.svelte";
    import { splitParenLines, reorderPairs, hiddenByReplace } from "$lib/services/lrc";
    // quick-260926-mzn: the EFFECTIVE offset (local ?? listeners' consensus ?? -0.5s preset), same as the pane.
    import { getEffectiveLyricOffset, ensureSharedLyricOffset, lyricOffsetVersion } from "$lib/stores/lyric-offset.svelte";

    type Variant = "docked" | "embed";

    let {
        variant = "docked",
        onOpen,
    }: {
        variant?: Variant;
        onOpen?: () => void;
    } = $props();

    const np = $derived(player.current ?? player.pendingTrack);
    const resolving = $derived(!player.current && !!player.pendingTrack);

    // NOWBAR-XFADE: on track change the {#key np?.uid} block remounts the cover + title + artist so
    // an in:/out:fade crossfades the outgoing content out while the incoming fades in (mirrors the
    // NowPlaying meta crossfade). This is a Svelte JS transition, so the global app.css
    // `:root[data-reduce-motion] * { transition:none!important }` rule does NOT stop it — it must be
    // guarded explicitly. settings.reduceMotion is the app flag (wired to :root[data-reduce-motion]);
    // OR the OS prefers-reduced-motion query so OS-only users also get the instant swap. Duration 0
    // → instant remount, no animated fade. The existing @media .np-open { transition:none } rule
    // stays as-is — it governs the coverSwipe slide, not this content fade.
    const osReduceMotion =
        typeof window !== "undefined" && window.matchMedia
            ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
            : false;
    const xfadeMs = $derived(
        settings.reduceMotion || osReduceMotion ? 0 : 200,
    );
    // Track-identity key for the crossfade remount. player.current is a full Track (has uid);
    // player.pendingTrack is a {artist,title,cover} stub with no uid — fall back to artist|title so
    // an optimistic stub also keys distinctly and crossfades when the real track resolves.
    const npKey = $derived(
        player.current?.uid ?? `${np?.artist ?? ""}|${np?.title ?? ""}`,
    );

    // quick-260919-1we (F2): the currently-sung line, or "" to keep the artist line.
    //
    // 1. parseLRC ONLY — deliberately no reorderPairs / splitParenLines. Those two exist to serve
    //    NowPlaying's stacked pane (an original/translation pair rendered on two rows); one line in
    //    an 11px row has no room for a pair, so raw parsed lines are the right granularity here.
    //    This derived depends on the lyric STRING, not on currentTime, so it costs one pass over the
    //    LRC per TRACK — not per tick. quick-260919-2jo: the script conversion rides INSIDE that same
    //    once-per-track pass (parseLyrics), so the per-tick scan below still walks plain strings.
    // quick-261020-lyr1: SAME pipeline as NpLyrics — splitParenLines(reorderPairs(parseLyrics))
    // so the Nowbar's line obeys the same translation settings (Hide parenthesised
    // translations/lines). The visible-lines filter mirrors NpLyrics's render guard.
    // quick-261116-lyrux (Fix 2): the filter now runs over rows that REMEMBER each
    // line's index in the FULL (unfiltered) array — the generated-translation
    // publication is aligned to that full array, so the active row's fullIdx is the
    // lookup key. `lyricLines` below keeps its exact old shape for activeLineAt.
    const lyricRows = $derived.by(() => {
        const src = readLyrics(player.current);
        if (!src) return [] as { line: LyricLine; fullIdx: number }[];
        const all = splitParenLines(reorderPairs(parseLyrics(src)));
        // Filter hidden lines (same as NpLyrics's {#if} guards):
        // - lyricsHideParenLines ON → hide the entire paren/translation line
        // - lyricsHideParenTranslation ON → hide paren/translation lines (show parent instead)
        // - translateMode === 'replace' → hide original when translation sibling exists (hiddenByReplace)
        // quick-261020-lyr2: also catches isTranslation (separate-line translations).
        // quick-261020-lyr4: Replace mode for embedded translations.
        const rows: { line: LyricLine; fullIdx: number }[] = [];
        const replace = {
            mode: settings.translateMode,
            translationOn: settings.lyricsLang !== "off",
            siblingShown: !settings.lyricsHideParenLines && !settings.lyricsHideParenTranslation,
        };
        all.forEach((l, i) => {
            const isTr = l.fromParen || l.isTranslation;
            if (isTr && settings.lyricsHideParenLines) return;
            if (isTr && settings.lyricsHideParenTranslation) return;
            if (hiddenByReplace(all, i, replace)) return;
            rows.push({ line: l, fullIdx: i });
        });
        return rows;
    });
    const lyricLines = $derived(lyricRows.map((r) => r.line));
    // quick-261130-sungend — the song's singing rate (median s/syllable over its normal-density sung
    // lines), so the underline finishes when a short line is done being SUNG instead of crawling
    // across a long instrumental gap (the NpLyrics sweep's sibling; same displayLineEnd maths).
    const lyricRate = $derived(lyricSongRate(lyricLines, player.duration));
    // quick-260926-mis: same offset as the pane, same function, so the two surfaces cannot drift.
    const lyricOffset = $derived(getEffectiveLyricOffset(player.current?.uid));
    // 2. The early return gates the whole scan: with the setting off this costs one boolean read per
    //    tick and nothing else. `variant !== "docked"` is D-8's embed exclusion — repeating the
    //    current line directly above NowPlaying's full lyrics pane is noise.
    // 3. It returns a STRING. player.currentTime changes ~4x/s so this re-evaluates ~4x/s, but
    //    Svelte 5 only writes the DOM when the VALUE changes — so the repaint (and the {#key} fade)
    //    happens on LINE change, never once per timeupdate tick. No $effect, no logAction, nothing
    //    else on the timeupdate firehose.
    //
    // parseLRC silently drops every line with no timestamp, so an unsynced plain-text LRC yields []
    // -> "" -> the artist line renders unchanged. Same for an instrumental and for no lyrics at all.
    // That is the whole degrade story; it needs no extra branch.
    // quick-260919-1we (correction): the layout SWITCH. D-8 made the lyric REPLACE the artist, and
    // the user rejected that trade - losing the artist was too much information. Their own two
    // options were a third line or artist-on-the-title-line; this is the second, because of what
    // D-8 was actually right about: the Nowbar is a fixed --nowbar-h (64px) docked bar and MUST NOT
    // jump. A third line makes the meta column 3 rows when a lyric exists and 2 when it doesn't -
    // a per-track, and during an instrumental gap a per-SECOND, height change. Moving the artist up
    // keeps the column at exactly TWO rows in every state there is:
    //   setting off          -> title / artist
    //   setting on, lyric    -> title . artist / lyric
    //   setting on, no lyric -> title . artist / (empty, height-reserved)
    // Two rows always, so nothing can shift: not between tracks, not when an LRC is unsynced
    // (parseLRC drops untimestamped lines -> [] -> ""), not in an instrumental gap, not when the
    // lyrics resolve async mid-track. The reserved row is a plain fixed height on .np-lyricrow, not
    // a &nbsp; or a min-height, so "empty" and "full" are byte-identical geometry.
    //
    // This is SETTING-driven, never TRACK-driven, and that is the whole point. Deciding the layout
    // per track (two-line-with-artist only for tracks that HAVE lyrics) would look tidier for a
    // no-lyric track but reintroduces exactly the jump D-8 forbade, one per track change and one
    // more whenever a late lyric resolve lands.
    const lyricsRow = $derived(settings.nowbarLyrics && variant === "docked");
    // quick-260926-mzn: fetch the listeners' consensus only when the lyric row is rendered; the pane
    // fetches for itself when it mounts and the store dedupes when both are up. Same no-self-
    // invalidation guarantee as NpLyrics' twin effect: ensureSharedLyricOffset writes no $state
    // synchronously, and this effect never reads the `_shared` it writes after its awaits.
    $effect(() => {
        if (!lyricsRow) return;
        lyricOffsetVersion();
        const uid = player.current?.uid;
        const src = readLyrics(player.current);
        if (uid && src) ensureSharedLyricOffset(uid, src);
    });

    // quick-261122-ugcb1: the displayed line's index, lifted out of lyricText so the underline loop
    // below can tell whether the per-frame clock has already crossed into the NEXT line before the
    // ~4Hz timeupdate swaps the text (it then holds the old line's underline at full instead of
    // flashing the new line's progress under the old words).
    const shownIdx = $derived(
        lyricsRow && !player.error ? activeLineAt(lyricLines, player.currentTime, lyricOffset).idx : -1,
    );

    // quick-261122-ugcb1 — THE NOWBAR UNDERLINE (UGC lyrics B1, brief §2.6). ONE underline under the
    // lyric line, growing left→right in real time: width = progress through the line
    // (now − start) / (end − start), lineProgressAt in lrc.ts (explicit §2.4 end, legacy fallback =
    // next line's start). Its speed silently tells the listener how long the line is and when it
    // ends — and makes a wrong end-time instantly FELT, so every listener is a timing-quality sensor
    // for the editor's drag-fix loop. Deliberately SIMPLE (Hector 2026-11-20 20:31, two surfaces):
    // no per-character sweep here, ever — that is the NowPlaying pane's job (B4).
    //
    // Glide: a requestAnimationFrame loop reads the AUDIO ELEMENT's clock (player.liveTime(), the
    // Song Beat per-frame seam) and writes `transform` straight onto the element — no $state on the
    // per-frame path, so nothing reactive re-renders at 60Hz. The loop only runs while playing; a
    // paused bar paints once (re-painted when a seek moves currentTime).
    let ulineEl = $state<HTMLElement | null>(null);
    $effect(() => {
        const el = ulineEl;
        if (!el || !lyricsRow) return;
        const lines = lyricLines;
        const off = lyricOffset;
        const dur = player.duration;
        const rate = lyricRate;
        const paint = () => {
            const p = lineProgressAt(lines, player.liveTime(), off, dur, rate);
            const shown = shownIdx;
            const frac = p.idx > shown ? 1 : p.idx < shown ? 0 : p.frac;
            el.style.transform = `scaleX(${frac})`;
        };
        if (!player.playing) {
            void player.currentTime;
            paint();
            return;
        }
        let raf = 0;
        const loop = () => {
            paint();
            raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(raf);
    });

    const lyricText = $derived.by(() => {
        if (!lyricsRow) return "";
        // A playback error must never be hidden behind a lyric. When there IS an error the Nowbar is
        // not the surface to show the song's poetry on, so the artist+error branch takes the row back.
        if (player.error) return "";
        const idx = shownIdx;
        if (idx < 0) return "";
        const original = lyricLines[idx].text;
        // quick-261116-lyrux (Fix 2): REPLACE mode means the generated translation
        // REPLACES the original — "since we want it replaced", the bar follows the
        // pane. Precedence, explicitly: a SETTLED generated translation for the
        // active line (published by NpLyrics, keyed by the row's FULL-array index)
        // wins over the original text; everything else is unchanged — a pending
        // line, an unpublished track, a different target, or below mode all keep
        // the original, and the embedded-LRC sibling handling in lyricRows above
        // is untouched (when the active row IS an embedded translation line, its
        // published slot holds that same embedded text, so the two agree).
        if (settings.translateMode === "replace" && settings.lyricsLang !== "off") {
            const gen = publishedLineFor(
                {
                    uid: lyricsTranslation.uid,
                    lang: lyricsTranslation.lang,
                    lines: lyricsTranslation.lines,
                    pending: lyricsTranslation.pending,
                },
                player.current?.uid ?? "",
                effectiveTarget(settings.lyricsLang),
                lyricRows[idx]?.fullIdx ?? -1,
            );
            if (gen !== null) return gen;
        }
        return original;
    });

    // NP-05 boundaries (D-02): rubber-band a prev swipe on the first track, but always allow a
    // next swipe while a current track exists. player.next() owns queue growth, so an end-of-queue
    // left swipe must commit and let the store top up instead of resisting at the visual boundary.
    const npIndex = $derived(
        player.queue.findIndex((t) => t.uid === player.current?.uid),
    );
    const hasPrevNeighbor = $derived(npIndex !== 0);

    // quick-260919-et3: the desktop player-bar gate. et3 already made this bar span rail-edge to
    // window-edge at >=1024px; this fills it in with the YouTube-Music transport (prev/play/next +
    // elapsed/total) and a volume control.
    //
    // This is a DOM gate, not just a CSS one, and the `(hover: hover)` half is the reason. iOS
    // ignores `audio.volume` entirely (writes are swallowed, reads stay 1), so a volume slider on a
    // touch surface is a control that visibly does nothing. A width-only query would render one on
    // a landscape tablet. Requiring a hover-capable pointer keeps every touch device — phone,
    // tablet, touchscreen laptop in touch mode — on the untouched mobile markup: no slider, no
    // speaker button, no transport, nothing in the DOM at all.
    //
    // `variant === "docked"` is the second exclusion: the `embed` variant renders INSIDE the open
    // NowPlaying sheet, which has its own full transport a few hundred pixels below.
    let hoverDesktop = $state(false);
    $effect(() => {
        const mq = window.matchMedia("(min-width: 1024px) and (hover: hover)");
        hoverDesktop = mq.matches;
        const onChange = () => (hoverDesktop = mq.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    });
    const desktopBar = $derived(hoverDesktop && variant === "docked");

    // quick-260919-et3: the `2:06 / 2:33` readout. fmtTime is the store's existing NaN/Infinity-safe
    // formatter (player.svelte.ts) — not a second one.
    //
    // These are $derived and $derived is LAZY: on mobile `.np-time` is never rendered, so neither
    // one is ever read and neither is ever computed. player.currentTime is a ~4x/s firehose, but a
    // derived STRING only writes the DOM when the string changes — i.e. once per second, one text
    // node, no $effect and nothing else on the tick path (same property the 1we lyric row has).
    //
    // player.duration is documented as "0 until loadedmetadata; never NaN", so the unknown-duration
    // state is `duration > 0`, not a NaN check. It renders a fixed-width em dash pair and .np-time
    // carries a min-width, so the readout box is the same size before and after metadata lands and
    // the same size at 0:59 and 10:00 — no twitch, ever.
    const elapsedText = $derived(fmtTime(player.currentTime));
    const totalText = $derived(
        player.duration > 0 ? fmtTime(player.duration) : "—:—",
    );

    // quick-260919-et3: muted OR dragged to zero both read as "no sound", so both show VolumeX and
    // both label the button "Unmute" — clicking it must give sound back either way, which
    // player.toggleMute() + setVolume's unmute-on-raise contract already guarantee.
    const silent = $derived(player.muted || player.volume === 0);

    function fallbackCover(): string {
        return "linear-gradient(145deg,#3a2d63,#1a1326)";
    }

    // quick-260920-nyq: computed ONCE — the truthiness test and the url() previously restated the
    // same expression twice (the same defect quick-260915-w4f fixed in NowPlaying's cellBg).
    const npCover = $derived(player.displayCover ?? np?.cover);
    // conv-670: a dead cover of the current song is repaired from here too. It used to wait until
    // Now Playing was opened. healCover is one-shot per song + url, so both surfaces may call it.
    $effect(() => {
        const uid = player.current?.uid;
        if (uid && npCover) void player.healCover(uid);
    });
    // openmusic-pilot-fixes-2026-11-30 #5: a tap while the first track is still resolving is
    // KEPT (deferred), not dropped by a disabled button — it opens Now Playing the moment the
    // track becomes current, and is forgotten if the resolve fails (open-intent.ts).
    let wantOpen = $state(false);
    function handleOpen() {
        if (onOpen) return onOpen();
        const intent = openIntent(!!player.current, !!player.pendingTrack);
        if (intent === "open") player.expand();
        else if (intent === "defer") wantOpen = true;
    }
    $effect(() => {
        if (!wantOpen) return;
        const next = settleDeferredOpen(!!player.current, !!player.pendingTrack);
        if (next === "wait") return;
        wantOpen = false;
        if (next === "open") player.expand();
    });

    // quick-261116-dtap: the cover double-tap dive. Feedback = the haptic tick (the
    // settings-gated leaf — the toggle reaches it via the settings store seam), the
    // action's own .dtap-pulse on the cover, and a toast naming what the dive landed
    // on. A null result is the home discovery tap's unplayable toast, never silence.
    async function coverRandom() {
        hapticTick();
        const r = await playRandomDiscovery();
        if (!r) {
            toast.show(t("home.unplayable"));
            return;
        }
        if (r.kind === "genre") toast.show(t("toast.dtapGenre", { genre: t(CHART_GENRE_LABEL[r.genre]) }));
        else if (r.kind === "local") toast.show(t("toast.dtapLocal"));
        else toast.show(t("toast.dtapAny"));
    }

    // quick-261115-inj: right-click / long-press on the docked bar opens the TrackMenu — desktop
    // AND phone (follow-up). longpress cancels past 8px of movement, so a coverSwipe drag never
    // opens it, and it eats the trailing click so the hold does not also expand Now Playing.
    // Not the embed variant (NowPlaying has its own menu); not while resolving (pendingTrack is a
    // stub, the menu needs a real Track).
    let menuOpen = $state(false);
    function openBarMenu(e?: Event) {
        if (variant !== "docked" || !player.current) return;
        e?.preventDefault();
        (e?.currentTarget as HTMLElement | null)?.blur();
        if (e?.type === "longpress") hapticTick();
        menuOpen = true;
    }
    // quick-261115-likeid: song-level identity (library.isLikedTrack), same as NowPlaying.
    const currentLiked = $derived(
        player.current ? library.isLikedTrack(player.current) : false,
    );
    function toggleLike() {
        if (!player.current) return;
        library.toggleLike(player.current);
        toast.show(
            library.isLikedTrack(player.current)
                ? t("toast.liked")
                : t("toast.unliked"),
        );
    }
</script>

<!-- quick-260919-et3: the play/pause control, lifted into a snippet so the desktop transport
     cluster and the mobile right-hand button are the SAME markup rather than two copies that
     drift. Exactly one call site renders per breakpoint. The resolving-spinner branch, the
     .motion-always escape hatch and the .play-glyph crossfade are all carried over verbatim. -->
{#snippet playControl()}
    {#if resolving}
        <span
            class="np-btn np-spin motion-always btn-primary"
            role="img"
            aria-label={t("common.loading")}
            aria-busy="true"><Loader size={18} /></span
        >
    {:else}
        <button
            class="np-btn tip-host btn-primary"
            aria-label={t(player.playing ? "nowplaying.pause" : "nowplaying.play")}
            aria-busy={player.loading}
            onclick={() => player.toggle()}
            use:tapBounce
        >
            <!-- quick-261008-keytip: left placement — the bar is overflow:hidden with ~12px of
                 headroom, so a top bubble would clip; leftwards is open bar. This snippet is
                 shared by the mobile button and the desktop cluster, so both get the tip. -->
            <KeyTip label={t(player.playing ? "nowplaying.pause" : "nowplaying.play")} keys={["Space"]} placement="left" />
            <span
                class="play-glyph"
                class:is-playing={player.playing}
                aria-hidden="true"
            >
                <span class="pg pg-play"><Play size={18} /></span>
                <span class="pg pg-pause"><Pause size={18} /></span>
            </span>
        </button>
    {/if}
{/snippet}

{#if np}
    <div class="nowbar" class:embed={variant === "embed"}>
        <div class="np-prog" class:indet={player.loading}>
            {#if player.loading}
                <!-- quick-260809-mvz: `.motion-always` — the indeterminate loader rail is the same
                     kind of "still working" signal as the spinner, so neither reduce-motion gate
                     may touch it. Full speed everywhere; see the .sliver rule below. -->
                <i class="sliver motion-always"></i>
            {:else}
                <SeekBar variant="mini" />
            {/if}
        </div>
        <!-- NP-05 (D-06): a horizontal swipe on the content row slides it 1:1 and snaps, or slides
             off + swaps the track on commit/flick — the lighter mini-player surface, NOT a peeking
             multi-cover carousel. The node-tested coverSwipe drives node.style.transform itself, so
             no local slideX binding is needed (same idiom as NowPlaying's .cover-strip). Direction
             matches the cover: drag left→right = prev, right→left = next, same 0.28×width commit +
             0.5px/ms flick + boundary rubber-band only for prev at the first track. coverSwipe NEVER setPointerCapture-s on
             pointerdown and arms a one-shot trailing-click suppressor only on a committed swipe, so a
             sub-slop tap still reaches onclick={handleOpen} (tap-to-expand, D-07) while a committed
             swipe never replays it. Attached to .np-open ONLY — the .np-prog loader rail above sits
             OUTSIDE this button and stays visually pinned while the content slides (UI-SPEC §5). -->
        <button
            class="np-open"
            aria-label={t("nowbar.openNowPlaying")}
            aria-busy={resolving}
            onclick={handleOpen}
            oncontextmenu={openBarMenu}
            use:longpress
            onlongpress={openBarMenu}
            use:coverSwipe={{
                // quick-261108-swp: each direction follows settings.swipePlayer.
                ...playerSwipe(settings.swipePlayer, player.current, hasPrevNeighbor),
                enabled: !resolving,
            }}
        >
            <!-- COVER-01 (D-09): the single player.resolvedCover field is the primary art source —
                 it is set synchronously on play() from track/cache and reactively updated when the
                 async tier chain lands, so a no-cover-source track shows resolved art here once the
                 chain settles. While still resolving an optimistic stub (current null, pendingTrack
                 set), fall back to the tapped np.cover, then to the seeded gradient (D-12).
                 quick-260920-nyq: that field is now read through player.displayCover, so the shared
                 reactive cover cache (pin → uid → name) leads here exactly as it does on the hero,
                 the OS media card and every list row — one cache write repaints all of them. -->
            <!--
                 NOWBAR-XFADE: .np-art + .np-meta are wrapped in {#key npKey} so a track change
                 remounts them and the in:/out:fade crossfades cover + text together. They stay
                 DIRECT flex children of .np-open (no wrapper element) so the 10px gap + ellipsis
                 layout is byte-unchanged. coverSwipe is on the un-keyed .np-open button, so the
                 gesture surface is never remounted mid-drag (the slide is the button transform; the
                 crossfade is the inner content swap on the post-commit store change). -->
            {#key npKey}
                <!-- quick-261116-dtap: use:doubleTap on the COVER ONLY (Q6). It claims
                     cover clicks in the capture phase: a single tap runs handleOpen
                     deferred by ≤260ms (the ONLY taps in the app that pay the window —
                     title/text taps hit .np-open's onclick instantly, as before), a
                     double tap cancels the expand and dives (coverRandom). coverSwipe
                     is untouched: its committed-swipe click suppressor sits on .np-open
                     (an ancestor), so it eats post-swipe clicks before this action's
                     gate ever sees them. enabled mirrors the button's disabled state. -->
                <span
                    class="np-art"
                    in:fade={{ duration: xfadeMs }}
                    out:fade={{ duration: xfadeMs }}
                    use:doubleTap={{
                        onsingletap: handleOpen,
                        ondoubletap: coverRandom,
                        enabled: !resolving,
                    }}
                    style:background-image={fallbackCover()}
                >
                    <CoverArt src={npCover} song={np} />
                </span>
                <span
                    class="np-meta"
                    in:fade={{ duration: xfadeMs }}
                    out:fade={{ duration: xfadeMs }}
                >
                    <span class="np-title" use:marquee>
                        <span class="marquee-inner">
                        {names.dnTitle(np?.title ?? "", np?.artist ?? "")}{#if lyricsRow}<span
                                class="np-tl-artist"
                                >· {names.dnArtist(np?.artist ?? "")}</span
                            >{/if}
                        </span>
                    </span>
                    <!-- quick-260919-1we (correction): the second row. With lyricsRow on it belongs
                         to the lyric ALONE - the artist moved up to the title line, so a lyric no
                         longer costs it (the user's objection to D-8). .np-lyricrow pins the row's
                         height so an empty lyric (no LRC / unsynced / instrumental gap) occupies the
                         same box a full one does; see the lyricsRow comment for why that is the one
                         thing this row must guarantee.
                         The error branch stays FIRST and still wins: a playback failure is not
                         something to hide behind a song's poetry, and the second row is where the
                         Nowbar has always put it.
                         xfadeMs is the file's existing reduced-motion-aware duration (0 under
                         settings.reduceMotion OR the OS query) - reused, not a second motion gate.
                         in: only, no out:: an outgoing line animating while the incoming one arrives
                         in the same 11px row reads as a smear. The {#key lyricText} block is the
                         1we performance property and is unchanged - it remounts on the line VALUE
                         changing, i.e. per LINE, never per timeupdate tick. -->
                    <span class="np-artist" class:np-lyricrow={lyricsRow} use:marquee>
                        <span class="marquee-inner">
                        {#if player.error}
                            {#if !lyricsRow}{names.dnArtist(np?.artist ?? "")} · {/if}<span class="err"
                                >{tMaybeKey(player.error)}</span
                            >
                        {:else if lyricsRow}
                            {#if lyricText}
                                {#key lyricText}
                                    <span class="np-lyric" in:fade={{ duration: xfadeMs }}>{lyricText}<span
                                        class="np-uline"
                                        aria-hidden="true"
                                        bind:this={ulineEl}
                                    ></span></span>
                                {/key}
                            {/if}
                        {:else}
                            {names.dnArtist(np?.artist ?? "")}
                        {/if}
                        </span>
                    </span>
                </span>
            {/key}
        </button>
        {#if desktopBar && player.current}
            <!-- quick-261115-inj: Like + Download sit beside the track info (per-song actions), apart
                 from the readout/volume/transport cluster (playback controls) on the right. -->
            <div class="np-acts">
                <button
                    class="np-t"
                    class:on={currentLiked}
                    aria-pressed={currentLiked}
                    aria-label={currentLiked ? t("menu.liked") : t("menu.like")}
                    onclick={toggleLike}
                    use:tapBounce
                    ><Heart size={18} fill={currentLiked ? "currentColor" : "none"} /></button
                >
                <span class="np-dl"><DownloadControl track={player.current} size={18} /></span>
            </div>
        {/if}
        {#if variant === "docked" && player.current}
            <!-- conv-677: the bar's menu was long-press / right-click only. -->
            <button
                class="np-more"
                aria-label={t("menu.options")}
                aria-haspopup="dialog"
                onclick={openBarMenu}
                use:tapBounce><MoreVertical size={18} /></button
            >
        {/if}
        {#if sleepTimer.active}
            <!-- Active sleep-timer indicator: tappable, opens the global sheet (D-08). On the
			     nowbar D-07 allows icon-only; the mm:ss countdown is shown for minutes mode when
			     present. The . st-label container is min-0 so the short countdown never breaks the
			     row layout (memory rule). End-of-track mode shows the moon alone. -->
            <button
                class="st-badge btn-glass"
                aria-label={t("menu.sleepTimer")}
                onclick={() => (sleepTimer.sheetOpen = true)}
                use:tapBounce
            >
                <Moon size={16} />
                {#if sleepTimer.mode === "minutes"}<span class="st-label"
                        >{fmtTime(sleepTimer.remaining / 1000)}</span
                    >{/if}
            </button>
        {/if}
        {#if desktopBar}
            <!-- quick-260919-et3 (follow-up): the right-hand cluster, in flow order readout →
                 volume → transport, so prev/play/next are RIGHTMOST and the play button lands at
                 the same edge the mobile bar puts it ("put prev · pause · next at the right like
                 mobile play at the right"). The first cut of this bar copied YouTube Music and
                 pinned the transport to the LEFT; the user wants the mobile position mirrored, not
                 the reference.
                 The readout travelled WITH the transport rather than staying behind. Left alone
                 beside the title it stopped reading as a clock for the controls and started reading
                 as a third line of track metadata; it describes the transport, so it sits with it.
                 All three stay OUTSIDE .np-open, which is the tap-to-expand + coverSwipe surface —
                 a nested <button> there would be invalid HTML and would fight the gesture. They are
                 direct .nowbar children, so the bar's own 10px flex gap separates them and no
                 wrapper element is needed to group them on the right: .np-open is `flex: 1` and
                 eats all the slack, which is what pushes the whole cluster to the edge. -->
            <span class="np-time">{elapsedText} / {totalText}</span>
            <!-- quick-260919-et3: the volume control, now to the LEFT of the transport. A NATIVE
                 <input type="range"> — it is keyboard-operable, screen-reader-labelled and
                 drag-correct for free, and a hand-rolled pointer-drag slider would be a hundred
                 lines to get worse.
                 `value={player.muted ? 0 : player.volume}` keeps the thumb honest while muted
                 without destroying the level the store is holding for the unmute. -->
            <div class="np-vol">
                <button
                    class="np-volbtn"
                    aria-label={t(silent ? "nowbar.unmute" : "nowbar.mute")}
                    onclick={() => player.toggleMute()}
                    use:tapBounce
                >
                    {#if silent}<VolumeX size={18} />{:else if player.volume < 0.5}<Volume1
                            size={18}
                        />{:else}<Volume2 size={18} />{/if}
                </button>
                <input
                    class="np-volrange"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    aria-label={t("nowbar.volume")}
                    value={player.muted ? 0 : player.volume}
                    oninput={(e) =>
                        player.setVolume(e.currentTarget.valueAsNumber)}
                />
            </div>
            <!-- Reuses nowplaying.previous / nowplaying.next — the same actions, so the same
                 labels; no new keys for something already named. playControl is the SHARED snippet
                 the mobile branch below renders, so the resolving-spinner + glyph-crossfade markup
                 exists once, not once per breakpoint. -->
            <div class="np-transport">
                <button
                    class="np-t tip-host"
                    aria-label={t("nowplaying.previous")}
                    onclick={() => player.prev()}
                    use:tapBounce><SkipBack size={20} /><KeyTip label={t("nowplaying.previous")} keys={["←"]} placement="left" /></button
                >
                {@render playControl()}
                <button
                    class="np-t tip-host"
                    aria-label={t("nowplaying.next")}
                    onclick={() => player.next()}
                    use:tapBounce><SkipForward size={20} /><KeyTip label={t("nowplaying.next")} keys={["→"]} placement="left" /></button
                >
            </div>
        {:else}
            {@render playControl()}
        {/if}
    </div>
{/if}

{#if variant === "docked"}
    <TrackMenu track={player.current} open={menuOpen} onclose={() => (menuOpen = false)} />
{/if}

<style>
    .nowbar {
        /* quick-260611-fr9: docked nowbar blends flush with the tabbar as one continuous bottom
		   surface (YT-Music style). Full-width, bottom flush on top of the tabbar (which owns the
		   safe-area inset — do NOT add safe-area padding here or it double-counts), rounded TOP
		   corners only + square bottom, single divider (tabbar's own border-top). The `.embed`
		   variant below is unchanged. */
        position: fixed;
        left: 0;
        right: 0;
        bottom: var(--tabbar-h);
        height: var(--nowbar-h);
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        background: var(--color-bg);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        /* Top + sides only — no bottom border so there's no double divider against the tabbar. */
        /*border-width: 1px 1px 0 1px;
        border-style: solid;
        border-color: rgba(255, 255, 255, 0.08);*/
        margin: 0 auto;
        z-index: 20;
        overflow: hidden;
        border-top: 1px solid var(--color-border);
    }

    /* Ensure child content stays interactive and on top */
    .nowbar > * {
        position: relative;
        z-index: 2;
    }
    /* Embed variant: same visual shell, no fixed positioning. Parent (.np.fullshrink) owns
	   the placement so this bar can sit at the top of the now-playing view. */
    .nowbar.embed {
        position: static;
        left: auto;
        right: auto;
        bottom: auto;
        margin: 0;
        padding-inline-start: 0;
        padding-inline-end: 0;
        max-width: none;
        z-index: 4;
    }
    .np-prog {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        height: 3px;
        /* over the content row: the bar's press area reaches below this 3px line */
        z-index: 3;
    }
    .np-prog > i {
        display: block;
        height: 100%;
        background: var(--color-primary);
    }
    .np-prog.indet {
        overflow: hidden;
        background: rgba(255, 255, 255, 0.12);
    }
    .np-prog.indet > i.sliver {
        width: 35%;
        animation: np-indet 1.1s ease-in-out infinite;
    }
    @keyframes np-indet {
        0% {
            transform: translateX(-110%);
        }
        100% {
            transform: translateX(310%);
        }
    }
    /* quick-260809-mvz: no reduced-motion slowdown. The rail ran at 2.2s instead of 1.1s under the
       OS pref, which is the same "still working" signal moving at half speed for no benefit — it
       runs at one speed everywhere now, like the spinner it sits next to. */
    .np-open[aria-busy="true"] {
        cursor: progress;
    }
    /* quick-260809-mvz: the rotation moved OFF the inner <svg> onto .np-spin itself. app.css's
       reduce-motion escape hatch is a `.motion-always` CLASS, and we cannot put a class on the
       Lucide-rendered svg — but .np-btn is a solid 40px circle, so spinning the button box instead
       of the glyph is pixel-identical. The resolve spinner now turns under both reduce-motion
       gates; a frozen one reads as a hung app. */
    .np-spin {
        display: grid;
        place-items: center;
        opacity: 0.85;
        animation: np-spin 0.9s linear infinite;
    }
    @keyframes np-spin {
        to {
            transform: rotate(360deg);
        }
    }
    .np-open {
        flex: 1;
        min-width: 0;
        /* quick-261115-inj: the hold opens the TrackMenu — no iOS callout / text selection over it. */
        -webkit-touch-callout: none;
        -webkit-user-select: none;
        user-select: none;
        display: flex;
        align-items: center;
        gap: 10px;
        background: none;
        border: none;
        padding: 0;
        cursor: pointer;
        text-align: start;
        color: inherit;
    }
    /* NP-05 reduced-motion: coverSwipe sets the spring-back/commit `transition` inline on .np-open,
       so collapse it to instant here (the track change still happens, only the slide animation is
       removed — UI-SPEC §5 / mirrors NowPlaying's .cover-strip reduced-motion override). */
    @media (prefers-reduced-motion: reduce) {
        .np-open {
            transition: none !important;
        }
    }
    .np-art {
        position: relative;
        overflow: hidden;
        width: 44px;
        height: 44px;
        border-radius: 8px;
        flex: none;
    }
    .np-meta {
        min-width: 0;
        display: flex;
        flex-direction: column;
        background: var(--color-bg);
        padding: 1px;
        border-radius: none;
    }
    /* Nowbar surface is always the dark-translucent purple panel (in both themes), so the
	   text colors are pinned to light tones rather than tracking --color-text — otherwise the
	   light theme inverts text to near-black and the nowbar reads as dark-on-dark. */
    .np-title {
        display: block;
        font-size: 0.8125rem;
        font-weight: 700;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--color-text);
    }
    .np-artist {
        display: block;
        font-size: 0.6875rem;
        color: var(--color-text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    /* quick-260919-1we (correction): the artist, appended to the title line so the lyric can have
       the second row to itself. Regular weight at 0.7 opacity keeps the title the thing the eye
       lands on - this is the same line, not a promotion. */
    .np-tl-artist {
        font-weight: 400;
        opacity: 0.7;
        margin-inline-start: 4px;
    }
    /* quick-260919-1we (correction): the height reservation, and the only load-bearing rule in this
       change. The second row is fixed at its own line box whether it holds a lyric, an error, or
       nothing at all, so the docked bar's geometry is identical for a track with an LRC, a track
       with an unsynced LRC, a track with no lyrics, and a track sitting in an instrumental gap.
       Without this the empty row would collapse to 0 and the title would slide down. */
    /* .np-lyricrow {
    } */
    /* quick-261122-ugcb1: the underline rides the lyric's own box (inline-block so its width is
       the TEXT's width, not the row's), 1.5px, primary colour, scaled from the left. transform-only:
       the rAF loop never triggers layout. overflow stays VISIBLE on the inline-block: an
       overflow:hidden inline-block takes its bottom edge as the baseline and would lift the line;
       the old overflow/ellipsis pair was inert on the former inline span anyway (the .np-artist row
       + marquee own clipping and overflow motion). */
    .np-lyric {
        position: relative;
        display: inline-block;
    }
    .np-uline {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 1.5px;
        border-radius: 1px;
        background: var(--color-primary);
        transform: scaleX(0);
        transform-origin: left center;
        pointer-events: none;
    }
    .np-lyric {
        font-size: 0.6875rem;
        color: var(--color-text);
        opacity: 0.9;
        white-space: nowrap;
        overflow: visible;
    }
    .err {
        color: var(--color-danger-text);
    }
    .np-btn {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        cursor: pointer;
        flex: none;
        display: grid;
        place-items: center;
        transition: transform 0.12s ease;
    }
    /* MENU-03 / D-12: hover-capable devices only — on touch a held finger latches the
       :active scale; use:tapBounce supplies the one-shot touch press feedback instead. */
    @media (hover: hover) {
        .np-btn:active {
            transform: scale(0.92);
        }
    }
    /* Sleep-timer badge: a small subtle variant of .np-btn (NOT the primary play button) — pill,
	   transparent, sits to the LEFT of the play button. min-0 label so the mm:ss never overflows. */
    .np-more {
        flex: none;
        width: 36px;
        height: 44px;
        padding: 0;
        display: grid;
        place-items: center;
        background: none;
        border: none;
        border-radius: 50%;
        color: var(--color-text-muted);
        cursor: pointer;
    }
    .st-badge {
        --glass: 0.08;
        display: flex;
        align-items: center;
        gap: 4px;
        flex: none;
        min-width: 0;
        max-width: 88px;
        height: 32px;
        padding: 0 10px;
        border-radius: 999px;
        font-size: 0.75rem;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition: transform 0.12s ease;
    }
    @media (hover: hover) {
        .st-badge:active {
            transform: scale(0.92);
        }
    }
    .st-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    /* quick-260919-et3 (D-6): at desktop the tab bar is a LEFT RAIL, so nothing occupies the
       bottom edge any more — the docked nowbar drops to the floor and starts where the rail ends.
       `right: 0`, the height, the blur and the border-top all still apply, so it spans rail-edge
       to window-edge: the YouTube Music desktop player bar, for three declarations.

       `:not(.embed)` is a guard, not decoration — `.embed` is the position:static variant that
       NowPlaying mounts inside itself, and a leaked `left` offset there would shove it sideways
       inside the sheet.

       Explicitly NOT done: a desktop two-pane now-playing (cover left, queue + lyrics right), a
       desktop-specific transport layout, or any restructuring of NowPlaying.svelte. Tapping this
       bar at desktop still opens the same full-screen sheet, which still covers the rail. That is
       a deliberate omission, not an oversight: CLAUDE.md flags NowPlaying.svelte (~2000 lines) as
       a re-render hotspot to SPLIT, and growing it with a desktop variant is how it got that big.

       quick-260919-oc6: the "still covers the rail" half is no longer true — the sheet now insets
       past the rail (`left: var(--rail-w)` on `.np`) and the rail stays mounted while it is open.
       The deliberate omission that REMAINS is the desktop-specific transport layout / the
       NowPlaying split itself. */
    @media (min-width: 1024px) {
        .nowbar:not(.embed) {
            inset-inline-start: var(--rail-w); /* quick-261102-wl9: follows the rail in RTL */
            bottom: 0;
        }

        /* quick-260919-et3 (fill-in): the transport + volume clusters. EVERY rule for them lives
           inside this media query — not because the elements could otherwise leak (they are
           `{#if desktopBar}`-gated and simply do not exist on mobile) but because the file's
           mobile-safety audit greps for exactly that, and a rule sitting outside would be a false
           positive that costs someone a re-audit.

           Both clusters are `flex: none` inside a `height: var(--nowbar-h)` / `overflow: hidden`
           bar, and their tallest child is the existing 40px .np-btn. The bar's height is a fixed
           custom property, so 64px is structurally guaranteed in every state (lyric, no lyric,
           instrumental gap, error) — the 1we measurement stands untouched. */
        .np-transport {
            display: flex;
            align-items: center;
            gap: 4px;
            flex: none;
        }
        /* Prev/next: flat ghost buttons, deliberately NOT the filled primary circle — the play
           button stays the one accented control in the cluster, as in the reference. */
        .np-t {
            background: none;
            border: none;
            color: var(--color-text);
            width: 34px;
            height: 34px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            cursor: pointer;
            opacity: 0.85;
            transition:
                background 0.12s ease,
                transform 0.12s ease;
        }
        .np-t:hover {
            background: rgba(255, 255, 255, 0.1);
            opacity: 1;
        }
        .np-t:active {
            transform: scale(0.92);
        }
        /* tabular-nums + min-width is the no-twitch pair: equal-width digits stop the readout
           breathing every second, and the reserved box stops 0:59 -> 10:00 (and the pre-metadata
           em-dash state) from nudging the cover and title sideways. */
        .np-time {
            /* No margin: as a direct .nowbar child the bar's own `gap: 10px` spaces it. The
               margin-left here was for its old home INSIDE .np-transport, whose gap is 4px. */
            font-size: 0.75rem;
            color: var(--color-text);
            opacity: 0.7;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
            min-width: 84px;
            text-align: center;
        }

        .np-acts {
            display: flex;
            align-items: center;
            gap: 2px;
            flex: none;
        }
        .np-t.on {
            color: var(--color-primary);
            opacity: 1;
        }
        /* DownloadControl ships a 40px list-row box; fit it to the 34px .np-t siblings here
           rather than changing the shared component (its list call sites depend on it). */
        .np-dl :global(.dc) {
            width: 34px;
            height: 34px;
        }
        .np-vol {
            display: flex;
            align-items: center;
            gap: 6px;
            flex: none;
        }
        .np-volbtn {
            background: none;
            border: none;
            color: var(--color-text);
            width: 34px;
            height: 34px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            cursor: pointer;
            opacity: 0.85;
            transition:
                background 0.12s ease,
                transform 0.12s ease;
        }
        .np-volbtn:hover {
            background: rgba(255, 255, 255, 0.1);
            opacity: 1;
        }
        .np-volbtn:active {
            transform: scale(0.92);
        }
        /* `appearance: none` + an explicit track/thumb is required because the two vendors
           disagree about everything else; the element itself stays a native range input, so
           keyboard arrows, Home/End and pointer capture keep working for free. */
        .np-volrange {
            -webkit-appearance: none;
            appearance: none;
            width: 90px;
            height: 4px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.25);
            cursor: pointer;
        }
        .np-volrange::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            background: var(--color-text);
            cursor: pointer;
        }
        .np-volrange::-moz-range-thumb {
            width: 12px;
            height: 12px;
            border: none;
            border-radius: 50%;
            background: var(--color-text);
            cursor: pointer;
        }
    }
</style>
