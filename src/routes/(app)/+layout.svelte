<script lang="ts">
	import { onMount, tick, untrack, type Component } from 'svelte';
	import { watchKeyboard } from '$lib/services/keyboard-open';
	import { shouldEnterTv, TV_OPTOUT_KEY } from '$lib/services/tv-nav';
	import { fly } from '$lib/motion'; // quick-261102-u4t: reduce-motion aware
	import { page } from '$app/state';
	import { goto, afterNavigate, preloadCode } from '$app/navigation';
	import { House, Search, Library, Settings, Heart, ListMusic, Download, Users, Clock, Radio, BookHeadphones, RefreshCw, X } from '@lucide/svelte';
	import { player, SKIP_REASON_KEY } from '$lib/stores/player.svelte';
	import { library } from '$lib/stores/library.svelte';
	import { cacheLibraryBundles } from '$lib/services/song-cache';
	import { settings } from '$lib/stores/settings.svelte';
	import { auth } from '$lib/stores/auth.svelte';
	import { support } from '$lib/stores/support.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { warmScript } from '$lib/services/zh-convert';
	import { uiLang, zhLockTarget } from '$lib/services/zh-ui-script';
	import { online } from '$lib/stores/online.svelte';
	import { swUpdate } from '$lib/stores/swUpdate.svelte';
	import { LANDING_PATHS } from '$lib/services/home-layout';
	import { parseGameLink } from '$lib/services/game-deep-link';
	// quick-260919-oc6: the nav's active-match rule, shared with the library page's allowlist.
	import { navActive, navRetapAction, shouldInterceptNavClick } from '$lib/services/library-tabs';
import { navSignals } from '$lib/stores/nav-signals.svelte';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { deviceImport } from '$lib/stores/device-import.svelte';
	import { retagQueue } from '$lib/stores/retag-queue.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { trackSessionStart } from '$lib/analytics';
	import { communityLyrics } from '$lib/stores/community-lyrics.svelte';
	import { t, ensureLocale, type TranslationKey } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';
	// quick-261022-spring: iOS-style rubber-band overscroll on the window scroller (Android /
	// WebView have no native band — this layers the stretch + spring release on top).
	import { rubberOverscroll } from '$lib/actions/rubberOverscroll';
	// quick-260919-npfix (Fix 2): the pure Space / left / right -> transport mapping. All of the
	// "may I steal this key?" branching lives there so it is node-testable; this file keeps only
	// the listener.
	// quick-260919-keys: same module, extended — Shift+arrows seek, ArrowUp opens now-playing at
	// the top of the page, Escape dismisses the innermost layer, `/` focuses search.
	import {
		transportAction,
		describeTarget,
		seekTargetFraction,
		SEEK_STEP_SECONDS
	} from '$lib/services/transport-keys';
	import Nowbar from '$lib/components/Nowbar.svelte';
	// quick-261116-carmode: the Car Mode takeover — the store's `active` flag swaps the
	// whole shell (page / nav / Nowbar) for the CarMode panel below.
	import { carMode } from '$lib/stores/car-mode.svelte';
