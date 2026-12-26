<script module lang="ts">
	// quick-261121-beat: module-scope run park (the trCache precedent in NpLyrics) —
	// switching tabs unmounts this pane, so a live run is parked here keyed by
	// song|difficulty|challenge and restored on return (brief §3.1: leaving the tab
	// parks the run; the clock follows the song and state re-derives from note states).
	import { names } from '$lib/stores/names.svelte';
	import type { Run as BeatRun } from '$lib/services/songbeat';
	const runPark = new Map<string, { run: BeatRun; endState: 'complete' | 'failed' | null }>();
</script>

<script lang="ts">
	import { untrack, onDestroy } from 'svelte';
	import { player } from '$lib/stores/player.svelte';
	import { t, type TranslationKey } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';
	// quick-261122-npfix: Song Beat scroll LOCK — auto-pin on round start, a visible top-corner
	// toggle as its face + manual override (rules: services/songbeat-scroll-lock.ts).
	import { Lock, LockOpen, Crosshair, Volume2, Swords, Square, Circle, Columns4, WholeWord, HeartPulse, CloudRain, Spline, RotateCcw, Headphones, MicVocal, AudioWaveform, Grid2x2, CircleDot, ScanLine, Drum, Piano, Move, SlidersHorizontal, PanelLeftClose, PanelLeftOpen, Maximize, Minimize, SkipForward } from '@lucide/svelte';
	import { pinScroll } from '$lib/actions/pinScroll';
	import { nextScrollLock } from '$lib/services/songbeat-scroll-lock';
	// quick-261223-fullscreen: two-layer fullscreen (immersive CSS + native API).
	import { SongBeatFullscreen } from '$lib/services/songbeat-fullscreen';
	// quick-261223-goat: tap calibration + resume countdown (pure logic).
	import { calibrationFromTaps, RESUME_COUNTDOWN, RESUME_STEP_MS } from '$lib/services/songbeat-calibration';
	import { readLyrics } from '$lib/stores/lyric-pins.svelte';
	import { parseLyrics } from '$lib/stores/lyric-script.svelte';
	import { getTunedLyricOffset } from '$lib/stores/lyric-offset.svelte';
	import { reorderPairs, splitParenLines, shiftLyricLines, type LyricLine } from '$lib/services/lrc';
	import { lyricInterludes } from '$lib/services/lyrics-editor';
	import InterludeRing from '$lib/components/InterludeRing.svelte';
	import GlossaryChip from '$lib/components/GlossaryChip.svelte';
	import { commentThreadKey } from '$lib/services/comments';
	import {
		generateChart,
		createRun,
		spliceRunChart,
		visibleNotes,
		generateCharChart,
		charChartToNoteChart,
		visibleChars,
		charChartCacheKey,
		stripStateAt,
		serializeCharChart,
		parseCharChart,
		tapDown,
		tapUp,
		advanceRun,
		seekRun,
		lanePad,
		bestKey,
		parseBest,
		bestEligible,
		chartCacheKey,
		serializeChart,
		parseChart,
		parseSongBeatSettings,
		serializeSongBeatSettings,
		SONGBEAT_SETTINGS_KEY,
		APPROACH_OPTIONS,
		type Chart,
		type CharChart,
		type Run,
		type RunStats,
		type BestRecord,
		type Difficulty,
		type Judgment
	} from '$lib/services/songbeat';
	import {
		padOrder,
		velocityFromPosition,
		nextPluckStep,
		INTENSITY_SCALES,
		parseTapAlongSettings,
		serializeTapAlongSettings,
		type PadId,
		type TapAlongSettings
	} from '$lib/services/tapalong';
	import { playPadSound, unlockSynth, setSynthVolume } from '$lib/util/tap-synth';
	// Workstream F: skin registry + renderers (brief §2.2) — the selector below is
	// registry-driven; each skin is a stateless component under SongBeat*Skin.svelte.
	import { SONGBEAT_SKINS, skinDef } from '$lib/services/songbeat-skins';
	import SongBeatSquareSkin from '$lib/components/SongBeatSquareSkin.svelte';
	import SongBeatRoundSkin from '$lib/components/SongBeatRoundSkin.svelte';
	import SongBeatHighwaySkin from '$lib/components/SongBeatHighwaySkin.svelte';
	import SongBeatCharCatchSkin from '$lib/components/SongBeatCharCatchSkin.svelte';
	import SongBeatPulseSkin from '$lib/components/SongBeatPulseSkin.svelte';
	import SongBeatRainSkin from '$lib/components/SongBeatRainSkin.svelte';
	// quick-261130-drag: Skin 7 — Trace (Drag/Trace action): pitch contour → track, corridor judging.
	import SongBeatTraceSkin from '$lib/components/SongBeatTraceSkin.svelte';
	import {
		buildTraceChart,
		advanceTrace,
		traceDown,
		traceUp,
		seekTrace,
		visibleTrace,
		traceSegments,
		estimatedContour,
		halfWidthFor,
		TRACE_HALF_WIDTH,
		type PitchPoint
	} from '$lib/services/songbeat-trace';
	import { kick, snare, pluck, shaker } from '$lib/util/haptics';
	import { feelWeight } from '$lib/services/songbeat-feel'; // quick-261223-feel: one 打擊感 stack
	// quick-261130-audiogen: the game grows out of the music — analysis is precomputed per
	// track BEFORE the run starts (never mid-run), then feeds the same generateChart.
	import { analysisUrls, loadFeatures, PARTIAL_HEAD_SEC } from '$lib/services/songbeat-audio-source';
	import { sectionAt, contourOf, type AudioFeatures } from '$lib/services/songbeat-audio';
	// quick-261130-modes: GAME MODES — one engine, many modes. A mode is a layout + renderer
	// over the SAME core chart (services/songbeat-modes.ts); judgment stays the core's.
	import {
		GAME_MODES,
		GAME_MODE_KEY,
		parseGameMode,
		modeBestHash,
		judgeChart,
		circleLayout,
		scanLayout,
		scanAccepts,
		isLaneMode,
		laneModeLayout,
		laneTarget,
		laneKeyLabels,
		keyLane,
		padButtonLane,
		modeRunStats,
		taikoNorma,
		type GameModeId
	} from '$lib/services/songbeat-modes';
	import SongBeatCircleMode from '$lib/components/SongBeatCircleMode.svelte';
	import SongBeatScanMode from '$lib/components/SongBeatScanMode.svelte';
	// openmusic-songbeat-game-modes-batch2: the lane family (Taiko / Lane / Arrow) — one shared
	// lane layout (laneModeLayout) + the laneTarget seam; judgment stays the core's.
	import SongBeatTaikoMode from '$lib/components/SongBeatTaikoMode.svelte';
	import SongBeatLaneMode from '$lib/components/SongBeatLaneMode.svelte';
	import SongBeatArrowMode from '$lib/components/SongBeatArrowMode.svelte';

	// The pane's only parent seam: the results card's "back to lyrics" (the tab itself
	// is NowPlaying state). Everything else the game reads straight from the stores.
	// quick-261130-sbpin: onLockChange — the sheet pins itself FULL while the game is locked.
	let { onExit, onLockChange, canHideUpNext = false, onUpNextHiddenChange }: { onExit?: () => void; onLockChange?: (locked: boolean) => void; canHideUpNext?: boolean; onUpNextHiddenChange?: (hidden: boolean) => void } = $props();

	// ---- persisted settings (§7: game keys under SONGBEAT_SETTINGS_KEY; instrument
	// volume/intensity are Tap-Along's keys — read/written here, never duplicated) ----
	function lsGet(key: string): string | null {
		try {
			return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
		} catch {
			return null;
		}
	}
	function lsSet(key: string, value: string): void {
		try {
			typeof localStorage !== 'undefined' && localStorage.setItem(key, value);
		} catch {
			/* private mode — settings just don't persist */
		}
	}

	let beat = $state(parseSongBeatSettings(lsGet(SONGBEAT_SETTINGS_KEY)));
	let tapCfg = $state<TapAlongSettings>(parseTapAlongSettings(lsGet('openmusic:tapalong:v1')));
	$effect(() => {
		lsSet(SONGBEAT_SETTINGS_KEY, serializeSongBeatSettings(beat));
	});
	// quick-261223-upnext: the parent owns the column layout; this pane owns the
	// persisted preference and reports it up (same seam shape as onLockChange).
	$effect(() => {
		onUpNextHiddenChange?.(beat.hideUpNext);
	});
	// quick-261130-modes: the mode lives under its OWN key (the core settings record is
	// untouched by the mode layer). Default 'classic' = the pads, exactly as before.
	let gameMode = $state<GameModeId>(parseGameMode(lsGet(GAME_MODE_KEY)));
	$effect(() => {
		lsSet(GAME_MODE_KEY, gameMode);
	});
	$effect(() => {
		lsSet('openmusic:tapalong:v1', serializeTapAlongSettings(tapCfg));
		setSynthVolume(tapCfg.synthVolume);
	});

	// ---- song identity + chart inputs (the NpLyrics pipeline, minus translation
	// lines: a chart anchors on the ORIGINAL lines only) ----
	const track = $derived(player.current);
	const gameLines = $derived<LyricLine[]>(
		(() => {
			const src = readLyrics(player.current);
			if (!src) return [];
			return splitParenLines(reorderPairs(parseLyrics(src))).filter((l) => !l.isTranslation);
		})()
	);
	// quick-261213-lyrpreset: the game reads the TUNED offset (no -0.5s display preset) —
	// notes are judged against the audio, so the preset must not shift the chart.
	const lyricOffset = $derived(getTunedLyricOffset(player.current?.uid));
	// quick-261210-sbtime: ONE game clock = the AUDIO clock (player.liveTime()). Lyric lines live on
	// the lyric clock (audio − offset), so the chart is built from the lines moved onto the audio
	// clock: a lyric note and an audio onset then sit on the same time axis, and the judge never
	// reads a hit off by the user's lyric offset. The strip below reads the lyric clock (now − offset).
	const chartLines = $derived(shiftLyricLines(gameLines, lyricOffset));

	let songHash = $state('');
	$effect(() => {
		const tr = track;
		if (!tr) {
			songHash = '';
			return;
		}
		let live = true;
		void commentThreadKey(tr.artist, tr.title).then((h) => {
			if (!live) return;
			// Insecure-origin fallback (commentThreadKey bails without crypto.subtle):
			// a local FNV hex keeps the game playable; charts stay deterministic per
			// spelling on this device, just not the shared SHA namespace.
			songHash = h ?? fnvHex(`${tr.artist}|${tr.title}`);
			});
		return () => {
			live = false;
		};
	});
	function fnvHex(s: string): string {
		let h1 = 0x811c9dc5;
		for (let i = 0; i < s.length; i++) {
			h1 ^= s.charCodeAt(i);
			h1 = Math.imul(h1, 0x01000193);
		}
		return (h1 >>> 0).toString(16).padStart(8, '0').repeat(4).slice(0, 32);
	}

	// ---- music analysis (quick-261130-audiogen) ----
	// 'analyzing' holds the run back so the whole chart exists before play is judged;
	// 'failed' is honest — the HUD says the chart fell back to lyric/grid timing.
	let features = $state<AudioFeatures | null>(null);
	let analysis = $state<'idle' | 'analyzing' | 'partial' | 'ready' | 'failed'>('idle');
	let analysisFor = '';
	const audioReady = $derived(!!track && player.duration > 0);
	$effect(() => {
		const tr = track;
		if (!tr || !audioReady) return;
		untrack(() => {
			if (analysisFor === tr.uid) return;
			analysisFor = tr.uid;
			features = null;
			analysis = 'analyzing';
			const urls = analysisUrls(player.analysisSrc(), tr);
			void loadFeatures(tr.uid, urls, (head) => {
				// quick-261213-dynamic: head features land first — the game becomes playable
				// on the real audio chart while the rest of the song analyses behind it.
				if (analysisFor !== tr.uid || analysis === 'ready') return;
				features = head;
				analysis = 'partial';
			}).then((f) => {
				if (analysisFor !== tr.uid) return; // a newer track won
				const wasPartial = analysis === 'partial';
				features = f;
				analysis = f ? 'ready' : 'failed';
				// Splice the full chart into a run that started on the head: played notes keep
				// their judgments, the rest of the song appends. Note family only — trace/char
				// rebuild through the run effect as before.
				if (wasPartial && f && run && chart && chartFamily === 'note' && !endState) {
					const lines = beat.musicOnly ? [] : chartLines;
					const full = generateChart(lines, player.duration, beat.difficulty, songHash, undefined, f);
					const spliceT = Math.max(PARTIAL_HEAD_SEC - 5, player.liveTime() + beat.approachSec + 2);
					const next = spliceRunChart(run, gameMode === 'classic' ? full : judgeChart(full), spliceT);
					chart = full;
					runChart = next.chart;
					run = next;
					seekRun(run, player.liveTime());
					stats = modeRunStats(gameMode, run);
				}
			});
		});
	});

	// ---- run lifecycle ----
	let chart = $state<Chart | null>(null);
	// Skin D's char chart (addendum §3) — set only while the char family is active;
	// the run itself always plays a plain Chart (the derived target-note chart).
	let charChart = $state<CharChart | null>(null);
	// The chart the run judges (== chart in classic; judgeChart(chart) in positional modes).
	let runChart = $state<Chart | null>(null);
	let run = $state<Run | null>(null);
	let runKey = $state('');
	let endState = $state<'complete' | 'failed' | null>(null);
	// quick-261122-npfix: the scroll lock (true = the sheet's scroller is pinned under the game).
	let scrollLocked = $state(false);
	// quick-261223-selectors (Hector 2026-12-23: 「選擇應該放上面，toggle to show」):
	// selectors live at the TOP behind a toggle, collapsed during play/lock; the
	// diagnostic label never competes for attention while playing.
	let selectorsOpen = $state(false);
	// quick-261223-fullscreen (Hector 2026-12-23: "show game field in full
	// screen so the game is real real game" — osu experience in a web music
	// player): the SAME .game root expands (CSS immersive) + native
	// Fullscreen API where supported. No remount: score/combo/chart survive
	// enter/exit. Momentary only — never persisted, never auto-entered.
	let immersive = $state(false);
	let gameEl = $state<HTMLElement | null>(null);
	const fullscreen = new SongBeatFullscreen({
		doc: typeof document !== 'undefined' ? document : null,
		el: () => gameEl,
		onChange: (st) => { immersive = st.immersive; }
	});
	$effect(() => {
		if (!immersive || typeof window === 'undefined') return;
		const onKey = (e: KeyboardEvent) => { if (fullscreen.handleKey(e.key)) e.preventDefault(); };
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
	// quick-261223-goat: pause-on-hidden + resume countdown. Notes never fly
	// while the tab is hidden: hiding mid-run pauses the music; returning
	// counts 3-2-1 (osu-style grace) before the song resumes. Only auto-resumes
	// a pause WE caused — a manual pause stays paused.
	let resumeCount = $state<number | null>(null);
	let autoPaused = false;
	$effect(() => {
		if (typeof document === 'undefined') return;
		let timers: ReturnType<typeof setTimeout>[] = [];
		const clear = () => { timers.forEach(clearTimeout); timers = []; };
		const onVis = () => {
			if (document.hidden) {
				clear();
				resumeCount = null;
				if (player.playing && run && !endState) {
					autoPaused = true;
					player.toggle();
				}
			} else if (autoPaused) {
				autoPaused = false;
				RESUME_COUNTDOWN.forEach((n, i) => {
					timers.push(setTimeout(() => (resumeCount = n), i * RESUME_STEP_MS));
				});
				timers.push(setTimeout(() => {
					resumeCount = null;
					if (!player.playing && run && !endState) player.toggle();
				}, RESUME_COUNTDOWN.length * RESUME_STEP_MS));
			}
		};
		document.addEventListener('visibilitychange', onVis);
		return () => { document.removeEventListener('visibilitychange', onVis); clear(); };
	});

	// quick-261223-goat: tap-to-the-beat calibration. 8 metronome clicks at
	// 100 BPM; tap the pad on each; median error -> calibrationMs (persisted
	// in the existing settings record, slider stays as manual fine-tune).
	let calib = $state<{ clicks: number[]; taps: number[]; done: string | null } | null>(null);
	let calibTimers: ReturnType<typeof setTimeout>[] = [];
	function startCalibration(): void {
		unlockSynth();
		calibTimers.forEach(clearTimeout);
		const beatMs = 600;
		const start = performance.now() + 600;
		const clicks = Array.from({ length: 12 }, (_, i) => start + i * beatMs);
		calib = { clicks, taps: [], done: null };
		clicks.forEach((c, i) => {
			calibTimers.push(setTimeout(() => playPadSound(i % 4 === 0 ? 'kick' : 'shaker', 0, 0.7), c - performance.now()));
		});
		calibTimers.push(setTimeout(() => {
			if (!calib) return;
			const r = calibrationFromTaps(calib.clicks, calib.taps, beatMs);
			if (r) {
				beat = { ...beat, calibrationMs: r.offsetMs };
				calib = { ...calib, done: t('songbeat.calibrated', { ms: r.offsetMs }) };
			} else {
				calib = { ...calib, done: t('songbeat.calibrateHint') };
			}
		}, clicks[clicks.length - 1] - performance.now() + beatMs));
	}
	function calibTap(): void {
		if (calib && !calib.done) calib = { ...calib, taps: [...calib.taps, performance.now()] };
	}

	let cardClosed = $state(false);
	let best = $state<BestRecord | null>(null);
	let newBest = $state(false);
	let now = $state(0);
	let stats = $state<RunStats | null>(null);

	const chartKey = $derived(
		songHash && track ? `${track.uid}|${beat.difficulty}|${songHash}|${gameLines.length}|${Math.floor(player.duration)}` : ''
	);

	// Character-Catch (Skin D) plays a different chart FAMILY (addendum §3): its own
	// char chart + derived target-note chart, parked separately from the note-chart
	// runs. The family rides at the END of the park key so settleParked's segment
	// indices never move. A song with no lyric lines cannot play it — the skin is
	// honestly unavailable there and the surface falls back to Square (addendum §2).
	const charAvailable = $derived(gameLines.length > 0 && !beat.musicOnly);
	const effectiveSkin = $derived(beat.skin === 'character-catch' && !charAvailable ? 'square' : beat.skin);
	// quick-261130-drag: the Trace skin plays its own family — the base chart + drags built
	// from the song's melody contour. The contour is NOT a second analysis: it rides inside
	// the shared AudioFeatures (dimension 7), precomputed before the run like every other
	// dimension (the run effect already waits out 'analyzing'). 'trace-audio' = from the
	// song's own audio; 'trace-est' = analysis failed / no drag-able melody → the honest
	// estimated track, labelled in the HUD exactly as the grid chart is.
	const traceOn = $derived(gameMode === 'classic' && effectiveSkin === 'trace');
	const audioContour = $derived.by(() => {
		if (!traceOn) return null;
		const c = contourOf(features);
		return c && traceSegments(c, 'standard').length > 0 ? c : null;
	});
	const contour = $derived<PitchPoint[] | null>(
		!traceOn ? null : (audioContour ?? (songHash ? estimatedContour(player.duration > 0 ? player.duration : 300, songHash) : null))
	);
	const contourSrc = $derived<'audio' | 'est'>(audioContour ? 'audio' : 'est');
	// Positional modes always play the NOTE chart family (char-catch / trace are classic skins).
	const chartFamily = $derived(
		gameMode === 'classic' && effectiveSkin === 'character-catch' ? 'char' : traceOn ? `trace-${contourSrc}` : 'note'
	);
	// quick-261130-modes: the per-mode layouts — pure derivations of the cached core chart
	// (deterministic per song+difficulty), so a mode never re-analyses the song.
	const circleL = $derived(gameMode === 'circle' && chart && songHash ? circleLayout(chart, beat.difficulty, songHash) : null);
	const scanL = $derived(gameMode === 'scan' && chart && songHash ? scanLayout(chart, beat.difficulty, songHash) : null);
	const laneL = $derived(isLaneMode(gameMode) && chart && songHash ? laneModeLayout(gameMode, chart, beat.difficulty, songHash) : null);
	const laneKeys = $derived(laneL ? laneKeyLabels(laneL) : []);

	$effect(() => {
		const key = chartKey;
		const challenge = beat.challenge;
		const family = chartFamily;
		const mode = gameMode;
		const musicOnly = beat.musicOnly;
		const phase = analysis;
		const feats = features;
		if (!key || !songHash) return;
		// Dynamic loading (quick-261213-dynamic): 'partial' head features already make a
		// real chart — the run starts; the full chart splices in when analysis completes.
		if (phase === 'analyzing' || phase === 'idle') return;
		// The chart's INPUTS ride at the end of the park key (settleParked's indices hold):
		// m = music-only, a = audio features present; then the game mode (part 8).
		const off = lyricOffset;
		// sbtime: the lyric offset rides inside part 7 (the chart-input flags) — the chart is on
		// the audio clock, so a new offset is a new chart; settleParked's indices (5, 8) hold.
		const fullKey = `${key}|${challenge}|${family}|${musicOnly ? 'm' : 'l'}${feats ? 'a' : 'n'}o${Math.round(off * 100)}|${mode}`;
		untrack(() => {
			if (fullKey === runKey) return;
			// Park the outgoing run before replacing it (tab switches unmount instead —
			// that path is covered by onDestroy below). A run that already settled
			// every note banks its best first (§6: a track/config change ends the run).
			if (run && runKey) {
				settleParked(runKey, run);
				runPark.set(runKey, { run, endState });
			}
			runKey = fullKey;
			endState = null;
			cardClosed = false;
			newBest = false;
			// Chart: localStorage cache first (an optimisation — regeneration is the
			// source of truth and must equal it, §4.2), else generate + store.
			let ch: Chart;
			if (family === 'char') {
				// Skin D: the char chart under its own cache key (addendum §3); the
				// run plays the derived target-note chart, so every core rule —
				// judgment, scoring, HP, bests — is the shared path, never a fork.
				const ck = charChartCacheKey(songHash, beat.difficulty, off);
				let cc = parseCharChart(lsGet(ck));
				if (!cc) {
					cc = generateCharChart(chartLines, player.duration, beat.difficulty, songHash);
					lsSet(ck, serializeCharChart(cc));
				}
				charChart = cc;
				ch = charChartToNoteChart(cc);
			} else {
				charChart = null;
				const ck = chartCacheKey(songHash, beat.difficulty, off);
				const lines = musicOnly ? [] : chartLines;
				let nch = parseChart(lsGet(ck));
				// A cached GRID chart is only valid while the song still shows no lyric
				// lines: lyrics load async, so a grid generated inside the load window
				// must not poison the cache once the real lines arrive.
				if (nch && nch.source === 'grid' && lines.length > 0) nch = null;
				if (feats) {
					// ONE ENGINE with the music as input: regenerated from the session's
					// features (cheap, deterministic) — never served from the text cache.
					nch = generateChart(lines, player.duration, beat.difficulty, songHash, undefined, feats);
				} else if (!nch || (musicOnly && nch.source !== 'grid')) {
					nch = generateChart(lines, player.duration, beat.difficulty, songHash);
					if (!musicOnly) lsSet(ck, serializeChart(nch));
				}
				ch = nch;
				// quick-261130-drag: Trace family — drags from the contour over the
				// base chart (lyric OR grid: the track never needs lyrics).
				if (family.startsWith('trace-') && contour) ch = buildTraceChart(nch, contour, beat.difficulty);
			}
			chart = ch;
			// Positional modes press a NOTE, not a lane: the run plays judgeChart(ch) — the
			// same notes/times/types, one target per note (songbeat-modes.ts).
			runChart = mode === 'classic' ? ch : judgeChart(ch);
			const parked = runPark.get(fullKey);
			run = parked ? parked.run : createRun(runChart, beat.difficulty, challenge);
			if (parked) endState = parked.endState;
			// Entering (or re-entering) a run mid-song: notes already past are
			// seek-skipped, never mass-missed (§6 derivation) — opening the tab at
			// 2:00 in must not drain challenge HP to zero on the first frame.
			if (!endState) {
				seekRun(run, player.liveTime());
				seekTrace(run);
			}
			// quick-261122-npfix: AUTO-PIN — a live round (fresh, or re-entered mid-round) starts
			// locked; re-entering a finished round's results card leaves the panel scrollable.
			scrollLocked = nextScrollLock(scrollLocked, endState ? 'roundEnd' : 'roundStart');
			stats = modeRunStats(gameMode, run);
			const bm = challenge ? 'challenge' : 'casual';
			best = parseBest(lsGet(bestKey(modeBestHash(songHash, mode), beat.difficulty, bm)));
		});
	});

	// quick-261130-sbpin: report the lock to NowPlaying (pin the sheet FULL + freeze its gestures).
	$effect(() => {
		const v = scrollLocked;
		untrack(() => onLockChange?.(v));
	});

	onDestroy(() => {
		fullscreen.dispose(); // quick-261223-fullscreen: leaving never strands native fullscreen
		onLockChange?.(false); // quick-261130-sbpin: leaving the game tab never strands a pinned sheet
		if (run && runKey) {
			settleParked(runKey, run);
			runPark.set(runKey, { run, endState });
		}
	});

	/** Bank a best for a run being parked/replaced, if it settled the whole chart
	 *  (§6). The run's identity is parsed back out of its park key:
	 *  uid|difficulty|songHash|lines|duration|challenge. Idempotent — the loop's
	 *  own settleBest may already have banked the same run. */
	function settleParked(key: string, r: Run): void {
		const parts = key.split('|');
		const st = modeRunStats(parseGameMode(parts[8] ?? null), r);
		if (!bestEligible(st)) return;
		const diff = parts[1] as Difficulty;
		const hash = parts[2];
		if (!hash || !diff) return;
		const mode = parts[5] === 'true' ? 'challenge' : 'casual';
		const bk = bestKey(modeBestHash(hash, parseGameMode(parts[8] ?? null)), diff, mode);
		const existing = parseBest(lsGet(bk));
		if (!existing || st.score > existing.score) {
			const rec: BestRecord = { score: st.score, grade: st.grade, accuracy: st.accuracy, maxCombo: st.maxCombo };
			lsSet(bk, JSON.stringify(rec));
		}
	}

	// ---- the game loop: rAF on the audio-element clock (never the 4Hz $state) ----
	let lastT = -1;
	$effect(() => {
		let raf = 0;
		const frame = () => {
			raf = requestAnimationFrame(frame);
			const tNow = player.liveTime();
			now = tNow;
			const r = run;
			if (!r) return;
			pollPads();
			if (lastT >= 0 && Math.abs(tNow - lastT) > 0.4) {
				// Seek (or a track loop): re-derive from note states (§6). A seek back
				// before the end reopens a finished run.
				seekRun(r, tNow);
				seekTrace(r);
				if (endState && chart && tNow < (chart.notes.at(-1)?.t ?? 0)) {
					endState = null;
					cardClosed = false;
					newBest = false;
					scrollLocked = nextScrollLock(scrollLocked, 'roundStart'); // quick-261122-npfix
				}
			}
			lastT = tNow;
			if (player.playing && !endState) {
				for (const ev of advanceRun(r, tNow)) {
					// Lane modes pop per mode lane (the column / arrow / drum), others per judged lane.
					if (ev.kind === 'miss') showPop(laneL ? (laneL.objects[ev.index]?.lane ?? 0) : r.chart.notes[ev.index].lane, 'miss', 0);
				}
				if (traceOn) traceEvents(advanceTrace(r, tNow, finger));
			}
			const st = modeRunStats(gameMode, r);
			stats = st;
			if (!endState && st.failed) {
				endState = 'failed';
				scrollLocked = nextScrollLock(scrollLocked, 'roundEnd'); // quick-261122-npfix: results scroll
				if (player.playing) player.toggle(); // HP 0: the music stops with the round (§5.3)
			} else if (!endState && st.complete && chart) {
				const lastNote = chart.notes.at(-1);
				if (lastNote && tNow > lastNote.t + lastNote.dur + 1.2) {
					endState = 'complete';
					settleBest(st);
					scrollLocked = nextScrollLock(scrollLocked, 'roundEnd'); // quick-261122-npfix
				}
			}
		};
		raf = requestAnimationFrame(frame);
		return () => cancelAnimationFrame(raf);
	});

	function settleBest(st: RunStats): void {
		if (!songHash) return;
		const mode = beat.challenge ? 'challenge' : 'casual';
		const key = bestKey(modeBestHash(songHash, gameMode), beat.difficulty, mode);
		const existing = parseBest(lsGet(key));
		prevBestScore = existing?.score ?? null;
		if (bestEligible(st) && (!existing || st.score > existing.score)) {
			const rec: BestRecord = { score: st.score, grade: st.grade, accuracy: st.accuracy, maxCombo: st.maxCombo };
			lsSet(key, JSON.stringify(rec));
			best = rec;
			newBest = true;
		} else {
			best = existing;
		}
	}

	// ---- judgment popups + pad flash (per lane) ----
	let pops = $state<Record<number, { text: string; cls: string; hint: string; seq: number }>>({});
	// quick-261223-goat: hit-error meter (osu) — last 20 signed deltas, ms.
	let recentDeltas = $state<number[]>([]);
	let prevBestScore = $state<number | null>(null);
	let flash = $state<Record<number, { j: Judgment | 'ghost'; seq: number }>>({});
	let seq = 0;
	function showPop(lane: number, j: Judgment, dt: number): void {
		seq++;
		// quick-261213-industry: perfect detection must FEEL exact — every hit shows its
		// signed timing error in ms (early/late word past 40ms), so the player can calibrate.
		const ms = Math.round(dt * 1000);
		const hint = j === 'miss' ? '' : Math.abs(dt) > 0.04 ? `${dt < 0 ? t('songbeat.early') : t('songbeat.late')} ${Math.abs(ms)}ms` : `${ms > 0 ? '+' : ''}${ms}ms`;
		pops = { ...pops, [lane]: { text: t(JUDGE_KEY[j]), cls: j, hint, seq } };
		if (j !== 'miss') recentDeltas = [...recentDeltas.slice(-19), Math.round(dt * 1000)];
		flash = { ...flash, [lane]: { j, seq } };
		tracePop = { text: t(JUDGE_KEY[j]), cls: j, hint, seq };
		traceFlash = { j, seq };
	}

	// ---- quick-261130-drag: Trace input — one field, finger position is the input ----
	let tracePop = $state<{ text: string; cls: string; hint: string; seq: number } | null>(null);
	let traceFlash = $state<{ j: Judgment | 'ghost' | 'break'; seq: number } | null>(null);
	let finger = $state({ down: false, y: 0.5 });

	function traceEvents(evs: ReturnType<typeof advanceTrace>): void {
		for (const ev of evs) {
			if (ev.kind === 'break') {
				// Out of the corridor past the grace: THIS drag fails (combo break) — the song goes on.
				seq++;
				traceFlash = { j: 'break', seq };
				hapticsFor.kick(INTENSITY_SCALES[tapCfg.intensity], 0.5);
			} else if (ev.kind === 'tick') {
				playPadSound('shaker', 0, 0.18);
			} else if (ev.judgment) {
				showPop(run?.chart.notes[ev.index].lane ?? 2, ev.judgment, 0);
			}
		}
		if (evs.length && run) stats = modeRunStats(gameMode, run);
	}

	function traceDownH(y: number, e: PointerEvent): void {
		unlockSynth();
		finger = { down: true, y };
		let judged = false;
		if (run && player.playing && !endState) {
			const out = traceDown(run, player.liveTime(), y, beat.calibrationMs / 1000);
			if (out.kind === 'hit' && out.judgment) {
				judged = true;
				const lane = run.chart.notes[out.index].lane;
				showPop(lane, out.judgment, out.dt);
				const pad = lanePad(lane);
				playPadSound(pad, pad === 'pluck' ? (pluckStep = nextPluckStep(pluckStep, 999)) : 0, 0.8);
				hapticsFor[pad](INTENSITY_SCALES[tapCfg.intensity], 0.8);
			}
			traceEvents(advanceTrace(run, player.liveTime(), finger));
			stats = modeRunStats(gameMode, run);
		}
		// The fusion layer (§3.2): a ghost press still sounds — never punished.
		if (!judged) playPadSound('pluck', (pluckStep = nextPluckStep(pluckStep, 999)), 0.4);
		void e;
	}

	function traceMoveH(y: number): void {
		finger = { down: true, y };
		// Judge on the input event itself (not the next frame) — no added latency.
		if (run && player.playing && !endState) traceEvents(advanceTrace(run, player.liveTime(), finger));
	}

	function traceUpH(): void {
		finger = { down: false, y: finger.y };
		if (run && player.playing && !endState) {
			traceUp(run, player.liveTime(), beat.calibrationMs / 1000);
			traceEvents(advanceTrace(run, player.liveTime(), finger));
			stats = modeRunStats(gameMode, run);
		}
	}

	// ---- input: the fusion layer (§3.2) — every tap sounds, hit or ghost ----
	let pluckStep = 0;
	let lastPluckAt = 0;
	const hapticsFor: Record<PadId, (i: number, v: number) => void> = { kick, snare, pluck, shaker };

	function padDown(lane: number, e: PointerEvent): void {
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		unlockSynth();
		const pad = lanePad(lane);
		// Velocity from tap position within the pad (Tap-Along's rule).
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const dx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
		const dy = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
		const velocity = velocityFromPosition(Math.min(1, Math.hypot(dx, dy) * 2));
		// Judgment first (it never delays the sound — both happen on pointerdown).
		let weight = -1;
		if (run && player.playing && !endState) {
			const out = tapDown(run, lane, player.liveTime(), beat.calibrationMs / 1000);
			if (out.kind === 'hit' && out.judgment) {
				weight = feelWeight(out.judgment);
				showPop(lane, out.judgment, out.dt);
				stats = modeRunStats(gameMode, run);
			}
		}
		if (weight < 0) {
			seq++;
			flash = { ...flash, [lane]: { j: 'ghost', seq } };
		}
		soundPad(pad, velocity, weight);
	}

	/** The instrument sounds NOW — judged hits at accuracy-scaled velocity (§3.2). */
	function soundPad(pad: PadId, velocity: number, weight: number): void {
		const vel = weight >= 0 ? velocity * (0.7 + 0.3 * weight) : velocity;
		if (pad === 'pluck') {
			const nowMs = performance.now();
			pluckStep = nextPluckStep(pluckStep, nowMs - lastPluckAt);
			lastPluckAt = nowMs;
			playPadSound('pluck', pluckStep, vel);
		} else {
			playPadSound(pad, 0, vel);
		}
		hapticsFor[pad](INTENSITY_SCALES[tapCfg.intensity], velocity * (weight >= 0 ? 0.5 + 0.5 * weight : 1)); // per-grade haptic, same tick as synth accent
	}

	// quick-261130-modes: positional-mode input. index = the note pressed. The sound
	// comes from the ORIGINAL note's instrument lane; judgment is the core's tapDown over
	// the judge chart. Scan mode adds THE line gate first: a tap counts only while the
	// scan line is on the note (scanAccepts) — anything else is a ghost, note stays pending.
	function objDown(index: number, e: PointerEvent): void {
		e.preventDefault();
		(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		unlockSynth();
		const pad = lanePad(chart?.notes[index]?.lane ?? 0);
		let weight = -1;
		if (run && player.playing && !endState) {
			const cal = beat.calibrationMs / 1000;
			const tNow = player.liveTime();
			const o = scanL?.objects[index];
			const lineOk = gameMode !== 'scan' || (scanL && o ? scanAccepts(scanL, o, tNow + cal) : false);
			if (lineOk) {
				const out = tapDown(run, index, tNow, cal);
				if (out.kind === 'hit' && out.judgment) {
					weight = feelWeight(out.judgment);
					showPop(index, out.judgment, out.dt);
					stats = modeRunStats(gameMode, run);
				}
			}
		}
		if (weight < 0) {
			seq++;
			flash = { ...flash, [index]: { j: 'ghost', seq } };
		}
		soundPad(pad, 0.8, weight);
		hapticsFor[pad](INTENSITY_SCALES[tapCfg.intensity], 0.8);
	}

	// openmusic-songbeat-game-modes-batch2: lane-family input. A press names a MODE lane (drum
	// side / column / arrow) from a source (pointer, key or pad button); laneTarget picks the
	// note it takes (nearest pending in that lane, inside the family window) and the core
	// tapDown judges it. No target → ghost, note stays pending. The source remembers the held
	// note so its release resolves exactly that hold through the core tapUp.
	const laneHeld = new Map<string, number>();
	function laneDown(lane: number, source: string, e?: PointerEvent): void {
		if (e) {
			e.preventDefault();
			(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
		}
		unlockSynth();
		let weight = -1;
		let idx = -1;
		if (run && laneL && player.playing && !endState) {
			const cal = beat.calibrationMs / 1000;
			const tNow = player.liveTime();
			idx = laneTarget(laneL, run, lane, tNow + cal);
			if (idx >= 0) {
				const out = tapDown(run, idx, tNow, cal);
				if (out.kind === 'hit' && out.judgment) {
					weight = feelWeight(out.judgment);
					showPop(lane, out.judgment, out.dt);
					if (run.notes[idx].state === 'holding') laneHeld.set(source, idx);
					stats = modeRunStats(gameMode, run);
				}
			}
		}
		if (weight < 0) {
			seq++;
			flash = { ...flash, [lane]: { j: 'ghost', seq } };
		}
		// The sound is the taken note's instrument; a ghost sounds the lane's own voice.
		const pad = lanePad(idx >= 0 ? (chart?.notes[idx]?.lane ?? 0) : gameMode === 'taiko' ? (lane === 0 ? 0 : 1) : lane % 4);
		soundPad(pad, 0.8, weight);
		hapticsFor[pad](INTENSITY_SCALES[tapCfg.intensity], 0.8);
	}

	function laneUp(source: string): void {
		const idx = laneHeld.get(source);
		laneHeld.delete(source);
		if (idx === undefined) return;
		if (run && player.playing && !endState) {
			tapUp(run, idx, player.liveTime(), beat.calibrationMs / 1000);
			stats = modeRunStats(gameMode, run);
		}
	}

	// Keyboard: the family's keys (keyLane) while a lane mode is on screen. Typing in a field,
	// modified keys and auto-repeat never play; the game keys don't scroll the page.
	$effect(() => {
		if (!laneL || typeof window === 'undefined') return;
		const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
		const onDown = (e: KeyboardEvent) => {
			if (!laneL || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
			const lane = keyLane(laneL, e.code);
			if (lane < 0) return;
			e.preventDefault();
			laneDown(lane, `key:${e.code}`);
		};
		const onUp = (e: KeyboardEvent) => {
			if (laneHeld.has(`key:${e.code}`)) laneUp(`key:${e.code}`);
		};
		window.addEventListener('keydown', onDown);
		window.addEventListener('keyup', onUp);
		return () => {
			window.removeEventListener('keydown', onDown);
			window.removeEventListener('keyup', onUp);
		};
	});

	// Gamepad / dance pad: polled once per frame (the Gamepad API has no button events);
	// a button's rising edge is a press, its falling edge a release.
	const padPrev = new Set<string>();
	function pollPads(): void {
		if (!laneL || typeof navigator === 'undefined' || !navigator.getGamepads) return;
		for (const gp of navigator.getGamepads()) {
			if (!gp) continue;
			gp.buttons.forEach((btn, b) => {
				const id = `pad:${gp.index}:${b}`;
				if (btn.pressed && !padPrev.has(id)) {
					padPrev.add(id);
					const lane = laneL ? padButtonLane(laneL, b) : -1;
					if (lane >= 0) laneDown(lane, id);
				} else if (!btn.pressed && padPrev.has(id)) {
					padPrev.delete(id);
					laneUp(id);
				}
			});
		}
	}

	function padUp(lane: number): void {
		if (run && player.playing && !endState) {
			tapUp(run, lane, player.liveTime(), beat.calibrationMs / 1000);
			stats = modeRunStats(gameMode, run);
		}
	}

	// ---- derived render helpers ----
	const displayPads = $derived(padOrder(beat.mirror));
	// Lane-field skins (Highway / Rain): the visible-note set + display lane order,
	// re-derived per frame from run state — the skins themselves stay stateless.
	const fallingNotes = $derived(run ? visibleNotes(run, now, beat.approachSec) : []);
	const displayLanes = $derived(beat.mirror ? [3, 2, 1, 0] : [0, 1, 2, 3]);
	// quick-261130-drag: the Trace field's visible set + the live drag's height at the judge column.
	const traceNotes = $derived(run && traceOn ? visibleTrace(run, now, beat.approachSec) : []);
	const followY = $derived(traceNotes.find((n) => n.type === 'drag' && n.holding)?.y ?? null);
	// Skin D: the raining character set (stream + targets) for the char family.
	const fallingChars = $derived(
		effectiveSkin === 'character-catch' && charChart ? visibleChars(charChart, run, now, beat.approachSec) : []
	);
	// Dimension 5: the music's section (verse→chorus) re-themes the field — one hue step
	// per section, only on music-driven charts.
	const audioChart = $derived(chart?.source === 'audio' || chart?.source === 'lyric-audio');
	const phase = $derived(audioChart && features ? sectionAt(features, now) : 0);
	// quick-261210-sbtime: line → interlude ring → next line, on the LYRIC clock (now − offset),
	// from the SAME segments NpLyrics shows (lyricInterludes over the sung windows — legacy LRC
	// breaks included). No text during pure music; the next line enters at its own time.
	const segments = $derived(lyricInterludes(gameLines, player.duration));
	const strip = $derived(stripStateAt(gameLines, segments, now - lyricOffset));

	/** The next unresolved note per lane inside the approach window. Carries the
	 *  GROW-OUT geometry inputs (Hector 2026-11-23 22:09): signedDt = now − note.t
	 *  (negative before the hit moment, 0 AT the border = PERFECT, positive past it)
	 *  — skins turn it into size/position via growOut() and nothing else. */
	function nextNote(lane: number): { progress: number; hold: boolean; signedDt: number; holdProgress: number; strength?: number; voice?: 'low' | 'high' } | null {
		if (!run || !chart) return null;
		for (let i = 0; i < chart.notes.length; i++) {
			const n = chart.notes[i];
			if (n.lane !== lane) continue;
			const st = run.notes[i].state;
			if (st === 'holding') {
				const p = n.dur > 0 ? Math.min(1, Math.max(0, (now - n.t) / n.dur)) : 1;
				return { progress: 1, hold: true, signedDt: now - n.t, holdProgress: p, strength: n.strength, voice: n.voice };
			}
			if (st !== 'pending') continue;
			const dt = n.t - now;
			if (dt < -0.22) continue;
			if (dt > beat.approachSec) return null;
			return { progress: Math.min(1, Math.max(0, 1 - dt / beat.approachSec)), hold: false, signedDt: -dt, holdProgress: 0, strength: n.strength, voice: n.voice };
		}
		return null;
	}

	function laneOf(pad: PadId): number {
		return pad === 'kick' ? 0 : pad === 'snare' ? 1 : pad === 'pluck' ? 2 : 3;
	}

	const DIFF_KEY: Record<Difficulty, TranslationKey> = {
		relaxed: 'songbeat.relaxed',
		standard: 'songbeat.standard',
		fever: 'songbeat.fever',
		hell: 'songbeat.hell'
	};
	const JUDGE_KEY: Record<Judgment, TranslationKey> = {
		perfect: 'songbeat.perfect',
		great: 'songbeat.great',
		good: 'songbeat.good',
		miss: 'songbeat.miss'
	};

	function restartRun(): void {
		if (!chart) return;
		run = createRun(runChart ?? chart, beat.difficulty, beat.challenge);
		laneHeld.clear();
		endState = null;
		cardClosed = false;
		newBest = false;
		scrollLocked = nextScrollLock(scrollLocked, 'roundStart'); // quick-261122-npfix: AUTO-PIN
		stats = modeRunStats(gameMode, run);
		runPark.delete(runKey);
	}

	function playAgain(): void {
		restartRun();
		player.seekFraction(0); // auto-plays if paused (the tap-to-seek contract)
	}

	// quick-261223-goat: results keyboard flow — R retry, N next song.
	$effect(() => {
		if (!endState || cardClosed || typeof window === 'undefined') return;
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			if (e.key === 'r' || e.key === 'R') playAgain();
			else if (e.key === 'n' || e.key === 'N') player.next();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	function keepListening(): void {
		cardClosed = true;
		if (!player.playing) player.toggle();
	}
</script>

<div class="game" class:immersive bind:this={gameEl} use:pinScroll={scrollLocked} style:--sb-cover={player.displayCover ? `url("${player.displayCover.replaceAll('"', '')}")` : undefined}>
	{#if resumeCount !== null}<div class="resume-count" role="status" aria-live="polite">{resumeCount}</div>{/if}
	<!-- quick-261122-npfix: the scroll LOCK's visible face (Hector 2026-11-22). Top corner of the
	     game surface, 44×44, icon = the CURRENT state one-to-one (locked → Lock, unlocked →
	     LockOpen), aria-pressed mirrors it. A tap is the manual override; a round start re-pins. -->
	<button type="button" class="lock-toggle" class:on={scrollLocked} aria-pressed={scrollLocked} aria-label={t('songbeat.scrollLock')} title={t('songbeat.scrollLock')} onclick={() => (scrollLocked = nextScrollLock(scrollLocked, 'toggle'))} use:tapBounce>{#if scrollLocked}<Lock size={20} aria-hidden="true" />{:else}<LockOpen size={20} aria-hidden="true" />{/if}</button>
	<!-- HUD (§3.3): difficulty + skin left, combo centre, score right; the HP bar
	     renders ONLY in challenge mode — in casual play the slot is absent entirely. -->
	<div class="hud">
		{#if !scrollLocked}<span class="hud-left">{t(DIFF_KEY[beat.difficulty])} · {gameMode === 'classic' ? t(skinDef(effectiveSkin).labelKey) : t(GAME_MODES.find((m) => m.id === gameMode)?.labelKey ?? 'songbeat.mode')}{#if analysis === 'analyzing'}{' · '}{t('songbeat.analyzing')}{:else if audioChart}{' · '}{t('songbeat.audioChart')}{:else if analysis === 'failed' && chart}{' · '}{t('songbeat.audioUnavailable')}{/if}{#if chart?.source === 'grid'}{' · '}{t('songbeat.gridChart')}{/if}{#if traceOn && analysis !== 'analyzing' && contourSrc === 'est'}{' · '}{t('songbeat.traceEst')}{/if}</span>{/if}
		<button type="button" class="selectors-toggle" class:on={selectorsOpen} aria-expanded={selectorsOpen} aria-label={t('songbeat.mode')} title={t('songbeat.mode')} onclick={() => (selectorsOpen = !selectorsOpen)} use:tapBounce><SlidersHorizontal size={16} aria-hidden="true" /></button>
		{#if canHideUpNext}
			<!-- quick-261223-upnext (Hector 2026-12-23): hide the Up Next column so the
			     game field takes the space and centres. Top HUD beside the selectors
			     toggle, 44x44, icon = the action/state one-to-one (shown -> close
			     panel, hidden -> open panel), aria-pressed mirrors hidden. Split
			     layouts only — on a phone the game already owns the panel. -->
			<button type="button" class="upnext-toggle" class:on={beat.hideUpNext} aria-pressed={beat.hideUpNext} aria-label={t(beat.hideUpNext ? 'songbeat.showUpNext' : 'songbeat.hideUpNext')} title={t(beat.hideUpNext ? 'songbeat.showUpNext' : 'songbeat.hideUpNext')} onclick={() => (beat = { ...beat, hideUpNext: !beat.hideUpNext })} use:tapBounce>{#if beat.hideUpNext}<PanelLeftOpen size={18} aria-hidden="true" />{:else}<PanelLeftClose size={18} aria-hidden="true" />{/if}</button>
		{/if}
		<!-- quick-261223-fullscreen: fullscreen toggle joins the HUD cluster —
		     44x44, Maximize/Minimize = current state one-to-one, aria-pressed
		     mirrors immersive. Always shown (phone too: osu field anywhere). -->
		<button type="button" class="fullscreen-toggle" class:on={immersive} aria-pressed={immersive} aria-label={t(immersive ? 'songbeat.exitFullscreen' : 'songbeat.fullscreen')} title={t(immersive ? 'songbeat.exitFullscreen' : 'songbeat.fullscreen')} onclick={() => void fullscreen.toggle()} use:tapBounce>{#if immersive}<Minimize size={18} aria-hidden="true" />{:else}<Maximize size={18} aria-hidden="true" />{/if}</button>
		<span class="hud-combo">{#if (stats?.combo ?? 0) >= 2}{stats?.combo} {t('songbeat.combo')}{/if}</span>
		<span class="hud-score">{(stats?.score ?? 0).toLocaleString()}</span>
	</div>
	{#if beat.challenge}
		<!-- Taiko: the bar is the soul gauge (fills from 0; clears at the norma tick at the song's end). -->
		<div class="hp" class:soul={gameMode === 'taiko'} aria-hidden="true"><div class="hp-fill" style:width={`${stats?.hp ?? 100}%`}></div>{#if gameMode === 'taiko'}<span class="norma" style:left={`${taikoNorma(beat.difficulty) * 100}%`}></span>{/if}</div>
	{/if}

	{#if recentDeltas.length > 0}
		<div class="err-meter" aria-hidden="true"><span class="err-centre"></span>{#each recentDeltas as d, i (i)}<span class="err-tick" style:left={`${50 + Math.max(-50, Math.min(50, (d / 120) * 50))}%`} style:opacity={0.25 + (0.75 * (i + 1)) / recentDeltas.length}></span>{/each}</div>
	{/if}
	<!-- quick-261201-lyinterlude: during an interlude the lyric strip shows the SAME
	     InterludeRing as NpLyrics (one segment model, one countdown flag) instead of a
	     stale line; hit generation inside interludes stays the songbeat-interlude item's. -->

	{#if selectorsOpen}
	<div class="selectors" data-selectors>
		<p class="diag">{t(DIFF_KEY[beat.difficulty])} · {gameMode}{#if analysis === 'failed' && chart} · {t('songbeat.audioUnavailable')}{/if}{#if chart?.source === 'grid'} · {t('songbeat.gridChart')}{/if}</p>

	<!-- Toolbar (§7): every game setting at the point of use, never in global Settings. -->
	<!-- Workstream H (Hector 2026-11-23, Icon Status Mapping): every toolbar LABEL is an
	     icon — skin = its shape glyph (Square/Circle), difficulty = 1→4 intensity bars,
	     challenge = crossed swords, calibration = crosshair, volume = speaker. Words live
	     on as aria-label/title only. Pure quantities stay NUMERIC (approach seconds,
	     calibration ms value, score) — an icon cannot carry a number. -->
	<div class="toolbar">
		<div class="sel-group" data-sel-group="mode">
		<!-- quick-261130-modes: GAME MODE picker — simple default (Classic pads, first and
		     preselected), the other modes one tap away; skins belong to Classic only. -->
		<div class="seg" role="group" aria-label={t('songbeat.mode')}>
			{#each GAME_MODES as m (m.id)}
				<button type="button" class="icon-btn" class:active={gameMode === m.id} aria-pressed={gameMode === m.id}
					aria-label={t(m.labelKey)} title={t(m.labelKey)} data-mode={m.id}
					onclick={() => { gameMode = m.id; selectorsOpen = false; }}>{#if m.id === 'circle'}<CircleDot size={16} aria-hidden="true" />{:else if m.id === 'scan'}<ScanLine size={16} aria-hidden="true" />{:else if m.id === 'taiko'}<Drum size={16} aria-hidden="true" />{:else if m.id === 'lane'}<Piano size={16} aria-hidden="true" />{:else if m.id === 'arrow'}<Move size={16} aria-hidden="true" />{:else}<Grid2x2 size={16} aria-hidden="true" />{/if}</button>
			{/each}
		</div>
		{#if gameMode === 'classic'}
		<div class="seg" role="group" aria-label={t('songbeat.skin')}>
			{#each SONGBEAT_SKINS as def (def.id)}
				<button type="button" class="icon-btn" class:active={beat.skin === def.id} aria-pressed={beat.skin === def.id}
					aria-label={t(def.labelKey)} title={def.id === 'character-catch' && !charAvailable ? t('songbeat.charUnavailable') : t(def.labelKey)}
					disabled={def.id === 'character-catch' && !charAvailable}
					onclick={() => { beat = { ...beat, skin: def.id }; selectorsOpen = false; }}>{#if def.id === 'round'}<Circle size={16} aria-hidden="true" />{:else if def.id === 'highway'}<Columns4 size={16} aria-hidden="true" />{:else if def.id === 'character-catch'}<WholeWord size={16} aria-hidden="true" />{:else if def.id === 'pulse'}<HeartPulse size={16} aria-hidden="true" />{:else if def.id === 'rain'}<CloudRain size={16} aria-hidden="true" />{:else if def.id === 'trace'}<Spline size={16} aria-hidden="true" />{:else}<Square size={16} aria-hidden="true" />{/if}</button>
			{/each}
		</div>
		{/if}
		</div>
		<div class="sel-group" data-sel-group="play">
		<div class="seg" role="group" aria-label={t('songbeat.difficulty')}>
			{#each ['relaxed', 'standard', 'fever', 'hell'] as d, di (d)}
				<button type="button" class="icon-btn" class:active={beat.difficulty === d} aria-pressed={beat.difficulty === d}
					aria-label={t(DIFF_KEY[d as Difficulty])} title={t(DIFF_KEY[d as Difficulty])}
					onclick={() => { beat = { ...beat, difficulty: d as Difficulty }; selectorsOpen = false; }}><span class="diff-bars" aria-hidden="true">{#each [0, 1, 2, 3] as b (b)}<span class="diff-bar" class:filled={b <= di} style:height={`${4 + b * 3}px`}></span>{/each}</span></button>
			{/each}
		</div>
		<button type="button" class="toggle icon-btn" class:on={beat.challenge} aria-pressed={beat.challenge}
			aria-label={t('songbeat.challenge')} title={t('songbeat.challenge')}
			onclick={() => { beat = { ...beat, challenge: !beat.challenge }; }}><Swords size={16} aria-hidden="true" /></button>
		<!-- 純音樂模式: the chart from the music alone (lyrics ignored) — same engine. -->
		<button type="button" class="toggle icon-btn music-only" class:on={beat.musicOnly} aria-pressed={beat.musicOnly}
			aria-label={t('songbeat.musicOnly')} title={t('songbeat.musicOnly')}
			onclick={() => { beat = { ...beat, musicOnly: !beat.musicOnly }; }}><AudioWaveform size={16} aria-hidden="true" /></button>
		<div class="seg" role="group" aria-label={t('songbeat.approach')}>
			{#each APPROACH_OPTIONS as a (a)}
				<button type="button" class:active={beat.approachSec === a} aria-pressed={beat.approachSec === a}
					onclick={() => { beat = { ...beat, approachSec: a }; }}>{a.toFixed(2).replace(/0$/, '')}s</button>
			{/each}
		</div>
		</div>
		<div class="sel-group sel-group-sliders" data-sel-group="tune">
		<label class="slider" aria-label={t('songbeat.calibration')}>
			<Crosshair size={16} aria-hidden="true" />
			<span class="slider-value">{beat.calibrationMs > 0 ? '+' : ''}{beat.calibrationMs}ms</span>
			<input type="range" min="-150" max="150" step="5" value={beat.calibrationMs} aria-label={t('songbeat.calibration')}
				oninput={(e) => { beat = { ...beat, calibrationMs: Number((e.currentTarget as HTMLInputElement).value) }; }} />
		</label>
		<button type="button" class="toggle" onclick={startCalibration}>{t('songbeat.calibrate')}</button>
		{#if calib}
			<div class="calib">
				<p class="diag">{calib.done ?? t('songbeat.calibrateHint')}</p>
				<button type="button" class="calib-pad" onpointerdown={calibTap} use:tapBounce>{t('songbeat.calibrateTap')}</button>
			</div>
		{/if}
		<label class="slider" aria-label={t('songbeat.volume')}>
			<Volume2 size={16} aria-hidden="true" />
			<input type="range" min="0" max="100" step="1" value={Math.round(tapCfg.synthVolume * 100)} aria-label={t('songbeat.volume')}
				oninput={(e) => { tapCfg = { ...tapCfg, synthVolume: Number((e.currentTarget as HTMLInputElement).value) / 100 }; }} />
		</label>
		</div>
		<!-- openmusic-academy-tap-to-define: the words this game is built on, tappable. -->
		<div class="sel-group" data-sel-group="words"><GlossaryChip id="bpm" /><GlossaryChip id="onset" /></div>
	</div>

	</div>
	{/if}
	<div class="lyric-strip" aria-hidden="true" data-strip={strip.kind}>{#if strip.kind === 'interlude'}<InterludeRing progress={strip.progress} remaining={strip.remaining} />{:else if strip.kind === 'line'}{strip.text}{/if}</div>

	{#if !track}
		<p class="ready">{t('songbeat.ready')}</p>
	{:else if analysis === 'analyzing' && !run}
		<p class="ready analyzing" role="status"><AudioWaveform size={18} aria-hidden="true" /> {t('songbeat.analyzing')}</p>
	{:else}
		<div class="skin-wrap" data-phase={phase} data-mode={gameMode} data-skin={effectiveSkin} style:filter={phase ? `hue-rotate(${(phase * 47) % 360}deg)` : undefined}>
		<!-- Skins (brief §2.3, Workstream F): Square is the default renderer; Round is
		     the circular variant; Highway is the four-lane field; Character-Catch
		     rains the lyric characters themselves. All are stateless — switching
		     preserves the run (Character-Catch parks its own chart family's run). -->
		{#if gameMode === 'circle' && circleL && run}
			<SongBeatCircleMode combo={stats?.combo ?? 0} layout={circleL} {run} {now} approachSec={beat.approachSec} {pops} {flash} onObjDown={objDown} onObjUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if gameMode === 'scan' && scanL && run}
			<SongBeatScanMode combo={stats?.combo ?? 0} layout={scanL} {run} {now} {pops} {flash} onObjDown={objDown} onObjUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if gameMode === 'taiko' && laneL && run}
			<SongBeatTaikoMode combo={stats?.combo ?? 0} layout={laneL} {run} {now} approachSec={beat.approachSec} {pops} {flash} keyLabels={laneKeys} donLabel={t('songbeat.taiko.don')} kaLabel={t('songbeat.taiko.ka')} onLaneDown={laneDown} onLaneUp={laneUp} groupLabel={t('nowplaying.game')} />
		{:else if gameMode === 'lane' && laneL && run}
			<SongBeatLaneMode combo={stats?.combo ?? 0} layout={laneL} {run} {now} approachSec={beat.approachSec} {pops} {flash} keyLabels={laneKeys} onLaneDown={laneDown} onLaneUp={laneUp} groupLabel={t('songbeat.mode.lane')} />
		{:else if gameMode === 'arrow' && laneL && run}
			<SongBeatArrowMode combo={stats?.combo ?? 0} layout={laneL} {run} {now} approachSec={beat.approachSec} {pops} {flash} keyLabels={laneKeys} dirLabels={[t('songbeat.arrow.left'), t('songbeat.arrow.down'), t('songbeat.arrow.up'), t('songbeat.arrow.right')]} onLaneDown={laneDown} onLaneUp={laneUp} groupLabel={t('nowplaying.game')} />
		{:else if traceOn}
			<SongBeatTraceSkin combo={stats?.combo ?? 0} notes={traceNotes} approachSec={beat.approachSec} halfWidth={run ? halfWidthFor(run) : TRACE_HALF_WIDTH[beat.difficulty]} {finger} {followY} pop={tracePop} flash={traceFlash} analysing={analysis === 'analyzing'} onTraceDown={traceDownH} onTraceMove={traceMoveH} onTraceUp={traceUpH} groupLabel={t('nowplaying.game')} />
		{:else if effectiveSkin === 'character-catch'}
			<SongBeatCharCatchSkin combo={stats?.combo ?? 0} chars={fallingChars} lanes={displayLanes} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if beat.skin === 'rain'}
			<SongBeatRainSkin combo={stats?.combo ?? 0} notes={fallingNotes} lanes={displayLanes} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if beat.skin === 'pulse'}
			<SongBeatPulseSkin combo={stats?.combo ?? 0} pads={displayPads} {laneOf} {nextNote} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if beat.skin === 'highway'}
			<SongBeatHighwaySkin combo={stats?.combo ?? 0} notes={fallingNotes} lanes={displayLanes} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else if beat.skin === 'round'}
			<SongBeatRoundSkin combo={stats?.combo ?? 0} pads={displayPads} {laneOf} {nextNote} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{:else}
			<SongBeatSquareSkin combo={stats?.combo ?? 0} pads={displayPads} {laneOf} {nextNote} {pops} {flash} approachSec={beat.approachSec} onPadDown={padDown} onPadUp={padUp} groupLabel={t('nowplaying.game')} />
		{/if}
		</div>
	{/if}

	<!-- Results (§5.4): inside the tab, never a modal over the music. -->
	{#if endState && stats && !cardClosed}
		<div class="results" role="status">
			{#if track}<div class="r-song">{names.dnTitle(track.title, track.artist)} — {names.dnArtist(track.artist)} · {t(DIFF_KEY[beat.difficulty])} · {gameMode === 'classic' ? t(skinDef(effectiveSkin).labelKey) : t(GAME_MODES.find((m) => m.id === gameMode)?.labelKey ?? 'songbeat.mode')}</div>{/if}
			{#if endState === 'failed'}
				<div class="r-grade fail">{t('songbeat.gameOver')}</div>
				<div class="r-line">{t('songbeat.completed', { pct: stats.total ? Math.round((stats.settled / stats.total) * 100) : 0 })}</div>
			{:else}
				<div class="r-grade">{stats.grade}</div>
			{/if}
			<div class="r-score">{stats.score.toLocaleString()}</div>
			<div class="r-line">
				{t('songbeat.accuracy')} {(stats.accuracy * 100).toFixed(2)}% · {t('songbeat.maxCombo')} {stats.maxCombo}{#if stats.allPerfect} · <span class="fc">ALL PERFECT</span>{:else if stats.fullCombo} · <span class="fc">{t('songbeat.fullCombo')}</span>{/if}
			</div>
			{#if gameMode === 'classic' && effectiveSkin === 'character-catch'}
				<!-- Skin D's signature number (addendum §3): per-character catch accuracy —
				     the core accuracy over target characters, under its own name. -->
				<div class="r-line">{t('songbeat.charAccuracy')} {Math.round(stats.accuracy * 100)}%</div>
			{/if}
			<div class="r-counts">
				<span class="perfect">{t('songbeat.perfect')} {stats.counts.perfect}</span>
				<span class="great">{t('songbeat.great')} {stats.counts.great}</span>
				<span class="good">{t('songbeat.good')} {stats.counts.good}</span>
				<span class="miss">{t('songbeat.miss')} {stats.counts.miss}</span>
			</div>
			{#if stats.early + stats.late > 0}
				<div class="r-line">{t('songbeat.early')} {stats.early} · {t('songbeat.late')} {stats.late} · {stats.meanDeltaMs > 0 ? '+' : ''}{stats.meanDeltaMs}ms</div>
			{/if}
			{#if best}
				<div class="r-line best">{t('songbeat.best')} {best.score.toLocaleString()}{#if newBest && endState === 'complete'} · {t('songbeat.newRecord')}{#if prevBestScore !== null} +{(stats.score - prevBestScore).toLocaleString()}{/if}{:else if prevBestScore !== null && endState === 'complete'} · −{(prevBestScore - stats.score).toLocaleString()}{/if}</div>
			{/if}
			<div class="r-actions">
				<button type="button" class="r-btn primary" aria-label={t('songbeat.playAgain')} title={t('songbeat.playAgain')} onclick={playAgain} use:tapBounce><RotateCcw size={18} /></button>
				<button type="button" class="r-btn" aria-label={t('nowplaying.next')} title={t('nowplaying.next')} onclick={() => player.next()} use:tapBounce><SkipForward size={18} /></button>
				{#if endState === 'failed'}
					<button type="button" class="r-btn" aria-label={t('songbeat.keepListening')} title={t('songbeat.keepListening')} onclick={keepListening} use:tapBounce><Headphones size={18} /></button>
				{:else}
					<button type="button" class="r-btn" aria-label={t('songbeat.backToLyrics')} title={t('songbeat.backToLyrics')} onclick={() => onExit?.()} use:tapBounce><MicVocal size={18} /></button>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.game { display: flex; flex-direction: column; gap: 10px; padding: 10px 2px 14px; position: relative; }
	.hud { display: flex; align-items: baseline; justify-content: space-between; min-height: 22px; padding-inline-end: 50px; }
	/* quick-261122-npfix: the scroll-lock toggle — top corner, 44×44 hit box (DESIGN.md minimum);
	   the HUD reserves 50px at its end so the score never sits under it. */
	.lock-toggle { position: absolute; top: 2px; inset-inline-end: 2px; width: 44px; height: 44px; display: grid; place-items: center; padding: 0; border-radius: 50%; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); color: var(--color-text-muted); cursor: pointer; z-index: 2; }
	.lock-toggle.on { background: var(--color-accent, #00c2b8); border-color: var(--color-accent, #00c2b8); color: #04211f; }
	.hud-left { font-size: 12px; color: var(--color-text-muted); letter-spacing: 0.04em; }
	.hud-combo { font-size: 14px; font-weight: 700; color: var(--color-accent, #00c2b8); }
	.hud-score { font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; }
	.hp { height: 5px; border-radius: 3px; background: var(--color-surface-2); overflow: hidden; }
	.hp.soul { position: relative; height: 7px; overflow: visible; }
	.hp.soul .hp-fill { background: #f5b301; }
	.norma { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--color-text); border-radius: 1px; }
	.hp-fill { height: 100%; background: var(--color-accent, #00c2b8); border-radius: 3px; transition: width 0.18s linear; }
	.lyric-strip { min-height: 20px; text-align: center; font-size: 14px; color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.skin-wrap { transition: filter 0.6s ease; }
	.ready.analyzing { display: flex; align-items: center; justify-content: center; gap: 8px; }
	.toggle.music-only.on { background: var(--color-accent, #00c2b8); border-color: var(--color-accent, #00c2b8); color: #04211f; }
	.ready { text-align: center; color: var(--color-text-muted); font-size: 13px; padding: 18px 8px; }
	/* quick-261224-selector-wrap (Hector iPad fullscreen screenshot: selector
	   row squeezed/clipped edge-to-edge). Grouped rows wrap, never squeeze:
	   mode(+skin) / difficulty+speed / calibration+volume. NO STRETCH. */
	.toolbar { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
	.sel-group { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; min-width: 0; }
	.sel-group .seg { flex: 0 1 auto; max-width: 100%; }
	.sel-group .calib { flex: 1 1 100%; min-width: 0; }
	.seg { display: inline-flex; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); border-radius: 999px; overflow: hidden; }
	.seg button { padding: 6px 10px; min-height: 44px; font-size: 12px; background: transparent; color: var(--color-text-muted); border: 0; cursor: pointer; }
	.seg button.active { background: var(--color-accent, #00c2b8); color: #04211f; font-weight: 700; }
	/* Skin D unavailable on a no-lyrics song (addendum §2): the selector entry dims
	   and refuses the tap; its title carries the honest reason. */
	.seg button:disabled { opacity: 0.45; cursor: not-allowed; }
	.toggle { padding: 6px 12px; min-height: 44px; font-size: 12px; border-radius: 999px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: transparent; color: var(--color-text-muted); cursor: pointer; }
	.toggle.on { background: #e5484d; border-color: #e5484d; color: #fff; font-weight: 700; }
	/* Workstream H: icon-only toolbar buttons keep the seg/toggle geometry (NO STRETCH —
	   fixed padding box, glyph centred, content never resizes the control). */
	.seg button.icon-btn, .toggle.icon-btn { display: inline-grid; place-items: center; min-width: 44px; min-height: 44px; line-height: 0; }
	.toggle.icon-btn { padding: 6px 10px; }
	.diff-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 13px; }
	.diff-bar { width: 3px; border-radius: 1px; background: currentColor; opacity: 0.25; }
	.diff-bar.filled { opacity: 1; }
	.slider { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--color-text-muted); flex: 1 1 200px; min-width: 0; min-height: 44px; }
	.slider input { flex: 1 1 auto; width: auto; min-width: 110px; accent-color: var(--color-accent, #00c2b8); }
	.slider-value { flex: none; font-variant-numeric: tabular-nums; }
	.results { border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); border-radius: 14px; padding: 16px; text-align: center; display: flex; flex-direction: column; gap: 6px; align-items: center; }
	.r-grade { font-size: 44px; font-weight: 900; line-height: 1; color: var(--color-accent, #00c2b8); }
	.r-grade.fail { font-size: 24px; color: #e5484d; }
	.r-score { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; }
	.r-line { font-size: 13px; color: var(--color-text-muted); }
	.r-line.best { color: var(--color-text); }
	.r-counts { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; }
	.r-counts .perfect { color: var(--color-accent, #00c2b8); }
	.r-counts .miss { color: #e5484d; }
	.r-actions { display: flex; gap: 8px; margin-top: 6px; }
	.r-btn { padding: 9px 16px; border-radius: 999px; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: transparent; color: var(--color-text); font-size: 13px; cursor: pointer; }
	.r-btn.primary { background: var(--color-accent, #00c2b8); border-color: var(--color-accent, #00c2b8); color: #04211f; font-weight: 700; }
	.selectors-toggle { width: 44px; height: 44px; flex: none; display: grid; place-items: center; border-radius: 50%; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); color: var(--color-text-muted); cursor: pointer; }
	.selectors-toggle.on { background: var(--color-accent, #00c2b8); color: #04211f; }
	.upnext-toggle { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); color: var(--color-text-muted); cursor: pointer; }
	.upnext-toggle.on { background: var(--color-accent, #00c2b8); color: #04211f; }
	.selectors { border: 1px solid var(--color-border, rgba(255,255,255,0.14)); border-radius: 14px; padding: 10px; display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; width: 100%; max-width: min(880px, 100%); margin-inline: auto; min-width: 0; }
	.selectors .diag { margin: 0; font-size: 11px; color: var(--color-text-muted); }
	.fullscreen-toggle { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; border: 1px solid var(--color-border, rgba(255,255,255,0.14)); background: var(--color-surface-2); color: var(--color-text-muted); cursor: pointer; flex: none; }
	.fullscreen-toggle.on { background: var(--color-accent, #00c2b8); color: #04211f; }
	/* quick-261223-fullscreen: immersive = the whole viewport is the game
	   (osu field). Same root, CSS only — no remount, run state untouched.
	   Above Now Playing chrome (z 50) and its loader (z 60); safe-area
	   padding; theme background letterboxes, playfield centred, NO STRETCH. */
	.game.immersive, .game:fullscreen { position: fixed; inset: 0; z-index: 80; background: var(--color-bg); padding: calc(10px + env(safe-area-inset-top)) calc(14px + env(safe-area-inset-right)) calc(14px + env(safe-area-inset-bottom)) calc(14px + env(safe-area-inset-left)); overflow: hidden; }
	.game.immersive .skin-wrap, .game:fullscreen .skin-wrap { flex: 1; min-height: 0; width: 100%; max-width: min(1100px, 100%); margin-inline: auto; display: flex; align-items: center; justify-content: center; }
	.game.immersive .skin-wrap > :global(*), .game:fullscreen .skin-wrap > :global(*) { width: 100%; max-height: 100%; }
	.game.immersive .hud, .game:fullscreen .hud { width: 100%; max-width: min(1100px, 100%); margin-inline: auto; }
	.game.immersive .lyric-strip, .game:fullscreen .lyric-strip { width: 100%; max-width: min(1100px, 100%); margin-inline: auto; }
	/* %-geometry fields grow to the full immersive height (notes/judge are
	   percentage-seated at every height — quick-261223-goat converted the
	   last px-geometry skins, so ALL fields are full-height now). */
	.game.immersive .skin-wrap[data-mode='lane'] > :global(.field), .game:fullscreen .skin-wrap[data-mode='lane'] > :global(.field),
	.game.immersive .skin-wrap[data-mode='arrow'] > :global(.field), .game:fullscreen .skin-wrap[data-mode='arrow'] > :global(.field) { height: 100%; }
	.game.immersive .skin-wrap[data-mode='circle'] > :global(.field), .game:fullscreen .skin-wrap[data-mode='circle'] > :global(.field),
	.game.immersive .skin-wrap[data-mode='scan'] > :global(.field), .game:fullscreen .skin-wrap[data-mode='scan'] > :global(.field) { width: auto; height: 100%; max-height: 100%; max-width: 100%; margin-inline: auto; }
	.game.immersive .skin-wrap :global(.pad), .game:fullscreen .skin-wrap :global(.pad) { height: clamp(104px, 20dvh, 190px); }
	.game.immersive .skin-wrap :global(.pulse-stage), .game:fullscreen .skin-wrap :global(.pulse-stage) { width: min(48dvh, 440px); height: min(48dvh, 440px); }
	/* quick-261223-goat: highway/rain/char-catch are %-geometry now — full
	   height in fullscreen like every other skin, judgment aligned by %. */
	.game.immersive .skin-wrap[data-skin='highway'] > :global(.field), .game:fullscreen .skin-wrap[data-skin='highway'] > :global(.field),
	.game.immersive .skin-wrap[data-skin='rain'] > :global(.rain-field), .game:fullscreen .skin-wrap[data-skin='rain'] > :global(.rain-field),
	.game.immersive .skin-wrap[data-skin='character-catch'] > :global(.field), .game:fullscreen .skin-wrap[data-skin='character-catch'] > :global(.field) { height: 100%; }
	/* quick-261223-goat: osu-style dimmed cover backdrop in fullscreen.
	   Transform/opacity only, no glass, sits behind everything. */
	.game.immersive::before, .game:fullscreen::before { content: ''; position: absolute; inset: 0; background-image: var(--sb-cover); background-size: cover; background-position: center; opacity: 0.16; filter: blur(2px) saturate(1.2); pointer-events: none; }
	.game.immersive > *, .game:fullscreen > * { position: relative; z-index: 1; }
	/* The definition sheet lives outside the fullscreen element, so its entry hides there too. */
	.game:fullscreen [data-sel-group='words'] { display: none; }
	.game.immersive > .lock-toggle, .game:fullscreen > .lock-toggle { position: absolute; z-index: 2; }
	/* quick-261223-goat: resume countdown + calibration pad + results reveal. */
	.resume-count { position: absolute; inset: 0; display: grid; place-items: center; font-size: 96px; font-weight: 900; color: var(--color-accent, #00c2b8); z-index: 5; pointer-events: none; text-shadow: 0 4px 32px rgba(0,0,0,0.6); }
	.calib { display: flex; flex-direction: column; gap: 8px; align-items: stretch; }
	.calib-pad { min-height: 72px; border-radius: 14px; border: 2px dashed var(--color-accent, #00c2b8); background: transparent; color: var(--color-text); font-size: 18px; font-weight: 800; cursor: pointer; touch-action: none; }
	.results { animation: sb-results-in 0.45s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
	.r-grade { animation: sb-grade-in 0.6s cubic-bezier(0.2, 1.6, 0.4, 1) both; }
	.r-song { font-size: 12px; color: var(--color-text-muted); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.fc { color: var(--color-accent, #00c2b8); font-weight: 800; }
	@keyframes sb-results-in { from { opacity: 0; transform: translateY(14px) scale(0.98); } to { opacity: 1; transform: none; } }
	@keyframes sb-grade-in { from { opacity: 0; transform: scale(1.8); } to { opacity: 1; transform: scale(1); } }
	.err-meter { position: relative; height: 10px; max-width: 320px; width: 100%; margin-inline: auto; border-bottom: 1px solid var(--color-border, rgba(255,255,255,0.14)); }
	.err-centre { position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--color-accent, #00c2b8); }
	.err-tick { position: absolute; top: 1px; width: 2px; height: 8px; margin-left: -1px; background: var(--color-text); border-radius: 1px; }
	@media (prefers-reduced-motion: reduce) {
		.results, .r-grade { animation: none; }
		.skin-wrap { transition: none; }
	}
</style>