import { sleepTimer } from '$lib/stores/sleepTimer.svelte';
import { promoShare } from '$lib/stores/promoShare.svelte';
import { glossary } from '$lib/stores/glossary.svelte';
	// openmusic-download-centre: the Download Conductor's face — monitor on the Nowbar edge + centre.
	import DownloadMonitor from '$lib/components/DownloadMonitor.svelte';
	import ActionPipelineBar from '$lib/components/ActionPipelineBar.svelte';
	import { actionPipeline } from '$lib/stores/action-pipeline.svelte';
	import { downloads } from '$lib/stores/downloads.svelte';
	// quick-261122-voice: the AI voice button (floating) + its sheet.
	import VoiceButton from '$lib/components/VoiceButton.svelte';
	import { voice } from '$lib/stores/voice.svelte';
	import { downloadSheets } from '$lib/stores/download-sheets.svelte';
	// quick-261122-sharefeed: the ready-written share sheet (track ⋮ menu → Share).
	import { overSheets } from '$lib/stores/sheet-stack.svelte';
	import ToastHost from '$lib/components/ToastHost.svelte';

	// Poteto slimming (2026-12-28): NowPlaying + the overlay sheets are NOT first
	// paint — they open on demand — so they are dynamic-imported the first time
	// their flag turns true and stay mounted afterwards (the old mount-once
	// idiom, deferred). Playback itself never waits on this: the <audio> and the
	// player store live in the root layout/store, untouched. NowPlaying also
	// preloads on idle after mount so the first expand is still instant.
	type LazyComp = Component<Record<string, never>>;
	const lazy = $state<Record<string, LazyComp | null>>({});
	function ensureLazy(key: string, load: () => Promise<{ default: LazyComp }>) {
		if (lazy[key]) return;
		lazy[key] = null;
		load().then((m) => (lazy[key] = m.default)).catch(() => delete lazy[key]);
	}
	const loadNowPlaying = () => import('$lib/components/NowPlaying.svelte');
	$effect(() => { if (player.expanded) ensureLazy('nowPlaying', loadNowPlaying); });
	$effect(() => { if (carMode.active) ensureLazy('carMode', () => import('$lib/components/CarMode.svelte')); });
	$effect(() => { if (sleepTimer.sheetOpen) ensureLazy('sleepTimer', () => import('$lib/components/SleepTimerSheet.svelte')); });
	$effect(() => { if (downloads.centreOpen) ensureLazy('downloadCentre', () => import('$lib/components/DownloadCentre.svelte')); });
	$effect(() => { if (downloadSheets.removing) ensureLazy('removeDownload', () => import('$lib/components/RemoveDownloadSheet.svelte')); });
	$effect(() => { if (downloadSheets.picking) ensureLazy('downloadPicker', () => import('$lib/components/DownloadPickerSheet.svelte')); });
	$effect(() => { if (voice.open) ensureLazy('voice', () => import('$lib/components/VoiceSheet.svelte')); });
	$effect(() => { if (support.sheetOpen) ensureLazy('supporter', () => import('$lib/components/SupporterSheet.svelte')); });
	$effect(() => { if (promoShare.sheetOpen) ensureLazy('promoShare', () => import('$lib/components/PromoShareSheet.svelte')); });
	$effect(() => { if (glossary.openId) ensureLazy('glossary', () => import('$lib/components/GlossarySheet.svelte')); });
	onMount(() => {
		const idle = (cb: () => void) =>
			'requestIdleCallback' in window ? requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 2500);
		idle(() => ensureLazy('nowPlaying', loadNowPlaying));
	});

	let { children } = $props();

	// --- Never-stop feedback toast host (PLAY-07 / PLAY-08) ---------------------------------
	// One-way reactive read of `player.notice` (the store→UI channel defined in 16-02), mirroring
	// the `player.error → Nowbar` convention: the host READS the store and INVOKES the store-
	// provided `notice.action`; it never mutates store internals.
	//
	// - kind 'skip'    (D-02/D-03): brief AUTO-DISMISSING pill, NO action button. Bursts replace
	//                  rather than stack — a single `notice` channel + a cleared timer collapse
	//                  rapid skips into one toast that updates its count.
	// - kind 'stopped' (D-04/D-05/D-08): PERSISTENT pill (no auto-dismiss timer). The loop-guard
	//                  variant (reason 'loop-guard') carries a Retry button wired to notice.action
	//                  (the store's recoverFromStop — skip ahead + reset + re-arm). The offline
	//                  variant (reason 'offline') has no action, so no button is shown.
	// Successful same-source failover is SILENT by design (D-01): 16-02 emits NO notice for it, so
	// this host naturally shows nothing — there is intentionally no branch for it here.
	//
	// `host` is a local snapshot so the fly-out transition still plays after the store clears
	// `notice` (e.g. a real `playing` event resets a 'stopped' notice to null).
	type HostToast = { kind: 'skip' | 'stopped'; text: string; action?: () => void };
	let host = $state<HostToast | null>(null);
	let skipTimer: ReturnType<typeof setTimeout> | null = null;
	const SKIP_DISMISS_MS = 2500;

	function clearSkipTimer() {
		if (skipTimer) {
			clearTimeout(skipTimer);
			skipTimer = null;
		}
	}

	$effect(() => {
		const n = player.notice;
		if (!n) {
			// Store cleared the channel (success reset / recovery / skip-window close) — dismiss any
			// toast still on screen.
			clearSkipTimer();
			host = null;
			return;
		}
		// WR-04: compute the localized text inside untrack() so the ONLY reactive dependency of this
		// effect is `player.notice` (read above, tracked). t() reads settings.appLang ($state); if it
		// were tracked here, a later language switch would re-run this effect against a stale notice
		// and re-show a dismissed toast (with a fresh timer) out of nowhere. untrack() severs that
		// hidden dependency — the store now also clears 'skip' notices when its window closes, so the
		// two together close the resurrection bug at the source and in the host.
		untrack(() => {
			if (n.kind === 'corrupt-download') {
				// 31-D-14: the downloaded copy was corrupt — it has been evicted and the song is now
				// streaming. Rendered with the auto-dismissing 'skip' host shape (informational, no
				// Retry): playback did NOT stop, so a sticky pill would overstate it.
				host = { kind: 'skip', text: t('toast.downloadCorrupted') };
				clearSkipTimer();
				skipTimer = setTimeout(() => {
					host = null;
					skipTimer = null;
				}, SKIP_DISMISS_MS);
			} else if (n.kind === 'version') {
				// 43-D-08: an auto-picked substitute may not be the original. Playback did not stop, so
				// the auto-dismissing 'skip' shape — no sticky pill, no Retry.
				host = {
					kind: 'skip',
					text: t('toast.mayNotBeOriginal', { title: names.dnTitle(n.title ?? '', n.artist ?? '') })
				};
				clearSkipTimer();
				skipTimer = setTimeout(() => {
					host = null;
					skipTimer = null;
				}, SKIP_DISMISS_MS);
			} else if (n.kind === 'skip') {
				// D-02: count is always ≥ 1; >1 collapses into the batched "{n} songs skipped" wording.
				// quick-260926-l69: the store emits a closed-union skipReason; localize it here.
				const reason = t(SKIP_REASON_KEY[n.skipReason ?? 'no-source']);
				const text =
					(n.count ?? 1) > 1
						? t('toast.skippedMany', { count: n.count ?? 1, reason })
						: // quick-261102-tlo (DECISIONS.md §8): the ONE display derivation (was the raw catalog title)
							t('toast.skipped', { title: names.dnTitle(n.title ?? '', n.artist ?? ''), reason });
				host = { kind: 'skip', text };
				// Auto-dismiss; restart the timer on every new skip so a burst replaces, not stacks.
				clearSkipTimer();
				skipTimer = setTimeout(() => {
					host = null;
					skipTimer = null;
				}, SKIP_DISMISS_MS);
			} else if (n.kind === 'never-stop') {
				// quick-261116-nstop: the Never-Stop Engine entered a fallback interlude with an
				// empty local pool (retrying) or recovered from one (summary). Playback did NOT
				// stop, so the auto-dismissing 'skip' shape — no sticky pill, no Retry button.
				// The store emits the real key on `msg` (retrying vs recovered) + the interlude
				// play count for the recovered wording.
				host = { kind: 'skip', text: t(n.msg, { count: n.count ?? 0 }) };
				clearSkipTimer();
				skipTimer = setTimeout(() => {
					host = null;
					skipTimer = null;
				}, SKIP_DISMISS_MS);
			} else {
				// kind 'stopped' — PERSISTENT (no auto-dismiss timer). offline vs loop-guard wording.
				clearSkipTimer();
				const text =
					n.reason === 'offline' ? t('toast.offlineNoDownloads') : t('toast.playbackStopped');
				// Retry only when the store provides a recovery action (loop-guard); offline has none.
				host = { kind: 'stopped', text, action: n.action };
			}
		});
	});

	// quick-261119-tipbind: mirror the auth store's server-side supporter claim
	// into the support store's reactive flag (the auth store imports no other
	// store — the setPlaybackProbe precedent: cross-store wiring lives here).
	// The feature gates themselves read localStorage via isSupporter(), which
	// the auth store already healed; this only keeps the sheet's store in step.
	$effect(() => {
		if (auth.supporter) support.isSupporter = true;
	});

	// quick-261122-ugcb3 (UGC lyrics B3, brief §4): the community rung of the lyric read. When the
	// playing track's upstream walk has SETTLED with no lyric (not loading, no backfill in flight,
	// no track.lrc), fetch the song's community versions once — readLyrics then serves the
	// canonical (most-pinned) one on every surface. One edge-cached GET per song per session
	// (ensure is idempotent), never for a track that has upstream lyrics. Cross-store wiring lives
	// here (the tipbind precedent) so the community store stays a leaf.
	$effect(() => {
		const c = player.current;
		if (!c?.uid || c.lrc || player.loading || player.lyricsFetching) return;
		untrack(() => void communityLyrics.ensure(c));
	});

	// --- Device-import notice host (34) ------------------------------------------------------
	// The second, much smaller store→UI channel, mirroring the player-notice host above: the store
	// emits a TranslationKey + params, this host localises it. UI-SPEC contract 3 is why it lives
	// here and not on /settings/downloads — a scan keeps running when the user navigates away, so
	// the completion toast must fire from a host that is always mounted.
	//
	// untrack() keeps settings.appLang out of this effect's dependencies (WR-04: t() reads it, and a
	// later language switch would otherwise re-run this against a stale notice), and clearing the
	// channel here is what stops a remount from re-showing a toast the user already saw.
	$effect(() => {
		const n = deviceImport.notice;
		if (!n) return;
		untrack(() => {
			toast.show(t(n.key, n.params));
			deviceImport.notice = null;
		});
	});

	// quick-260919-keys — `/` focuses THE search field, the one on /search: there is no second
	// search affordance in the app and this task does not add one. Off-route the obvious behaviour
	// is to go there first, which is what every app with this shortcut does, and `goto` + `tick`
	// is all that takes because the field is already in the route's markup. The lookup is a
	// `data-search-input` attribute rather than a new id or an exported ref — nothing else needs to
	// know about it, and an attribute changes neither layout nor focus order (so it is inert on
	// mobile, which has no keyboard to fire this in the first place).
	// The search page's own onMount focus (RHX-01) may also fire on a fresh empty visit; focusing
	// an already-focused element is a no-op, so the two cannot fight.
	async function focusSearchField() {
		if (location.pathname !== '/search') await goto('/search');
		await tick();
		document.querySelector<HTMLInputElement>('[data-search-input]')?.focus();
	}

	// quick-260926-hze — typed, received and history links in the OTHER script (/artist/周杰伦
	// with the lock on 繁體, /album/…?artist=…, /song/…) are rewritten in the address bar to the
	// locked script, so every entity URL the user sees follows the lock, not just in-app links.
	//  - RAW history.replaceState, NOT $app/navigation replaceState: SvelteKit shallow routing
	//    desyncs the router index and makes a later goto() a silent no-op (url-tab.ts and
	//    overlays.svelte.ts document this). history.state is passed through untouched.
	//  - page.url / page.params stay as navigated, so no component re-runs and nothing refetches.
	//  - replaceState fires neither popstate nor afterNavigate, so this cannot loop; it adds no
	//    history entry, so overlay depth == history depth still holds.
	//  - An overlay sentinel entry ({ gsdOverlay }) is never rewritten (T-hze-04).
	//  - A reload of the rewritten URL resolves because every resolver is script-tolerant:
	//    searchAll, Deezer, MB / Deezer ids, the resolveStub t2s rescue, and getAlbumTracklist's
	//    album-title rescue.
	//  - syncTabUrl builds from the live address bar, so a later tab switch keeps the rewrite.
	//  - afterNavigate + await only, no rAF / tick: the Browser pane's rAF is frozen.
	// 'off' makes no write at all (names.lockUrl returns the input itself).
	async function lockAddressBar(): Promise<void> {
		const target = zhLockTarget(settings.zhScript, settings.appLang);
		if (target !== 'zh-Hant' && target !== 'zh-Hans') return;
		await warmScript(target); // memoized: instant when warm, never rejects
		// Read AFTER the await so a navigation that landed meanwhile is the one locked.
		const here = location.pathname + location.search;
		const locked = names.lockUrl(here);
		if (locked === here || history.state?.gsdOverlay) return;
		try {
			history.replaceState(history.state, '', locked + location.hash);
		} catch {
			/* history unavailable / throttled — the page still works, only the bar lags */
		}
	}
	// Registered during component init (afterNavigate cannot be called from onMount).
	afterNavigate(() => void lockAddressBar());

	function onRetry() {
		// Invoke the store-provided recovery (D-05) then clear the local host so the pill leaves.
		host?.action?.();
		host = null;
	}

	// openmusic-pilot-fixes-2026-11-30 #8: while the on-screen keyboard is up, the floating
	// mini-player + tab bar step aside so the list above the keyboard gets the room.
	let kbdOpen = $state(false);
	onMount(() => watchKeyboard((open) => (kbdOpen = open)));

	onMount(() => {
		library.load();
		// quick-261213-songcache: idle-cache per-song bundles for liked/downloaded songs
		// so their menu actions + NP tabs work offline before first open.
		cacheLibraryBundles([...library.downloads, ...library.liked]);
		settings.load();
		// quick-261122-pseudo: one session_start per app boot — retention is DERIVED from the
		// pseudo_id's active days, never a separate tracking mechanism. No-op until
		// PSEUDO_ANALYTICS_LIVE; fire-and-forget.
		trackSessionStart();

		// quick-261102-libnav: data-sveltekit-preload-data="hover" only starts fetching a tab's
		// route chunk on touchstart, so the FIRST tap on Library/Search waited on a network round
		// trip before anything moved. Fetch the bottom-nav routes' code once the shell is idle.
		const preloadTabs = () => {
			for (const p of ['/', '/search', '/library']) void preloadCode(p).catch(() => {});
		};
		// Files can go while the app is closed (OS cleanup, a file manager): ask once per launch, so no tick
		// anywhere stands for a download that is no longer there.
		const whenIdle = () => {
			preloadTabs();
			void library.reconcileDownloads();
		};
		if ('requestIdleCallback' in window) requestIdleCallback(whenIdle, { timeout: 3000 });
		else setTimeout(whenIdle, 1500);

		// quick-261021-zh1 (user): backend matching ALWAYS normalizes to Simplified (zhs).
		// Warm the T2S/S2T dicts at startup so foldScript() never hits the cold-dict
		// fallback (which returns the original string and causes 周杰倫 vs 周杰伦 mismatches
		// in sameSongKey/findOfficial). Display layer (applyLock) uses the user's zhScript
		// setting separately — backend is zhs-only, display is user-choice.
		void import('$lib/services/zh-convert').then((m) => {
			m.warmT2S();
			m.warmS2T();
		});

		// quick-261020-acct: probe the account session (cookie on web, bearer on native) and,
		// when signed in, start the cross-device sync engine. Fire-and-forget: auth must never
		// block the shell, and anonymous use stays exactly as before (the engine no-ops).
		// quick-261118-xdresume: the sync engine applies a different cross-device now-playing
		// state only while idle — hand it the player's playing flag (auth never imports player).
		auth.setPlaybackProbe(() => player.playing);
		void auth.load();

		// quick-261006-i18n: fetch the active locale's dictionary chunk now (`en` is
		// already in the bundle). Fire-and-forget — t() serves the en fallback until
		// it lands, then repaints via dictSignal.
		void ensureLocale(uiLang(settings.appLang, settings.zhScript));

		// quick-260712-et3: warm the offline zh-Hans→zh-Hant s2t dict at boot when the user's
		// content target is Traditional, so display names convert synchronously on their first
		// render instead of painting Simplified and flipping to Traditional (the marquee flash).
		// No-op for non-Traditional targets — keeps the ~72 KB dict out of non-Hant paths (D-03).
		names.warm();

		// 2026-10-06: resume a retag queue left over from a previous session. Fire-and-forget —
		// the queue persists its own progress and drains in the background; a no-op when empty.
		retagQueue.resume();

		// w87: default landing-tab redirect. onMount is client-only (SSR-safe) and runs ONCE,
		// so a later manual nav back to '/' never re-triggers. Guards (all must hold):
		//  - path is EXACTLY '/' (don't hijack a deep route),
		//  - NO ?play= token present (don't break a shared deep link — the home page's own
		//    onMount still receives + plays it),
		//  - the chosen landing tab is not 'home' (else there's nothing to redirect).
		// The target is taken from the fixed LANDING_PATHS record, never the raw stored string
		// (T-w87-05 — no open-redirect). replaceState so Back doesn't bounce to '/'.
		// dawn-tv-big-screen: a TV (browser or the Android TV APK) landing on '/' goes to the
		// 10-foot /tv page instead. Same guards as w87 — exact '/', no ?play= deep link — plus a
		// sticky opt-out: "Phone layout" on /tv (or ?tv=0) keeps this TV on the phone layout.
		// ?tv=1 forces /tv on any device (testing, or a TV whose UA we do not recognise).
		const tvQuery = new URLSearchParams(location.search).get('tv');
		let tvOptedOut = false;
		try {
			if (tvQuery === '0') localStorage.setItem(TV_OPTOUT_KEY, '1');
			if (tvQuery === '1') localStorage.removeItem(TV_OPTOUT_KEY);
			tvOptedOut = localStorage.getItem(TV_OPTOUT_KEY) === '1';
		} catch {
			/* storage blocked — the query param alone decides this visit */
		}
		// quick-261207-sblink: a `?game=` deep link is a deep link like `?play=` — no TV/landing hop.
		const gameLink = parseGameLink(location.search) !== null;
		const enterTv =
			!new URLSearchParams(location.search).get('play') &&
			!gameLink &&
			shouldEnterTv({ ua: navigator.userAgent, pathname: location.pathname, optedOut: tvOptedOut, query: tvQuery });
		if (enterTv) goto('/tv', { replaceState: true });

		if (
			!enterTv &&
			location.pathname === '/' &&
			!new URLSearchParams(location.search).get('play') &&
			!gameLink &&
			settings.homeLandingTab !== 'home'
		) {
			// CR-01 defense-in-depth: only redirect when the lookup resolves to a real path.
			// goto(undefined) would resolve to the relative "undefined" → 404 with replaceState.
			const dest = LANDING_PATHS[settings.homeLandingTab];
			if (dest && dest !== '/') goto(dest, { replaceState: true });
		}

		// Single back-gesture popstate listener for the whole app (overlays back-to-close).
		const teardownOverlays = overlays.init();
		// OFFL-03: attach the online/offline listeners ONCE for the app shell so every surface
		// (and the global indicator below) reads a live online.isOnline. init() is a no-op under
		// SSR and returns a teardown that removes the window listeners on destroy.
		const teardownOnline = online.init();
		actionPipeline.init(); // quick-261214-pipe: restore + replay offline-queued actions
		// quick-260713-7pi: watch for a new service-worker build and surface a Reload prompt
		// (the .update-bar banner below). No-op on the native build / no-SW browsers.
		// Returning to an idle app applies it, unless the reload would interrupt something.
		const teardownSwUpdate = swUpdate.init(
			() =>
				player.playing ||
				downloads.activeCount > 0 ||
				retagQueue.phase === 'running' ||
				document.querySelector(':is([aria-modal="true"], dialog[open]) :is(input:not([type="checkbox"], [type="radio"]), textarea)') !== null
		);

		// quick-260919-npfix (Fix 2) — GLOBAL transport keys: Space = play/pause, left/right =
		// prev/next, on every page of the shell rather than only inside the open NowPlaying overlay
		// (where the identical listener used to live, and has been deleted from). Mounted here, in
		// onMount beside the other teardowns, for the same reason player.attach() uses raw listeners:
		// an `$effect` that calls into the player would take reactive deps on state the player then
		// writes, which is the documented self-invalidation freeze class.
		//
		// `transportAction` returns null for every key that is not ours — typing, a chord, an
		// auto-repeat, or a focused control with its own contract for that key — and the handler then
		// does NOTHING, not even preventDefault, so those keys behave exactly as before. It is gated
		// on `e.target`, never on a global "an input is focused" flag: a recorded incident has a
		// mobile dropdown disappearing because Android Chrome dropped such a flag mid-type, and the
		// event's own target cannot go stale that way.
		//
		// preventDefault ONLY on Space (it would otherwise scroll the page). The arrows are left
		// alone: nothing scrolls horizontally here, and swallowing them would be the more invasive
		// choice.
		//
		// quick-260919-keys extends the SAME listener and the SAME mapping — deliberately not a
		// second one, since two window listeners is exactly the double-fire the npfix move was
		// undoing. The two ambient facts the pure mapping cannot read off a KeyboardEvent are
		// supplied here:
		//   overlayOpen — `overlays.depth`, the ONE stack every dismissible layer registers in
		//                 (now-playing, TrackMenu, the picker sheets, the sleep timer, the metadata
		//                 editor). Not `player.expanded`: that would miss a menu opened on top.
		//   atScrollTop — `window.scrollY`. The WINDOW is the scroller on every route: `.app` /
		//                 `.content` are in normal flow, and the only `overflow-y:auto` boxes in
		//                 the codebase are overlay sheets, which `overlayOpen` already excludes.
		//                 That also covers the >=1280 three-column now-playing sheet — its columns
		//                 scroll independently, but ArrowUp only ever fires with the sheet CLOSED.
		const onTransportKey = (e: KeyboardEvent) => {
			const action = transportAction(e, describeTarget(e.target), {
				overlayOpen: overlays.depth > 0,
				atScrollTop: window.scrollY <= 0
			});
			if (!action) return;
			if (action === 'toggle') {
				e.preventDefault();
				player.toggle();
			} else if (action === 'prev') player.prev();
			else if (action === 'next') player.next();
			else if (action === 'seek-back' || action === 'seek-fwd') {
				// Same +-5s the focused `.scrubber` does, through the same single seek API — the step
				// and the arithmetic both live in transport-keys so there is one of each.
				const frac = seekTargetFraction(
					player.currentTime,
					player.duration,
					action === 'seek-fwd' ? SEEK_STEP_SECONDS : -SEEK_STEP_SECONDS
				);
				if (frac === null) return; // nothing seekable yet — leave the key entirely alone
				e.preventDefault(); // Shift+arrow would otherwise extend the document selection
				player.seekFraction(frac);
			} else if (action === 'open-now-playing') {
				// Only reachable with nothing open AND the page already at the top, so there is no
				// scroll to suppress — preventDefault is for the browser's caret-browsing mode.
				e.preventDefault();
				if (player.current) player.expand();
			} else if (action === 'close-overlay') {
				// THE SINGLE DISMISS PATH, reused rather than re-implemented: Escape is routed
				// through history.back(), which is literally the back gesture, so it lands in the
				// overlays popstate listener → closeTop() → the INNERMOST layer's own close handler.
				// That is what keeps Esc from closing now-playing out from under an open TrackMenu,
				// and what keeps history depth == stack depth (calling overlays.closeTop() directly
				// would pop the stack but leave the history entry behind, desyncing the two).
				e.preventDefault();
				history.back();
			} else if (action === 'focus-search') {
				e.preventDefault(); // Firefox quick-find would otherwise open on `/`
				focusSearchField();
			}
		};
		window.addEventListener('keydown', onTransportKey);

		// Hector 2026-11-22 — Space ALWAYS means play/pause, so the shell must also swallow the
		// Space KEYUP on any target the mapping claims. A focused <button>/checkbox activates on
		// keyup (not keydown): without this, one Space on a focused control would toggle playback
		// on keydown AND natively click that control on keyup — a double action whose visible
		// result depended on which control held focus (the exact inconsistency being fixed).
		// Capture phase + preventDefault cancels the native activation before it dispatches a
		// click; text-entry targets return null from the mapping and keep their keyup untouched.
		const onSpaceKeyUp = (e: KeyboardEvent) => {
			if (e.key !== ' ' && e.code !== 'Space') return;
			if (transportAction(e, describeTarget(e.target)) !== 'toggle') return;
			e.preventDefault();
			e.stopPropagation();
		};
		window.addEventListener('keyup', onSpaceKeyUp, true);

		// quick-260926-hze: cover the cold-load 'enter' case whatever the relative timing of the
		// initial afterNavigate callback and settings.load(); idempotent (a second call finds
		// locked === here and writes nothing).
		void lockAddressBar();

		return () => {
			teardownOverlays();
			teardownOnline();
			teardownSwUpdate();
			window.removeEventListener('keydown', onTransportKey);
			window.removeEventListener('keyup', onSpaceKeyUp, true);
		};
	});

	// Store a translation KEY per tab (not the literal) so the nav re-renders when appLang changes.
	//
	// quick-260919-et3 follow-up: `desktopOnly` marks a destination that belongs on the DESKTOP
	// RAIL but not on the phone's bottom bar. It exists because D-2 made the rail and the bottom
	// bar the SAME <nav> — that is the property worth keeping (one navigation definition, keyboard
	// and screen-reader parity for free), so "add Settings to the rail" has to be expressed as a
	// per-item visibility flag rather than a second nav. The mobile bar therefore still renders
	// exactly three tabs: the fourth is display:none below 1024px, which keeps it out of the
	// layout, out of the tab order and out of the accessibility tree — the same mechanism
	// <ShelfChevrons /> already uses. Settings stays reachable on mobile via the home-header gear,
	// which is unchanged; the rail has no header, which is why it needs this.
	// Reuses the existing `home.settings` string (that gear's aria-label) — no new i18n key.
	//
	// quick-260919-oc6: `mobileOnly` is the mirror flag, and it exists because the rail spreads the
	// Library's six tabs into six destinations. At desktop the generic "Library" entry is
	// REPLACED by them, not joined by them: keeping both would light two entries on every library
	// URL and offer the same destination twice. Reverting is deleting one flag.
	// The six hrefs ride the EXISTING `?tab=` mechanism the library page already reads/writes
	// (pickTab/tabHref, `openmusic:library:tab`) — no new nav state, and all six labels are
	// existing TranslationKeys, so no i18n edits.
	// quick-260927-2cy: the sixth is Your Radio (`?tab=radio`, label `settings.homeSectionRadio`,
	// the home shelf's own title). It is a real library tab rather than a /radio link so it lights
	// through the same navActive/LIBRARY_TAB_SET rule as the other five.
	// Liked's href carries an explicit `?tab=liked` even though D-5 strips that param from the
	// canonical URL: a plain `/library` means "whatever tab was stored" (that is what the mobile
	// Library tab and the home links mean), which cannot express "Liked" when the stored tab is
	// History. The page's own URL write reconciles it back to `/library` on arrival.
	// quick-260920-m0l: a tab/rail tap while an overlay is open navigates AND closes the overlay.
	// This is the ceiling the comment on the <nav> below used to describe: the rail stayed
	// clickable under the open now-playing sheet, so you navigated UNDERNEATH it and the sheet
	// never collapsed.
	//
	// The "own look" that comment asked for is `overlays.navigateAway`, which already exists and
	// is what NowPlaying.openArtistName and TrackMenu.gotoArtist use. Do NOT hand-roll
	// `player.collapse(); goto(...)`: that order closes the sheet first, and SvelteKit then
	// resolves goto() as a SILENT NO-OP because the overlay's raw Back entry is no longer the
	// current one (traced in the `page-switch-lag-tap-dead` debug note). navigateAway runs goto()
	// FIRST with the overlays still open, suppresses the history.back() that each unmounting
	// host's cleanup would fire, and only then closes what is left — and `nowplaying`'s close
	// handler IS player.collapse(), so the collapse comes free.
	//
	// Gated on `overlays.depth`, not `player.expanded`, for the same reason the keyboard block
	// above gives: `expanded` misses a menu opened on top of the sheet. At depth 0 we do nothing
	// and let the plain <a> navigate, so the ordinary path keeps native anchor behaviour
	// (prefetch, middle-click, cmd-click) and pays no JS.
	function onTabClick(e: MouseEvent, href: string) {
		// quick-261116-srchfocus / quick-261116-libcycle — a RE-TAP of the current page's
		// own nav entry does something useful instead of a same-route navigation:
		// Search focuses the search field, Library cycles to the next library tab. The
		// decision is pure and node-tested (navRetapAction in library-tabs.ts); it only
		// fires for a plain click with no overlay open — while an overlay IS open the
		// navigateAway path below keeps owning the tap, because focusing a field under
		// the sheet (or cycling a tab nobody can see) would both be wrong.
		const retap = navRetapAction(e, page.url, href, overlays.depth);
		if (retap === 'search') {
			e.preventDefault();
			// Synchronous inside the tap's own click handler, deliberately NOT the
			// goto+tick shape of focusSearchField() above: iOS Safari only raises the
			// keyboard for a focus() called within the user-gesture call stack, and a
			// re-tap has the field already mounted, so the direct query suffices. The
			// [data-search-input] hook is the same one quick-260919-keys established
			// for the `/` shortcut. Focusing an already-focused field is a no-op, so
			// a re-tap while typing never blurs, clears or scrolls anything.
			document.querySelector<HTMLInputElement>('[data-search-input]')?.focus();
			return;
		}
		if (retap === 'library') {
			e.preventDefault();
			// The layout cannot advance the tab itself: the page's setTab also persists
			// the stored tab, clears a ?playlist pin and writes the URL, and the wrap
			// back to 'liked' has no URL spelling that means "switch" (a plain /library
			// reads as "keep the stored tab"). Signal the page; it setTabs to the next.
			navSignals.cycleLibraryTab();
			return;
		}
		// The rule itself is pure and lives in library-tabs.ts next to navActive, so the
		// modified-click and depth-0 carve-outs are node-tested rather than asserted here.
		if (!shouldInterceptNavClick(e, overlays.depth)) return;
		e.preventDefault();
		overlays.navigateAway(() => goto(href));
	}

	const tabs: {
		href: string;
		labelKey: TranslationKey;
		icon: Component;
		desktopOnly?: boolean;
		mobileOnly?: boolean;
	}[] = [
		{ href: '/', labelKey: 'nav.home', icon: House },
		{ href: '/search', labelKey: 'nav.search', icon: Search },
		{ href: '/library', labelKey: 'nav.library', icon: Library, mobileOnly: true },
		{ href: '/library?tab=liked', labelKey: 'library.liked', icon: Heart, desktopOnly: true },
		{ href: '/library?tab=playlists', labelKey: 'library.playlists', icon: ListMusic, desktopOnly: true },
		{ href: '/library?tab=downloads', labelKey: 'library.downloads', icon: Download, desktopOnly: true },
		{ href: '/library?tab=fav-artists', labelKey: 'library.favArtists', icon: Users, desktopOnly: true },
		{ href: '/library?tab=history', labelKey: 'history.heading', icon: Clock, desktopOnly: true },
		{ href: '/library?tab=radio', labelKey: 'settings.homeSectionRadio', icon: Radio, desktopOnly: true },
		// quick-261122-books: the seventh library tab, last — same navActive/LIBRARY_TAB_SET rule.
		{ href: '/library?tab=books', labelKey: 'library.books', icon: BookHeadphones, desktopOnly: true },
		{ href: '/settings', labelKey: 'home.settings', icon: Settings, desktopOnly: true }
	];

</script>

<div class="app" class:kbd-open={kbdOpen}>
	<!-- OFFL-03 / D-09: global offline indicator — a thin unobtrusive banner shown whenever the
	     app is offline (driven by the online store). Purely ADDITIVE to the shell; it never forces
	     a navigation or redirect (D-09 — the user is never yanked between tabs). "Don't bloat" (D-10). -->
	{#if !online.isOnline}
		<div class="offline-bar" role="status" aria-live="polite">{t('offline.indicator')}</div>
	{/if}

	<!-- quick-260713-7pi: PWA update prompt. Shown when a new service-worker build is waiting;
	     tapping Reload activates it (SKIP_WAITING) and reloads once. In-flow top banner (mirrors
	     .offline-bar) so it never overlaps the nowbar/tabbar. -->
	{#if swUpdate.updateReady}
		<div class="update-bar" role="status" aria-live="polite">
			<span class="update-msg">{t('update.available')}</span>
			<button type="button" class="update-btn btn-primary" aria-label={t('update.reload')} title={t('update.reload')} onclick={() => swUpdate.applyUpdate()} use:tapBounce>
				<RefreshCw size={16} />
			</button>
			<button type="button" class="update-close" aria-label={t('menu.close')} title={t('menu.close')} onclick={() => swUpdate.dismiss()} use:tapBounce>
				<X size={16} />
			</button>
		</div>
	{/if}

	<!-- quick-261022-spring: rubber-band overscroll lives on the content (not .app) so the
	     fixed nowbar/tabbar never shift — only the scrolled page stretches. -->
	<!-- quick-261116-carmode: while Car Mode owns the viewport the page is ABSENT via
	     display:none — the same "absence, not paint order" mechanism as the nav's
	     np-open gate below, but WITHOUT unmounting: the page component (and its scroll
	     position / shelf state) survives the mode, so exiting Car Mode lands exactly
	     where the user left the app. -->
	<main class="content" class:car-off={carMode.active} use:rubberOverscroll>
		{@render children()}
	</main>

	<!-- Never-stop feedback toast host: skip toasts auto-dismiss + batch; the loop-guard/offline
	     notice is sticky, and the loop-guard variant carries a Retry button (D-04/D-05). Sits above
	     the nowbar (z:20) and tabbar (z:21). -->
	{#if host}
		<div
			class="notice-toast toast-accent"
			class:sticky={host.kind === 'stopped'}
			{@attach overSheets()}
			transition:fly={{ y: -20, duration: 180 }}
		>
			<span class="msg">{host.text}</span>
			{#if host.kind === 'stopped' && host.action}
				<button type="button" class="retry btn-primary" aria-label={t('toast.retry')} title={t('toast.retry')} onclick={onRetry} use:tapBounce><RefreshCw size={14} /></button>
			{/if}
		</div>
	{/if}

	{#if !player.expanded && !carMode.active}
		<Nowbar />
	{/if}

	{#if player.expanded && !carMode.active && lazy.nowPlaying}
		{@const NowPlaying = lazy.nowPlaying}
		<NowPlaying />
	{/if}

	<!-- openmusic-download-centre: the monitor is MOUNTED ONLY while the conductor has active (or
	     uncleared failed) jobs — idle costs zero chrome. It docks on the Nowbar's top edge, on the
	     tab bar's edge when nothing is loaded, and rides the viewport top while NowPlaying covers
	     the Nowbar. The centre sheet is mounted once, ungated (the SleepTimerSheet idiom). -->
	{#if downloads.visible && !carMode.active}
		<DownloadMonitor placement={player.expanded ? 'top' : player.current ? 'nowbar' : 'tabbar'} />
	{/if}
	{#if lazy.downloadCentre}
		{@const DownloadCentre = lazy.downloadCentre}
		<DownloadCentre />
	{/if}
	{#if lazy.removeDownload}
		{@const RemoveDownloadSheet = lazy.removeDownload}
		<RemoveDownloadSheet />
	{/if}
	{#if lazy.downloadPicker}
		{@const DownloadPickerSheet = lazy.downloadPicker}
		<DownloadPickerSheet />
	{/if}
	{#if !carMode.active}<ActionPipelineBar />{/if}

	<!-- quick-261116-carmode: the Car Mode panel — a fixed full-viewport takeover
	     (z 60, above the shell; the toast host at z 90 still renders above it so the
	     double-tap dive's genre toast stays visible). Mounted only while active. -->
	{#if carMode.active && lazy.carMode}
		{@const CarMode = lazy.carMode}
		<CarMode />
	{/if}

	<!-- Sleep-timer sheet: mounted ONCE, UNGATED — reachable from the nowbar (collapsed) AND the
	     expanded now-playing. Driven by the shared sleepTimer.sheetOpen flag (TIMER-01). -->
	{#if lazy.sleepTimer}
		{@const SleepTimerSheet = lazy.sleepTimer}
		<SleepTimerSheet />
	{/if}

	<!-- quick-261122-voice: the AI voice sheet is mounted once, driven by voice.open. The button
	     itself is DOCKED in the tab bar below (openmusic-pilot-fixes-2026-11-30 #2): a floating
	     button over the page covered row kebabs, result rows and the text-size slider. -->
	{#if lazy.voice}
		{@const VoiceSheet = lazy.voice}
		<VoiceSheet />
	{/if}

	<!-- Donor wall (2026-10-14 donor-wall-ui): mounted ONCE, UNGATED — opened from the
	     album "Download all" gate and the Settings support card via support.sheetOpen. -->
	{#if lazy.supporter}
		{@const SupporterSheet = lazy.supporter}
		<SupporterSheet />
	{/if}

	<!-- quick-261122-sharefeed ("feed it to their mouth"): mounted ONCE, UNGATED — the track ⋮
	     menu's Share opens it via promoShare.open(track) after the menu closes. -->
	{#if lazy.promoShare}
		{@const PromoShareSheet = lazy.promoShare}
		<PromoShareSheet />
	{/if}

	<!-- Single global toast host (D-15): mounted ONCE here so every page shares it. Pages call
	     toast.show(msg); this is the only place the message is rendered. -->
	{#if lazy.glossary}
		{@const GlossarySheet = lazy.glossary}
		<GlossarySheet />
	{/if}
	<ToastHost />

	<!-- quick-260919-npfix (Fix 1) — the nav is GATED on the overlay, not merely painted under it.
	     Reported as "tabbar is still visible when now playing page opens", and that is literally what
	     it was: *while it opens*. `.np` is `fixed; inset:0; z-index:50` against the nav's `z-index:21`,
	     so once the overlay is at rest it already covers the bottom bar AND the >=1024px rail
	     completely (measured: elementFromPoint(44,450) with the sheet open is inside `.np`). What was
	     NOT covered is the 320ms `transition:fly={{y:600}}` mount — Svelte's `fly` animates opacity
	     0->1 as well as the offset, so for the whole open animation the overlay is BOTH translated
	     down and semi-transparent and the nav shows straight through it (captured at t=90ms: the
	     rail's Home/Search/Library/Settings column is fully legible beside the rising sheet).
	     That is why the two obvious "fixes" are both wrong here and are deliberately NOT applied:
	     bumping z-index changes nothing (50 already beats 21), and forcing the sheet to `full` changes
	     nothing either (the snap machine is healthy — `closed` is the correct landing state for a
	     Nowbar tap, and `.np` is full-viewport in every sheet state). Occlusion cannot fix a window in
	     which the occluder is transparent; only absence can. YouTube Music's keep-the-rail desktop
	     layout is a legitimate design, but the user is reporting the leak as a bug and wants the
	     overlay to own the viewport, so honour that — on BOTH layouts, since the bottom bar leaks
	     through the same translucent window at 375px.
	     Same `{#if !player.expanded}` idiom as <Nowbar /> six lines up, so open/close symmetry is
	     already the established behaviour here; it also drops the nav out of the tab order and the
	     accessibility tree while NowPlaying's focusTrap is active, which is what a modal overlay
	     wants anyway.

	     quick-260919-oc6 — every sentence above still holds and the MECHANISM is still absence, not
	     paint order: the reproduced failure was a TRANSPARENT occluder, so z-index/opacity fixes
	     cannot work. `display: none` IS absence — no box is generated, nothing paints, the nav is
	     out of the tab order and out of the accessibility tree, exactly what the `{#if}` achieved
	     and exactly what focusTrap wants. The only difference is that a CLASS can be opted back to
	     `display: flex` inside the one `@media (min-width: 1024px)` block, which keeps CSS the
	     single source of truth for the breakpoint (the `.tab.desktop-only` / <ShelfChevrons />
	     convention) and needs no matchMedia in JS.
	     So at desktop the rail STAYS mounted while `.np` is open, and `.np` is inset past it
	     (`left: var(--rail-w)` in NowPlaying.svelte) — the two never overlap and the z ladder
	     (nowbar 20 / rail 21 / .np 50 / toast 90) is unchanged. On mobile the bar is absent for the
	     whole fly-in, exactly as npfix made it.
	     quick-260920-m0l: a rail click while NowPlaying is open used to navigate UNDERNEATH the
	     open sheet without collapsing it. Fixed — `onTabClick` routes the click through
	     `overlays.navigateAway`, which navigates first and then closes every open overlay
	     (nowplaying's close handler is player.collapse()). See the note on that function for why
	     the ordering is not negotiable. The sheet's focusTrap still keeps keyboard focus inside
	     `.np`, so the rail remains pointer-reachable only. -->
	<nav class="tabbar" class:np-open={player.expanded} class:car-off={carMode.active}>
		{#each tabs as tab (tab.href)}
			{@const Icon = tab.icon}
			<!-- Exact match, plus a subpath match so the rail's Settings tab stays lit on
			     /settings/general etc. Provably inert for the three mobile tabs: '/' can never
			     match '//', and /search and /library have no child routes.
			     quick-260919-oc6: that expression is now `navActive` and is unchanged for every
			     TAB-LESS href — library-tabs.test.ts pins it case by case, which is what makes
			     "the mobile bar is untouched" checkable rather than asserted. For the six
			     `?tab=` rail hrefs (quick-260927-2cy added radio) it ALSO compares the tab, via the same pickTab allowlist the
			     library page validates with and the same 'liked' default D-5 omits from the URL,
			     so exactly one library entry is lit — never zero (canonical /library), never two
			     (a tampered ?tab= falls back to the default). -->
			{@const active = navActive(page.url, tab.href)}
			<!-- quick-260611-fr9: active route's tab icon is FILLED, others OUTLINE. Lucide is
			     outline-only, so we use the established `fill` prop idiom (cf. NowPlaying Heart).
			     stroke-width is nudged down on the active (filled) glyph so it doesn't read heavy. -->
			<!-- quick-260919-et3 (D-4): aria-current marks the active destination for assistive tech.
			     One attribute, no new strings, no visual change — and it improves the announcement on
			     mobile too, which is why it is the one delta this task makes outside a media query. -->
			<!-- Workstream H batch 2 (Hector 2026-11-23 22:08, Dawn-Design §8): the tab's
			     ICON carries the label — the visible word is gone; the name survives as
			     aria-label + title (the batch-1 Song Beat pattern). Icon-only tabs are
			     pinned by nav-icon-labels.test.ts. -->
			<a
				class="tab"
				class:active
				class:desktop-only={tab.desktopOnly}
				class:mobile-only={tab.mobileOnly}
				href={tab.href}
				aria-label={t(tab.labelKey)}
				title={t(tab.labelKey)}
				aria-current={active ? 'page' : undefined}
				onclick={(e) => onTabClick(e, tab.href)}
				use:tapBounce
			>
				<span class="ic"><Icon size={20} fill={active ? 'currentColor' : 'none'} strokeWidth={active ? 1.5 : 2} /></span>
			</a>
		{/each}
		<!-- openmusic-pilot-fixes-2026-11-30 #2: the AI voice button lives IN the nav (default ON,
		     still on every tab, still the biggest target in the bar) instead of floating over the
		     page, so it can never sit on top of another control. The nav is already absent under
		     NowPlaying, Car Mode and an open keyboard, which is exactly when the button hid before. -->
		{#if settings.showVoiceButton}
			<VoiceButton />
		{/if}
	</nav>
	<!-- audio element lives in the ROOT layout (persists across navigation) -->
</div>

<style>
	.app {
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		/* background: radial-gradient(120% 55% at 50% 0%, #1a1326 0%, var(--color-bg) 55%); */
		padding-bottom: calc(var(--nowbar-h) + var(--tabbar-h));
		/* Horizontal-overflow backstop. A page-internal widget that grows wider than the
		   viewport (flex child without min-width:0, abs-positioned overflow, etc.) was
		   making /search bidirectionally scrollable on narrow mobile widths. `overflow-x:
		   clip` blocks horizontal scroll on the shell without affecting fixed/sticky
		   descendants (unlike `hidden`, which would create a containing block for them
		   and break the docked .nowbar). */
		overflow-x: clip;
	}
	.content {
		flex: 1;
		max-width: 720px;
		width: 100%;
		margin: 0 auto;
		padding: 0 16px;
	}
	/* quick-261116-carmode: Car Mode absence for the page + the nav (both layouts —
	   the desktop rail is the same <nav> and Car Mode is a no-chrome surface). */
	.content.car-off {
		display: none;
	}
	.tabbar.car-off {
		display: none;
	}
	.tabbar {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		height: var(--tabbar-h);
		display: flex;
		justify-content: space-around;
		align-items: center;
		background: var(--color-bg);
		border-top: 1px solid var(--color-border);
		z-index: 21;
		/* openmusic-pilot-fixes #1: 4px block padding leaves each tab a 48px-tall box (was 8px →
		   40px tabs, under the Android touch floor). */
		padding: 4px 8px;
	}
	/* quick-260919-oc6 — the npfix gate, as a class instead of an `{#if}`. Identical effect below
	   1024px: display:none generates no box, paints nothing, and removes the nav from the tab
	   order and the accessibility tree for the whole translucent fly-in. Switched back on in the
	   desktop block, where the rail must survive an open NowPlaying. */
	.tabbar.np-open { display: none; }
	.tab {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		align-self: stretch;
		min-height: var(--tap-min);
		gap: 2px;
		font-size: 0.6875rem; /* quick-261103-pga: was 0.625rem (10px) — too small for Indic/CJK labels */
		color: var(--color-text-muted);
		transition: color 0.15s ease;
	}
	.tab .ic { display: grid; place-items: center; }
	.tab.active { color: var(--color-text); }
	/* quick-260919-et3 follow-up — THE ONE RULE THIS TASK PUTS OUTSIDE THE DESKTOP MEDIA QUERY,
	   and the rule that makes the fourth tab free on mobile: display:none means Settings is not
	   rendered as a box, not focusable and not in the accessibility tree below 1024px, so the
	   bottom bar is still the same three tabs it has always been. It is switched back on in the
	   desktop block, which keeps CSS the single source of truth for the breakpoint — same
	   mechanism as <ShelfChevrons />. It cannot affect any existing tab: nothing else carries
	   the class. */
	.tab.desktop-only { display: none; }

	/* OFFL-03 global offline indicator: a thin, unobtrusive top banner. Sits in normal flow
	   above the page content (no fixed positioning — keeps it simple, never overlaps the nowbar
	   or tabbar). Muted/dark so it reads as a status hint, not an error. */
	.offline-bar {
		text-align: center;
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-text-muted);
		background: var(--color-surface-2);
		border-bottom: 1px solid var(--color-border);
		padding: calc(env(safe-area-inset-top, 0px) + 6px) 12px 6px;
	}

	/* quick-260713-7pi: PWA update banner — same in-flow top-banner idiom as .offline-bar, but
	   actionable (a Reload button). Accent-tinted so it reads as an offer, not an error. */
	.update-bar {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 12px;
		flex-wrap: wrap;
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-text);
		background: var(--color-surface-2);
		border-bottom: 1px solid var(--color-border);
		padding: calc(env(safe-area-inset-top, 0px) + 6px) 12px 6px;
	}
	.update-msg { min-width: 0; }
	.update-close { flex: none; display: grid; place-items: center; width: 44px; height: 36px; padding: 0; border: none; border-radius: 999px; background: none; color: inherit; cursor: pointer; }
	.update-btn {
		flex: none;
		border-radius: 999px;
		padding: 4px 14px;
		font-size: 0.75rem;
		font-weight: 700;
		cursor: pointer;
	}

	/* Never-stop feedback pill. Mirrors the +page.svelte .toast shape (fixed top, pill, dark
	   backdrop) but layout-level + z above the nowbar (z:20) / tabbar (z:21). The sticky variant
	   uses a row so the message and Retry button sit side by side; it wraps on narrow widths. */
	/* fast 2026-10-04: centred via left/right + auto margins, NOT `left:50%; translateX(-50%)` —
	   that capped the shrink-to-fit width at 50vw, so a long skip message wrapped to ~6 lines and the
	   999px radius turned it into a circle with text spilling past the curve. Rounded rect, not pill:
	   one line still reads as a pill, multi-line stays a clean card. */
	.notice-toast {
		position: fixed;
		left: 12px;
		right: 12px;
		margin-inline: auto;
		width: fit-content;
		top: calc(env(safe-area-inset-top, 0px) + 14px);
		z-index: 90;
		max-width: min(92vw, 520px);
		display: flex;
		align-items: center;
		gap: 12px;
		background: #000;
		color: #fff;
		padding: 10px 16px;
		border-radius: 18px;
		font-size: 0.8125rem;
		box-shadow: var(--shadow-lg);
	}
	.notice-toast.sticky {
		flex-wrap: wrap;
		justify-content: center;
		text-align: center;
	}
	.notice-toast .msg {
		min-width: 0;
	}
	.notice-toast .retry {
		flex: none;
		border-radius: 999px;
		padding: 5px 14px;
		font-size: 0.8125rem;
		font-weight: 600;
		cursor: pointer;
	}

	/* ---- quick-260919-et3: the DESKTOP layout ------------------------------------------------
	   Everything desktop lives inside this one media block and NOTHING above it was modified, so
	   the mobile cascade is provably untouched — the only mobile-visible delta in this whole task
	   is the additive `aria-current` attribute on the active tab.

	   D-5 — `.content` is 1920px at >=1024, not unlimited. Every laptop (1440/1512/1728) therefore
	   fills edge to edge, which is the ask, while a 3440px ultrawide does not stretch a CompactRow
	   to 3400px (that reads as broken, not generous).
	   ponytail: hard cap. Revisit only if someone actually runs this on an ultrawide. */
	/* openmusic-pilot-fixes #8: keyboard up (phone / tablet layouts only — the desktop rail is not
	   floating chrome): no mini-player, no tab bar, no space reserved for them. */
	@media (max-width: 1023.98px) {
		.app.kbd-open { padding-bottom: 0; }
		.app.kbd-open > .tabbar,
		.app.kbd-open > :global(.nowbar) { display: none; }
	}
	@media (min-width: 1024px) {
		.content {
			max-width: 1920px;
			padding: 0 24px;
		}

		/* D-2 — the rail IS the bottom tab bar. Same `<nav>`, same `<a>` children, same `tabs`
		   array above (still the only navigation definition in the codebase): a second nav
		   component would be a second source of truth, and the cheapest way to guarantee there
		   isn't one is to not create a second DOM node. Keyboard and screen-reader parity is
		   therefore structural, not something we had to re-implement — it is literally the same
		   navigation landmark with the same anchors in the same order.
		   D-9 — no transition between the two layouts: this is a viewport-size restyle, not a
		   state change, so there is no animation for `prefers-reduced-motion` to gate. */
		.app {
			/* The bar no longer occupies bottom space; the rail occupies left space. Only the
			   nowbar remains docked at the bottom. */
			padding-inline-start: var(--rail-w);
			padding-bottom: var(--nowbar-h);
		}
		.tabbar {
			top: 0;
			bottom: 0;
			/* quick-261102-wl9: logical, so an RTL app docks the rail on the right edge. */
			inset-inline-end: auto;
			/* quick-260919-et3 — MUST cancel the mobile `height: var(--tabbar-h)`. With top, bottom AND
			   height all set on a fixed element the box is over-constrained and `height` wins, so the
			   rail resolved to a 56px stub: the tabs still PAINTED (overflow is visible) but the
			   background and the border-right divider covered only the top 56px, and the nav's own box
			   stopped above two of its three tabs. `auto` lets top/bottom drive the full height. */
			height: auto;
			width: var(--rail-w);
			flex-direction: column;
			justify-content: flex-start;
			gap: 4px;
			border-top: none;
			border-inline-end: 1px solid var(--color-border);
			/* Re-stated deliberately: the mobile rule's env(safe-area-inset-bottom) is meaningless
			   on a full-height rail (there is no home indicator along the left edge). */
			padding: 16px 8px 8px;
		}
		.tab.desktop-only {
			display: flex;
		}
		/* quick-260919-oc6 — the mirror of the rule above, and the only place the flag does
		   anything: at desktop the generic Library entry steps aside for the six `?tab=` entries
		   that replace it (quick-260927-2cy: radio is the sixth). Nothing is added to the mobile
		   cascade for this. */
		.tab.mobile-only {
			display: none;
		}
		/* quick-260919-oc6 — the rail STAYS while NowPlaying is open (the sheet insets past it,
		   `left: var(--rail-w)` in NowPlaying.svelte), so the desktop's only navigation does not
		   vanish the moment a song opens. Cancels the mobile `.tabbar.np-open { display: none }`. */
		.tabbar.np-open {
			display: flex;
		}
		.tab {
			/* flex:1 MUST be cancelled here or the tabs stretch to fill 100dvh. */
			flex: none;
			width: 100%;
			text-align: center;
			font-size: 0.6875rem;
			gap: 4px;
			padding: 10px 0;
			border-radius: 10px;
		}
	}

	/* Pointer devices only — an iPad in landscape is >=1024px and would otherwise latch a sticky
	   hover on the last-tapped tab. House style is a separate `@media (hover: hover)` block. */
	@media (min-width: 1024px) and (hover: hover) {
		.tab:hover {
			color: var(--color-text);
			background: var(--color-surface-2);
		}
	}
</style>
