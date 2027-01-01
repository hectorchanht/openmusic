// App settings (Svelte 5 runes singleton). Standalone — imports nothing from
// player/library to avoid circular deps. Persisted to localStorage, SSR-guarded.
import { browser } from '$app/environment';
import type { SourceId } from '$lib/sources/types';
import { detectAppLang, type AppLang } from '$lib/i18n';
// WR-10: defaults.ts is the SINGLE source of truth — class-field init, load() fallbacks,
// and the reset-group methods all read the same consts (the header in defaults.ts promises
// exactly this). Never duplicate a default literal here.
import {
	DEFAULTS,
	GENERAL_DEFAULTS,
	APPEARANCE_DEFAULTS,
	TRANSLATION_DEFAULTS,
	PLAYBACK_DEFAULTS,
	UPNEXT_DEFAULTS,
	PACK_CONTEXTS,
	VIDEO_QUALITIES,
	HOME_DEFAULTS,
	SYNC_DEFAULTS,
	type UpnextMode,
	type TapUpnextMode,
	type UpnextSettingKey,
	type VideoQuality,
	type QueueContext,
	type SyncItems,
	SWIPE_ACTS,
	type SwipeMap
} from '$lib/config/defaults';
// quick-261023-perks: pure config module (no store imports) — the LEAF invariant holds.
// Used only to demote supporter themes when the status is gone.
import { isSupporter } from '$lib/config/sponsored';
// Pure util (no DOM/browser/store imports) — settings stays a LEAF store. Used by
// applyTheme() to derive --color-primary-hover from the chosen accent (UX-07 root-cause fix).
import { darken, onColor, focusColor } from '$lib/services/color';
import { CHART_REGIONS, HOME_LAYOUT_VERSION, clampShelfSize, migrateDensity, migrateHomeLayout, migrateRegionShelves,
	migrateAudioEntrances, type ChartRegion, type HomeDensity, type HomeLandingTab, type HomeSectionId } from '$lib/services/home-layout';
// quick-261006-mnu: pure catalog + order normalizer for the customizable TrackMenu grid.
// PURE (imports nothing from stores) — the LEAF invariant holds, same as home-layout above.
import { MENU_ACTIONS, normalizeMenuOrder, type MenuActionId } from '$lib/services/track-menu-order';
// quick-261116-perf: the haptics leaf util's enable seam — the store pushes the toggle
// into the util (load/apply/reset), never the reverse, so both stay leaf-shaped.
import { setHapticsEnabled } from '$lib/util/haptics';
import { cleanModel, engineOf, type AiEngineId } from '$lib/config/ai-engines';
import { VOICE_LANGS, type VoiceLangSetting } from '$lib/services/voice-intent';

export type LyricsLang =
	| 'off'
	// ju0: 'auto' means "follow settings.appLang at translation time" — resolved by
	// names.dn*/lyrics-translate effect via effectiveTarget(). Pre-existing bioLang has
	// always been ('auto' | LyricsLang); ju0 widens this union so all 4 per-part pickers
	// share the same shape (artistLang/titleLang/lyricsLang/lastfmLang).
	| 'auto'
	| 'zh-Hant'
	| 'zh-Hans'
	| 'en'
	| 'ja'
	| 'ko'
	| 'es'
	| 'fr'
	| 'de'
	| 'pt'
	| 'ru'
	| 'ar'
	| 'hi'
	| 'id'
	| 'it'
	| 'vi'
	| 'th'
	| 'tr';
export type TranslateMode = 'replace' | 'below';
export type DefaultQuality = 'auto' | 'lossless' | '320' | '128';
export type DefaultSource = 'auto' | SourceId;
/** UI theme. Light theme overrides surface/text/border tokens via `[data-theme='light']`
 *  in app.css; dark is the default (no data-theme attribute).
 *  quick-261023-perks: 'gold' + 'sakura' are SUPPORTER-EXCLUSIVE themes — warm and
 *  pink dark variants with their own signature primary (THEME_PRIMARY below). Gated
 *  by isSupporter(): the appearance page locks them for non-supporters, load()
 *  demotes a stored supporter theme back to dark when the status is gone, and
 *  applyTheme() carries the theme-owned primary so the look is complete. */
export type Theme = 'dark' | 'light' | 'gold' | 'sakura';

/** Supporter-exclusive themes (quick-261023-perks) — never selectable without status. */
export const SUPPORTER_THEMES: readonly Theme[] = ['gold', 'sakura'];

/** Signature primary per supporter theme (applied instead of the accent pick). */
export const THEME_PRIMARY: Partial<Record<Theme, string>> = {
	gold: '#d9a821',
	sakura: '#ef7fb4'
};

/** quick-261102-s0k: per-theme [--color-bg, --color-surface-2], used to pick a focus colour
 *  that clears 3:1 on both. KEEP IN SYNC with the theme blocks in src/app.css. */
export const THEME_SURFACES: Record<Theme, [string, string]> = {
	dark: ['#0b0b0f', '#1d1d27'],
	light: ['#f7f7fa', '#ececf2'],
	gold: ['#100c06', '#241b0e'],
	sakura: ['#120b10', '#261722']
};

const KEY = 'openmusic:settings:v1';
// (WR-10: the accent default lives in defaults.ts as GENERAL_DEFAULTS.accent / DEFAULT_ACCENT —
// the duplicate local const that used to shadow it was removed.)

/** Appearance-scale bounds (percent), shared by the store + the appearance settings UI.
 *  UX-03 / D-11: widened to 50–200. The clamp only WIDENS — previously-persisted 70–160
 *  values stay valid (clampInt re-clamps within the new, looser bounds). */
export const FONT_SCALE_MIN = 50;
export const FONT_SCALE_MAX = 200;
/** quick-260926-m72: lyricsAnchor bounds — percent of the visible lyrics band (0 top, 100 bottom). */
export const LYRICS_ANCHOR_MIN = 0;
export const LYRICS_ANCHOR_MAX = 100;
export const COVER_SCALE_MIN = 70;
export const COVER_SCALE_MAX = 150;
export const GRID_COLS_MIN = 2;
export const GRID_COLS_MAX = 5;

/** Coerce a persisted number into a safe integer in [min,max]; non-numbers → def. */
function clampInt(n: unknown, min: number, max: number, def: number): number {
	if (typeof n !== 'number' || !Number.isFinite(n)) return def;
	const f = Math.round(n);
	return f < min ? min : f > max ? max : f;
}

/** Source-language tags usable in a per-part skip whitelist (LyricsLang minus 'off'). */
export type SourceLang =
	| 'zh-Hant'
	| 'zh-Hans'
	| 'en'
	| 'ja'
	| 'ko'
	| 'es'
	| 'fr'
	| 'de'
	| 'pt'
	| 'it'
	| 'ru'
	| 'tr'
	| 'ar'
	| 'hi'
	| 'id'
	| 'vi'
	| 'th';

/**
 * quick-260919-2jo: the Chinese SCRIPT lock — force every displayed Chinese title / artist /
 * album into one script whatever the source returned. Deliberately its own 3-member union and
 * NOT `LyricsLang`: this is a script control, not a translation target, so 'en' / 'ja' / 'ko'
 * must be unrepresentable. The literal is repeated here rather than imported from
 * `$lib/services/zh-convert` (whose `ZhScript` is the 2-member subset) because `settings` is a
 * LEAF store — it imports nothing from the service/store layers, and this keeps it that way.
 */
export type ZhScriptSetting = 'auto' | 'off' | 'zh-Hant' | 'zh-Hans';
// zh-leak-openmusic-2026-12-13: 'auto' (the default) = follow appLang — zh-Hans UI → Simplified
// names, any other UI → Traditional (the old default target). Resolved ONLY by
// `zhLockTarget` ($lib/services/zh-ui-script) — no other reader interprets the raw value.

/**
 * quick-260919-l9e: the inline buttons a song row can show beside a song, BESIDES the ⋮ menu.
 * The ⋮ is deliberately NOT a member — it has its own `showRowMenu` boolean (quick-261010-sar),
 * because "always renders" stopped being true once long-press/right-click could open the menu.
 * With the ⋮ hidden AND no inline buttons, a row's actions still stay reachable via hold (touch)
 * or right-click (desktop) — which is what makes "none of them" a safe choice rather than a
 * dead-end row.
 */
export type RowAction = 'like' | 'download';
/** The canonical set AND the default left-to-right order. The settings control iterates this to
 *  show a disabled action in a stable place, and load() validates against it. One source of truth. */
export const ROW_ACTIONS: readonly RowAction[] = ['like', 'download'];

class Settings {
	/** UI-chrome language (separate from content translation; stays en/zh-Hant/zh-Hans). */
	appLang = $state<AppLang>(GENERAL_DEFAULTS.appLang);
	/** Per-part CONTENT translation targets (independent; reuse LyricsLang incl. ja/ko). */
	lyricsLang = $state<LyricsLang>(TRANSLATION_DEFAULTS.lyricsLang);
	/** Translate displayed ARTIST names to this language. */
	artistLang = $state<LyricsLang>(TRANSLATION_DEFAULTS.artistLang);
	/** Translate displayed SONG/ALBUM titles to this language. */
	titleLang = $state<LyricsLang>(TRANSLATION_DEFAULTS.titleLang);
	/** Translate Last.fm info (tags) to this language. */
	lastfmLang = $state<LyricsLang>(TRANSLATION_DEFAULTS.lastfmLang);
	/** Per-part skip whitelists: a text whose detected source ∈ list renders untouched. */
	artistSkip = $state<SourceLang[]>([...TRANSLATION_DEFAULTS.artistSkip]);
	titleSkip = $state<SourceLang[]>([...TRANSLATION_DEFAULTS.titleSkip]);
	lyricsSkip = $state<SourceLang[]>([...TRANSLATION_DEFAULTS.lyricsSkip]);
	lastfmSkip = $state<SourceLang[]>([...TRANSLATION_DEFAULTS.lastfmSkip]);
	/** Per-source enable map (ii6). Empty/absent → each adapter falls back to its
	 *  `enabledByDefault`. Explicit true/false overrides. Lets a user opt INTO 5sing
	 *  (`enabledByDefault: false`) without changing the adapter contract. */
	enabledSources = $state<Partial<Record<SourceId, boolean>>>({ ...PLAYBACK_DEFAULTS.enabledSources });
	/** Global up-next sourcing mode (Phase 17, QUEUE-03). Used when a context has no override
	 *  AND as the fallback for an unknown (`null`) context. Roadmap-locked default 'generated'. */
	upnextMode = $state<UpnextMode>(UPNEXT_DEFAULTS.mode);
	/** Per-context up-next sourcing overrides (D-01). Absent key → falls back to `upnextMode`.
	 *  Persisted (load/save) with a defensive parse mirroring `enabledSources`.
	 *  quick-260831-jtw: seeded from UPNEXT_DEFAULTS.perContext (album + artist + ranked packs → 'same-list'
	 *  since quick-261024-sets) instead of
	 *  the old bare `{}`, so a fresh install and a post-`resetPlayback()` install agree. WR-10:
	 *  the literal still lives only in defaults.ts. */
	upnextPerContext = $state<Partial<Record<UpnextSettingKey, UpnextMode>>>({
		...UPNEXT_DEFAULTS.perContext
	});
	/** Casual song-tap behaviour (quick-261103-tapsplice, Hector 2026-11-03): 'preserve'
	 * (default) splices a tapped song into the current queue; 'generate' rebuilds the
	 * upcoming tail from it. Played history is kept under both. Global — the per-context
	 * sourcing above governs list plays (Play / Shuffle buttons), not taps. */
	tapUpnext = $state<TapUpnextMode>(UPNEXT_DEFAULTS.tap);
	/** quick-261108-swp: per-direction swipe actions — player surfaces and list rows. */
	swipePlayer = $state<SwipeMap>({ ...PLAYBACK_DEFAULTS.swipePlayer });
	swipeRow = $state<SwipeMap>({ ...PLAYBACK_DEFAULTS.swipeRow });
	/** Bio (Last.fm artist bio) target language. `'auto'` = follow appLang; `'off'` = untranslated
	 * (the default since quick-260925-vtg); otherwise an explicit language (quick-260607-fnp;
	 * supersedes the f4y note). */
	bioLang = $state<'auto' | LyricsLang>(TRANSLATION_DEFAULTS.bioLang);
	translateMode = $state<TranslateMode>(TRANSLATION_DEFAULTS.translateMode);
	/** quick-260919-2jo: force displayed Chinese into ONE script. 'off' is a byte-for-byte no-op —
	 *  every `names.dn*` return value is unchanged. Default 'zh-Hant' since quick-260925-vtg. */
	zhScript = $state<ZhScriptSetting>(TRANSLATION_DEFAULTS.zhScript);
	/** Hide the auto-generated translation for lyrics lines that came from a `(...)` clause
	 *  split out of their parent (typically an embedded-translation in the original LRC).
	 *  Off by default → those lines render + translate like any other line. */
	lyricsHideParenTranslation = $state<boolean>(TRANSLATION_DEFAULTS.lyricsHideParenTranslation);
	/** Hide the parens-derived lines themselves (the LRC's embedded clause). When ON, only
	 *  the parent line shows; the parenthesised content is dropped from the rendered list.
	 *  Independent of lyricsHideParenTranslation — combine for "show plain English-only". */
	lyricsHideParenLines = $state<boolean>(TRANSLATION_DEFAULTS.lyricsHideParenLines);
	/** quick-261120-lsheet: identical-translation dedupe (see TRANSLATION_DEFAULTS). */
	lyricsDedupeIdentical = $state<boolean>(TRANSLATION_DEFAULTS.lyricsDedupeIdentical);
	/** conv-685: the picked AI engine. Requests read it through stores/ai-engine (keys live there). */
	aiEngine = $state<AiEngineId>(TRANSLATION_DEFAULTS.aiEngine);
	/** The model picked per engine (defaults.ts aiModels). */
	aiModels = $state<Record<string, string>>({ ...TRANSLATION_DEFAULTS.aiModels });
	/** quick-261120-furi: furigana ruby readings in Japanese lyrics (see TRANSLATION_DEFAULTS). */
	lyricsFurigana = $state<boolean>(TRANSLATION_DEFAULTS.lyricsFurigana);
	/** quick-261130-lytbar: lyrics-tab toolbar (timing row) shown — see TRANSLATION_DEFAULTS.
	 *  Read/written ONLY through lyric-offset's lyricSyncOpen/setLyricSyncOpen (one flag). */
	lyricsToolbar = $state<boolean>(TRANSLATION_DEFAULTS.lyricsToolbar);
	/** quick-261201-lyinterlude: countdown number inside the interlude ring (default OFF). */
	lyricsInterludeCountdown = $state<boolean>(TRANSLATION_DEFAULTS.lyricsInterludeCountdown);
	/** openmusic-academy-tap-to-define: section labels beside the lyrics (default OFF). */
	lyricsSectionLabels = $state<boolean>(TRANSLATION_DEFAULTS.lyricsSectionLabels);

	// --- appearance / per-part sizing (quick-260607-fnp) -----------------------------------
	// Percent scales (100 = today's size). Applied app-wide as CSS custom properties in
	// applyTheme(); `app.css :root` defaults to 1× so SSR / no-JS / returning users see no change.
	/** quick-260920-kxz: GLOBAL text scale, percent. Unlike the per-part scales below it does not
	 *  target one rule — it drives `--fs-app`, which multiplies the ROOT font-size, so every
	 *  rem-sized rule in the app moves at once and the per-part scales multiply on top of it. */
	fontScaleApp = $state<number>(APPEARANCE_DEFAULTS.fontScaleApp);
	/** Song/track TITLE font scale, percent (clamped 70–160). */
	fontScaleTitle = $state<number>(APPEARANCE_DEFAULTS.fontScaleTitle);
	/** ARTIST/subtitle font scale, percent (clamped 70–160). */
	fontScaleArtist = $state<number>(APPEARANCE_DEFAULTS.fontScaleArtist);
	/** LYRICS line font scale, percent (clamped 70–160). */
	fontScaleLyrics = $state<number>(APPEARANCE_DEFAULTS.fontScaleLyrics);
	/** quick-260926-m72: active lyric line position, percent of the visible lyrics band (clamped 0–100). */
	lyricsAnchor = $state<number>(APPEARANCE_DEFAULTS.lyricsAnchor);
	/** NOW-PLAYING title font scale, percent (clamped 70–160). Separate from fontScaleTitle
	 *  because NP base size is 1.5rem vs ~14px on list pages — same multiplier looks lopsided. */
	fontScaleNpTitle = $state<number>(APPEARANCE_DEFAULTS.fontScaleNpTitle);
	/** NOW-PLAYING artist font scale, percent (clamped 70–160). Separate from fontScaleArtist
	 *  for the same reason — NP artist baseline is 1rem vs ~12px on list pages. */
	fontScaleNpArtist = $state<number>(APPEARANCE_DEFAULTS.fontScaleNpArtist);
	/** Home COVER/tile size scale, percent (clamped 70–150). */
	coverScale = $state<number>(APPEARANCE_DEFAULTS.coverScale);
	/** Home fallback-grid COLUMN count (clamped 2–5; default 3 = today). */
	homeGridCols = $state<number>(APPEARANCE_DEFAULTS.homeGridCols);
	/** quick-260919-l9e: which inline buttons every SongRow shows, IN ORDER. The array IS the
	 *  left-to-right layout — reordering it reorders the buttons — so it is an ordered list, never
	 *  a set. A per-surface `actions` prop overrides it (Up Next must not grow a Download button
	 *  just because this is on); undefined means "follow the user". */
	rowActions = $state<RowAction[]>([...APPEARANCE_DEFAULTS.rowActions]);
	/** quick-261010-sar: whether song rows render the trailing ⋮ menu button. Default true. */
	showRowMenu = $state<boolean>(APPEARANCE_DEFAULTS.showRowMenu);
	/** quick-261006-mnu: the TrackMenu grid's visible actions, IN ORDER. The array IS the
	 *  layout (row-major, 4 columns) — reordering it reorders the grid. Actions the user hid
	 *  are simply absent; normalizeMenuOrder re-appends any missing catalog ids on load, so a
	 *  future new action can never vanish silently for existing users. */
	trackMenuOrder = $state<MenuActionId[]>([...MENU_ACTIONS]);
	// 32-D-02 (SUPERSEDES D-03's "default to the 128–160k band" rationale): the default is
	// now 'auto' — lossless on a positively-identified unmetered connection, '320' otherwise.
	// Every source ladder (QQ/JOOX/Kuwo) resolves this pref through ONE seam,
	// `sources/quality.ts` effectiveQuality, before any ladder reordering runs; higher and
	// lower tiers remain user-selectable by hand.
	// 32-D-04: the superseded comment's "128–160k" was simply wrong — the '128' rung selects
	// QQ's `song_play_url_standard`, MEASURED at 98 kbps.
	defaultQuality = $state<DefaultQuality>(PLAYBACK_DEFAULTS.defaultQuality);
	/** Quality used when DOWNLOADING (re-resolved at this tier); favours quality over speed. */
	downloadQuality = $state<DefaultQuality>(PLAYBACK_DEFAULTS.downloadQuality);
	defaultSource = $state<DefaultSource>(PLAYBACK_DEFAULTS.defaultSource);
	accent = $state<string>(GENERAL_DEFAULTS.accent);
	reduceMotion = $state<boolean>(GENERAL_DEFAULTS.reduceMotion);
	/** Include the `Song • Artist` title line in the Web Share payload (quick-260808-vzu). */
	shareIncludeTitle = $state<boolean>(GENERAL_DEFAULTS.shareIncludeTitle);
	/** quick-261116-perf: commit-tier haptic ticks on/off (default ON, light only). */
	haptics = $state<boolean>(GENERAL_DEFAULTS.haptics);
	/** quick-261116-carmode: show the Car Mode entry button on the home page. Default
	 *  OFF (Q5) — the button renders only when this is on. */
	showCarModeButton = $state<boolean>(GENERAL_DEFAULTS.showCarModeButton);
	/** quick-261122-voice: floating AI voice button visibility (default ON). */
	showVoiceButton = $state<boolean>(GENERAL_DEFAULTS.showVoiceButton);
	/** quick-261122-voice: spoken language for the voice button ('auto' | yue | cmn | en). */
	voiceLang = $state<VoiceLangSetting>(GENERAL_DEFAULTS.voiceLang);
	/** quick-261122-voice: read the voice action card aloud (default ON). */
	voiceReadAloud = $state<boolean>(GENERAL_DEFAULTS.voiceReadAloud);
	/** Light/dark theme. Default 'dark' (today's design). applyTheme() flips
	 *  the `data-theme` attribute on <html>. */
	theme = $state<Theme>(GENERAL_DEFAULTS.theme);
	autoExpandOnPlay = $state<boolean>(PLAYBACK_DEFAULTS.autoExpandOnPlay);
	/** quick-260831-k5y: render the resolved track's quality tag on the Now-Playing page.
	 *  Default lives in PLAYBACK_DEFAULTS.showQualityTag (ON since quick-260925-vtg,
	 *  re-confirmed by Hector 2026-11-17, quick-261117-srctag). */
	showQualityTag = $state<boolean>(PLAYBACK_DEFAULTS.showQualityTag);
	/** quick-261102-srcpill: render the current track's source pill before the quality
	 *  tag on the Now-Playing page. Default lives in PLAYBACK_DEFAULTS.showSourceTag
	 *  (OFF since quick-261117-srctag, Hector 2026-11-17 — showing it is the opt-in). */
	showSourceTag = $state<boolean>(PLAYBACK_DEFAULTS.showSourceTag);
	/** quick-261024-vid1: the Now Playing MV layer master switch + its height cap. The NP
	 *  quality menu and Settings → Playback write the SAME field (one setting, two surfaces). */
	videoEnabled = $state<boolean>(PLAYBACK_DEFAULTS.videoEnabled);
	videoQuality = $state<VideoQuality>(PLAYBACK_DEFAULTS.videoQuality);
	/** quick-260919-1we (D-7): the docked Nowbar shows the currently-sung lyric line INSTEAD of the
	 *  artist name. ON by default (PLAYBACK_DEFAULTS.nowbarLyrics) since quick-261117-vidlyr
	 *  (Hector 2026-11-17) — originally opt-in because it replaces on-screen information. */
	nowbarLyrics = $state<boolean>(PLAYBACK_DEFAULTS.nowbarLyrics);

	// --- home layout (quick-260606-w87) ---------------------------------------------
	// Every default here reproduces TODAY's home exactly, so a returning user with a v1
	// blob that has none of these fields loads with no visible change (non-destructive).
	/** Render order of the four discovery section groups (resolved via resolveSectionOrder). */
	homeSectionOrder = $state<string[]>([...HOME_DEFAULTS.homeSectionOrder]);
	/** Section ids the user has hidden (intersected with the known set at render). */
	homeHidden = $state<string[]>([...HOME_DEFAULTS.homeHidden]);
	/** Selected GENRE-tag subset (ordered — drives genre shelf order). quick-260919-hm1: the
	 *  default is now the FULL pool (every genre on). An existing install keeps its own selection
	 *  — load() only falls back to the default when the persisted value is missing/not an array. */
	homeTags = $state<string[]>([...HOME_DEFAULTS.homeTags]);
	/** Selected COUNTRY subset (ordered — drives country shelf order); default = curated set. */
	homeCountries = $state<string[]>([...HOME_DEFAULTS.homeCountries]);
	/** Main chart region (39-D-25). 'auto' is resolved at render by
	 *  resolveChartRegion(saved, appLang, navigator.language); load() allowlists the value. */
	homeChartRegion = $state<'auto' | ChartRegion>(HOME_DEFAULTS.homeChartRegion);
	/** Extra chart regions (ORDERED — drives the regions shelf order, like homeTags). */
	homeExtraRegions = $state<string[]>([...HOME_DEFAULTS.homeExtraRegions]);
	/** Selected chart genres (ORDERED — drives genre shelf order). An explicit [] is a real choice. */
	homeChartGenres = $state<string[]>([...HOME_DEFAULTS.homeChartGenres]);
	/** Tiles per shelf (clamped to [SHELF_MIN, SHELF_MAX] = [8,24] by clampShelfSize).
	 *  quick-260919-hm1: the DEFAULT is now 24 — the top of that range. An existing install is
	 *  untouched: the load() path below runs clampShelfSize over the PERSISTED number, so a saved
	 *  16 stays 16; only a blob with no homeShelfSize at all picks up the new default. */
	homeShelfSize = $state<number>(HOME_DEFAULTS.homeShelfSize);
	/** Which tab the app opens on at `/`. */
	homeLandingTab = $state<HomeLandingTab>(HOME_DEFAULTS.homeLandingTab);
	/** Home tile density. */
	homeDensity = $state<HomeDensity>(HOME_DEFAULTS.homeDensity);
	/** Per-section density OVERRIDE map (HOME-02 / D-07). Empty/absent → each section uses the
	 *  caller-supplied global default (the home page passes 'list'). A per-section entry flips
	 *  just that section to 'pile'/'grid'. Object-not-array load guard mirrors enabledSources;
	 *  values are migrated per-entry on load (quick-260618-goe). */
	homeSectionDensity = $state<Partial<Record<HomeSectionId, HomeDensity>>>({ ...HOME_DEFAULTS.homeSectionDensity });
	/** Show the search pill on home (default TRUE = today). */
	homeShowSearchPill = $state<boolean>(HOME_DEFAULTS.homeShowSearchPill);
	/** Show the Randomize button on home (default TRUE = today). */
	homeShowRandomize = $state<boolean>(HOME_DEFAULTS.homeShowRandomize);
	// quick-261020-sync: ACCOUNT-level cross-device sync item selection. Lives inside the
	// settings blob so the choice follows the user, but is NOT in the DEFAULTS aggregate —
	// no reset-group method may touch it (resetAppearance/resetGeneral/… are unchanged).
	syncItems = $state<SyncItems>({ ...SYNC_DEFAULTS.items });
	/** 39-D-40: persisted home-layout version. A PLAIN field, not $state: the UI never reads it —
	 *  it only gates the one-time layout migration in load() and is written by save(). */
	homeLayoutVersion: number = HOME_DEFAULTS.homeLayoutVersion;
	/** quick-261116-srchrank: persisted sources-defaults version. Same plain-field posture as
	 *  homeLayoutVersion — gates the one-time UGC-sources-off migration in load(). */
	sourcesDefaultsVersion: number = PLAYBACK_DEFAULTS.sourcesDefaultsVersion;
	/** zh-leak-openmusic-2026-12-13: one-shot marker for the zhScript 'zh-Hant' → 'auto' default
	 *  migration (same shape as sourcesDefaultsVersion). */
	zhScriptDefaultsVersion: number = TRANSLATION_DEFAULTS.zhScriptDefaultsVersion;

	private loaded = false;

	/** Preferred source for dedupe tie-break (undefined = no preference). */
	get preferredSource(): SourceId | undefined {
		return this.defaultSource === 'auto' ? undefined : this.defaultSource;
	}

	load() {
		if (this.loaded || !browser) return;
		this.loaded = true;
		let migrated = false;
		try {
			const raw = localStorage.getItem(KEY);
			if (raw) {
				const v = JSON.parse(raw) as Partial<Settings>;
				// First-visit-only auto-detect: if no appLang was ever saved, infer it from
				// the browser; otherwise the saved choice always wins. (browser-guarded above.)
				this.appLang = (v.appLang as AppLang) ?? detectAppLang(navigator.language);
				// WR-10: every load() fallback reads the SAME defaults.ts consts as the class-field
				// init and the reset-group methods — never a duplicated literal.
				this.lyricsLang = (v.lyricsLang as LyricsLang) ?? TRANSLATION_DEFAULTS.lyricsLang;
				// Names default to NO translation (quick-260607-f4y): the legacy `nameLang`
				// migration is intentionally dropped so returning users are NOT auto-translated.
				// Only an explicit per-part `artistLang`/`titleLang` opts back in.
				this.artistLang = (v.artistLang as LyricsLang) ?? TRANSLATION_DEFAULTS.artistLang;
				this.titleLang = (v.titleLang as LyricsLang) ?? TRANSLATION_DEFAULTS.titleLang;
				this.lastfmLang = (v.lastfmLang as LyricsLang) ?? TRANSLATION_DEFAULTS.lastfmLang;
				// quick-260925-vtg — an absent key reads defaults.ts, not a literal (WR-10); a
				// persisted `[]` still wins (Array.isArray).
				this.artistSkip = Array.isArray(v.artistSkip)
					? (v.artistSkip as SourceLang[])
					: [...TRANSLATION_DEFAULTS.artistSkip];
				this.titleSkip = Array.isArray(v.titleSkip) ? (v.titleSkip as SourceLang[]) : [...TRANSLATION_DEFAULTS.titleSkip];
				this.lyricsSkip = Array.isArray(v.lyricsSkip)
					? (v.lyricsSkip as SourceLang[])
					: [...TRANSLATION_DEFAULTS.lyricsSkip];
				this.lastfmSkip = Array.isArray(v.lastfmSkip)
					? (v.lastfmSkip as SourceLang[])
					: [...TRANSLATION_DEFAULTS.lastfmSkip];
				this.enabledSources =
					v.enabledSources && typeof v.enabledSources === 'object' && !Array.isArray(v.enabledSources)
						? (v.enabledSources as Partial<Record<SourceId, boolean>>)
						: { ...PLAYBACK_DEFAULTS.enabledSources };
				// quick-261116-srchrank — one-time UGC-off migration (Hector 2026-11-16). Unlike
				// upnextPerContext (jtw: persisted = explicit choice, no migration), a persisted
				// enabledSources map is mostly AUTO-SAVED defaults — save() writes the whole map
				// on any settings change, so its `true`s are rarely deliberate. The version marker
				// keeps this one-shot: a user who re-enables a source afterwards is never
				// re-migrated. Absent / non-number = 0 (every pre-srchrank blob).
				const srcVer = typeof v.sourcesDefaultsVersion === 'number' ? v.sourcesDefaultsVersion : 0;
				if (srcVer < PLAYBACK_DEFAULTS.sourcesDefaultsVersion) {
					for (const id of Object.keys(PLAYBACK_DEFAULTS.enabledSources) as SourceId[]) {
						if (PLAYBACK_DEFAULTS.enabledSources[id] === false) this.enabledSources[id] = false;
					}
					migrated = true;
				}
				this.sourcesDefaultsVersion = PLAYBACK_DEFAULTS.sourcesDefaultsVersion;
				// Up-next sourcing (Phase 17). perContext: same object-not-array guard as
				// enabledSources (T-17-01 — malformed → safe defaults); mode validated against the
				// 2-value union, else the global default.
				// quick-260831-jtw: MERGE over UPNEXT_DEFAULTS.perContext rather than replacing it,
				// so an absent key (or a malformed blob) picks up the album/artist/pack → 'same-list' default
				// instead of silently falling through to the global 'generated'.
				// DECISION (quick-260831-jtw) — a persisted per-context value WINS; there is NO
				// migration. A key can only be in here because the user tapped that segment in
				// Settings → Playback (or hit reset), i.e. it is an explicit choice, and silently
				// overwriting it is worse than a rare stale preference the user can change in one
				// tap. A one-shot migration would also need its own persisted version marker —
				// without one it re-applies on every load and makes artist='same-list' impossible
				// to select. So a user who deliberately pinned artist to 'same-list' keeps it.
				this.upnextPerContext = {
					...UPNEXT_DEFAULTS.perContext,
					...(v.upnextPerContext && typeof v.upnextPerContext === 'object' && !Array.isArray(v.upnextPerContext)
						? (v.upnextPerContext as Partial<Record<UpnextSettingKey, UpnextMode>>)
						: {})
				};
				this.upnextMode =
					v.upnextMode === 'same-list' || v.upnextMode === 'generated'
						? v.upnextMode
						: UPNEXT_DEFAULTS.mode;
				this.tapUpnext =
					v.tapUpnext === 'generate' || v.tapUpnext === 'preserve'
						? v.tapUpnext
						: UPNEXT_DEFAULTS.tap;
				this.swipePlayer = readSwipeMap(v.swipePlayer, PLAYBACK_DEFAULTS.swipePlayer);
				this.swipeRow = readSwipeMap(v.swipeRow, PLAYBACK_DEFAULTS.swipeRow);
				this.bioLang = (v.bioLang as 'auto' | LyricsLang) ?? TRANSLATION_DEFAULTS.bioLang;
				// Appearance scales (fnp): clamp to safe bounds; absent → the defaults.ts values.
				// quick-260920-kxz / T-kxz-01 (tampering): same clamp as every sibling scale. A
				// tampered 0 or 10000 here would make the WHOLE app unreadable (it is the root
				// multiplier), so the bounds are what keeps Settings itself reachable to undo it.
				this.fontScaleApp = clampInt(v.fontScaleApp, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleApp);
				this.fontScaleTitle = clampInt(v.fontScaleTitle, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleTitle);
				this.fontScaleArtist = clampInt(v.fontScaleArtist, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleArtist);
				this.fontScaleLyrics = clampInt(v.fontScaleLyrics, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleLyrics);
				this.lyricsAnchor = clampInt(v.lyricsAnchor, LYRICS_ANCHOR_MIN, LYRICS_ANCHOR_MAX, APPEARANCE_DEFAULTS.lyricsAnchor);
				this.fontScaleNpTitle = clampInt(v.fontScaleNpTitle, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleNpTitle);
				this.fontScaleNpArtist = clampInt(v.fontScaleNpArtist, FONT_SCALE_MIN, FONT_SCALE_MAX, APPEARANCE_DEFAULTS.fontScaleNpArtist);
				this.coverScale = clampInt(v.coverScale, COVER_SCALE_MIN, COVER_SCALE_MAX, APPEARANCE_DEFAULTS.coverScale);
				this.homeGridCols = clampInt(v.homeGridCols, GRID_COLS_MIN, GRID_COLS_MAX, APPEARANCE_DEFAULTS.homeGridCols);
				// quick-260919-l9e / T-l9e-01 (tampering): localStorage is user/extension-writable.
				// DELIBERATE ASYMMETRY — do not "fix" this into a single fallback: a valid but EMPTY
				// array SURVIVES (it means "no inline buttons", a legitimate choice — the ⋮ is
				// unconditional so the row can never become unreachable), while a NON-array is
				// replaced by the default. Unknown and duplicate members are DROPPED rather than
				// poisoning the order.
				this.rowActions = Array.isArray(v.rowActions)
					? (v.rowActions as unknown[]).filter(
							(x, i, a): x is RowAction => ROW_ACTIONS.includes(x as RowAction) && a.indexOf(x) === i
						)
					: [...APPEARANCE_DEFAULTS.rowActions];
				// quick-261010-sar: the ⋮ toggle. Same tamper posture as the booleans below —
				// only an explicit boolean wins, anything else falls back to the default.
				this.showRowMenu =
					typeof v.showRowMenu === 'boolean' ? v.showRowMenu : APPEARANCE_DEFAULTS.showRowMenu;
				// quick-261006-mnu: same T-l9e-01 posture as rowActions above — localStorage is
				// user/extension-writable. normalizeMenuOrder keeps known ids in saved order,
				// drops unknowns/dupes, and appends missing catalog ids (forward-compat).
				this.trackMenuOrder = normalizeMenuOrder(v.trackMenuOrder);
				this.translateMode = (v.translateMode as TranslateMode) ?? TRANSLATION_DEFAULTS.translateMode;
				// quick-260919-2jo / T-2jo-02: VALIDATED against the union, not cast. A tampered or
				// stale `openmusic:settings:v1` must never hand a garbage token to lockScriptSync's
				// direction dispatch — anything that is not a valid union member falls back to the
				// default (the upnextMode guard's shape, not translateMode's bare cast).
				// quick-260925-vtg — 'off' is a real persisted choice (and the pre-vtg default), so it
				// must pass the guard now that the default is 'zh-Hant'; only absent/garbage falls to
				// the default.
				this.zhScript =
					v.zhScript === 'auto' || v.zhScript === 'off' || v.zhScript === 'zh-Hant' || v.zhScript === 'zh-Hans'
						? v.zhScript
						: TRANSLATION_DEFAULTS.zhScript;
				// zh-leak-openmusic-2026-12-13 — one-time 'zh-Hant' → 'auto' migration. save() writes
				// the whole blob on ANY settings change, so a persisted 'zh-Hant' is almost always the
				// auto-saved old default, not a pick (the srchrank argument). 'auto' resolves to zh-Hant
				// for every non-zh-Hans UI, so only a Simplified UI sees a change — its names now match
				// it. The marker keeps it one-shot: a later explicit 繁體中文 pick is never re-migrated.
				const zhVer = typeof v.zhScriptDefaultsVersion === 'number' ? v.zhScriptDefaultsVersion : 0;
				if (zhVer < TRANSLATION_DEFAULTS.zhScriptDefaultsVersion) {
					if (this.zhScript === 'zh-Hant') this.zhScript = 'auto';
					migrated = true;
				}
				this.zhScriptDefaultsVersion = TRANSLATION_DEFAULTS.zhScriptDefaultsVersion;
				// Booleans: an explicit persisted boolean wins; anything else (absent/tampered)
				// falls back to the defaults.ts const (same single-source rule as above).
				this.lyricsHideParenTranslation =
					typeof v.lyricsHideParenTranslation === 'boolean'
						? v.lyricsHideParenTranslation
						: TRANSLATION_DEFAULTS.lyricsHideParenTranslation;
				this.lyricsHideParenLines =
					typeof v.lyricsHideParenLines === 'boolean'
						? v.lyricsHideParenLines
						: TRANSLATION_DEFAULTS.lyricsHideParenLines;
				this.aiEngine = engineOf(v.aiEngine)?.id ?? TRANSLATION_DEFAULTS.aiEngine;
				this.aiModels = Object.fromEntries(
					Object.entries(v.aiModels ?? {}).filter(([k, m]) => engineOf(k.split(':')[0])?.models && cleanModel(m))
				) as Record<string, string>;
				this.lyricsDedupeIdentical =
					typeof v.lyricsDedupeIdentical === 'boolean'
						? v.lyricsDedupeIdentical
						: TRANSLATION_DEFAULTS.lyricsDedupeIdentical;
				this.lyricsFurigana =
					typeof v.lyricsFurigana === 'boolean' ? v.lyricsFurigana : TRANSLATION_DEFAULTS.lyricsFurigana;
				this.lyricsToolbar =
					typeof v.lyricsToolbar === 'boolean' ? v.lyricsToolbar : TRANSLATION_DEFAULTS.lyricsToolbar;
				this.lyricsInterludeCountdown =
					typeof v.lyricsInterludeCountdown === 'boolean'
						? v.lyricsInterludeCountdown
						: TRANSLATION_DEFAULTS.lyricsInterludeCountdown;
				this.lyricsSectionLabels =
					typeof v.lyricsSectionLabels === 'boolean'
						? v.lyricsSectionLabels
						: TRANSLATION_DEFAULTS.lyricsSectionLabels;
				this.defaultQuality = (v.defaultQuality as DefaultQuality) ?? PLAYBACK_DEFAULTS.defaultQuality;
				this.downloadQuality = (v.downloadQuality as DefaultQuality) ?? PLAYBACK_DEFAULTS.downloadQuality;
				this.defaultSource = (v.defaultSource as DefaultSource) ?? PLAYBACK_DEFAULTS.defaultSource;
				this.accent = (v.accent as string) ?? GENERAL_DEFAULTS.accent;
				this.reduceMotion =
					typeof v.reduceMotion === 'boolean' ? v.reduceMotion : GENERAL_DEFAULTS.reduceMotion;
				// T-vzu-01: localStorage is tamperable, so only an explicit boolean wins — a truthy
				// string like 'yes' must NOT flip the share payload shape (quick-260808-vzu).
				this.shareIncludeTitle =
					typeof v.shareIncludeTitle === 'boolean' ? v.shareIncludeTitle : GENERAL_DEFAULTS.shareIncludeTitle;
				// quick-261116-perf: same explicit-boolean guard as shareIncludeTitle.
				this.haptics = typeof v.haptics === 'boolean' ? v.haptics : GENERAL_DEFAULTS.haptics;
				setHapticsEnabled(this.haptics);
				// quick-261116-carmode: same explicit-boolean guard as haptics.
				this.showCarModeButton =
					typeof v.showCarModeButton === 'boolean' ? v.showCarModeButton : GENERAL_DEFAULTS.showCarModeButton;
				// quick-261122-voice: explicit-boolean / allowlist guards, same posture as above.
				this.showVoiceButton =
					typeof v.showVoiceButton === 'boolean' ? v.showVoiceButton : GENERAL_DEFAULTS.showVoiceButton;
				this.voiceLang = (['auto', ...VOICE_LANGS] as readonly unknown[]).includes(v.voiceLang)
					? (v.voiceLang as VoiceLangSetting)
					: GENERAL_DEFAULTS.voiceLang;
				this.voiceReadAloud =
					typeof v.voiceReadAloud === 'boolean' ? v.voiceReadAloud : GENERAL_DEFAULTS.voiceReadAloud;
				// Theme is validated against the 4-value union; anything else → the default.
				// quick-261023-perks: a stored supporter theme without supporter status
				// demotes to dark (status is per-device localStorage — never trust it blind).
				this.theme =
					v.theme === 'light' || v.theme === 'dark' || v.theme === 'gold' || v.theme === 'sakura'
						? v.theme
						: GENERAL_DEFAULTS.theme;
				if ((this.theme === 'gold' || this.theme === 'sakura') && !isSupporter()) {
					this.theme = GENERAL_DEFAULTS.theme;
				}
				this.autoExpandOnPlay =
					typeof v.autoExpandOnPlay === 'boolean' ? v.autoExpandOnPlay : PLAYBACK_DEFAULTS.autoExpandOnPlay;
				this.showQualityTag =
					typeof v.showQualityTag === 'boolean' ? v.showQualityTag : PLAYBACK_DEFAULTS.showQualityTag;
				this.showSourceTag =
					typeof v.showSourceTag === 'boolean' ? v.showSourceTag : PLAYBACK_DEFAULTS.showSourceTag;
				this.videoEnabled =
					typeof v.videoEnabled === 'boolean' ? v.videoEnabled : PLAYBACK_DEFAULTS.videoEnabled;
				this.videoQuality = (VIDEO_QUALITIES as readonly number[]).includes(v.videoQuality as number)
					? (v.videoQuality as VideoQuality)
					: PLAYBACK_DEFAULTS.videoQuality;
				this.nowbarLyrics =
					typeof v.nowbarLyrics === 'boolean' ? v.nowbarLyrics : PLAYBACK_DEFAULTS.nowbarLyrics;
				// --- home layout (w87) — every default reproduces today's home -----------
				// Arrays use an Array.isArray guard → fall back to the today-equivalent
				// default (full order / nothing hidden / full tag+country pool). The pure
				// resolvers (resolveSectionOrder/resolveSubset) do the corrupt-VALUE
				// cleanup at render time; here we only guard the TYPE.
				this.homeSectionOrder = Array.isArray(v.homeSectionOrder)
					? (v.homeSectionOrder as string[])
					: [...HOME_DEFAULTS.homeSectionOrder];
				this.homeHidden = Array.isArray(v.homeHidden)
					? (v.homeHidden as string[])
					: [...HOME_DEFAULTS.homeHidden];
				this.homeTags = Array.isArray(v.homeTags)
					? (v.homeTags as string[])
					: [...HOME_DEFAULTS.homeTags];
				this.homeCountries = Array.isArray(v.homeCountries)
					? (v.homeCountries as string[])
					: [...HOME_DEFAULTS.homeCountries];
				// 39-D-25 / T-39-25: allowlist guard like homeLandingTab. A bare cast like bioLang
				// would let 'cn' or garbage reach the chart fetch planner.
				// quick-260925-vtg — 'auto' (the "Auto (…)" chip) is honoured as a persisted value; it
				// only survived before because the fallback literal happened to be 'auto'. Absent /
				// garbage / 'cn' now fall to the defaults.ts value ('hk', itself allowlisted), not a
				// literal (WR-10).
				this.homeChartRegion =
					v.homeChartRegion === 'auto' ||
					(typeof v.homeChartRegion === 'string' && (CHART_REGIONS as readonly string[]).includes(v.homeChartRegion))
						? (v.homeChartRegion as 'auto' | ChartRegion)
						: HOME_DEFAULTS.homeChartRegion;
				// T-39-26: TYPE guard only. resolveExtraRegions / resolveChartGenres clean the values at
				// render, and an explicit [] genre list is a real choice, so it is kept.
				this.homeExtraRegions = Array.isArray(v.homeExtraRegions)
					? (v.homeExtraRegions as string[])
					: [...HOME_DEFAULTS.homeExtraRegions];
				this.homeChartGenres = Array.isArray(v.homeChartGenres)
					? (v.homeChartGenres as string[])
					: [...HOME_DEFAULTS.homeChartGenres];
				// Shelf size is clamped to [6,24] on load (T-w87-01): a poisoned 999/"x"/
				// negative becomes a safe value, never breaking the fan-out / page size.
				this.homeShelfSize = clampShelfSize(v.homeShelfSize);
				// CR-01 / T-w87-05: validate against the 3-value union (same pattern as theme/
				// upnextMode). A bare cast would let a corrupt persisted string reach the
				// layout's LANDING_PATHS[...] lookup → goto(undefined) → 404 on every launch.
				this.homeLandingTab =
					v.homeLandingTab === 'home' || v.homeLandingTab === 'search' || v.homeLandingTab === 'library'
						? v.homeLandingTab
						: HOME_DEFAULTS.homeLandingTab;
				// quick-260618-goe — non-destructive migration: a returning user's legacy
				// 'compact'/'comfortable' value resolves to the renamed 'list'/'pile' so their
				// layout is unchanged; garbage falls back to the default.
				this.homeDensity = migrateDensity(v.homeDensity) ?? HOME_DEFAULTS.homeDensity;
				// Per-section density map (HOME-02 / D-07): same object-not-array guard as
				// enabledSources (T-23-06 — a malformed Array/non-object → safe {}). Each entry is
				// then migrated through migrateDensity (quick-260618-goe); entries whose value does
				// not migrate (garbage) are DROPPED so the persisted map is cleaned on next save.
				this.homeSectionDensity = (() => {
					const raw = v.homeSectionDensity;
					if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
					const out: Partial<Record<HomeSectionId, HomeDensity>> = {};
					for (const [k, val] of Object.entries(raw as Record<string, unknown>)) {
						const next = migrateDensity(val);
						if (next) out[k as HomeSectionId] = next;
					}
					return out;
				})();
				// 39-D-40 — the one-time switch to the chart layout (RESEARCH Pattern 5). Same record as
				// the upnextPerContext block above: a one-shot migration needs its own persisted version
				// marker, or it re-applies on every load. Absent / non-number = 1 (every pre-chart blob);
				// a forged higher number only skips the switch (T-39-35). UI-SPEC §3: silent (no toast or
				// banner), runs once, and only inserts the chart ids at the old chart slot, hides the four
				// classic shelves and carries their density — library sections, relative order, shelf
				// size, landing tab and chrome toggles are untouched. It runs AFTER the type guards and
				// the density coercion above, so migrateHomeLayout only ever sees arrays and valid
				// densities (T-39-37).
				const ver = typeof v.homeLayoutVersion === 'number' ? v.homeLayoutVersion : 1;
				if (ver < 2) {
					const m = migrateHomeLayout(this.homeSectionOrder, this.homeHidden, this.homeSectionDensity);
					this.homeSectionOrder = m.order;
					this.homeHidden = m.hidden;
					this.homeSectionDensity = m.density;
					migrated = true;
				}
				// quick-261130-hkusauk — v3: the HK → USA → UK region-shelf default. Only a field still
				// holding the v2 default moves (order / extra regions, each on its own); a personalised
				// value is untouched. Runs after the type guards above, so it only ever sees arrays.
				if (ver < 3) {
					const r = migrateRegionShelves(this.homeSectionOrder, this.homeExtraRegions);
					this.homeSectionOrder = r.order;
					this.homeExtraRegions = r.extraRegions;
					migrated = true;
				}
				// feat/home-audio-entrances — v4: fans + long-form audio shelves lifted to a
				// prominent block. Only an order still equal to an old default moves; a
				// personalised order is untouched.
				if (ver < 4) {
					this.homeSectionOrder = migrateAudioEntrances(this.homeSectionOrder);
					migrated = true;
				}
				this.homeLayoutVersion = HOME_LAYOUT_VERSION;
				// Booleans default TRUE via nullish-coalescing — NOT `!!v.x`, which would flip
				// an ABSENT field to false and HIDE the chrome for a returning user (regression).
				this.homeShowSearchPill = v.homeShowSearchPill ?? HOME_DEFAULTS.homeShowSearchPill;
				this.homeShowRandomize = v.homeShowRandomize ?? HOME_DEFAULTS.homeShowRandomize;
				// quick-261020-sync: per-key BOOLEAN guards — localStorage is user/extension
				// writable, so anything that is not an explicit boolean falls back to the
				// default (same posture as the booleans above). An absent `syncItems` blob
				// (pre-picker installs) reads all-true; unknown extra keys are dropped.
				this.syncItems = (() => {
					const s = v.syncItems;
					const d = SYNC_DEFAULTS.items;
					if (!s || typeof s !== 'object' || Array.isArray(s)) return { ...d };
					// TS narrows `s` to the SyncItems field type — the cast passes through
					// `unknown` (never `as any`) because localStorage is external data.
					const r = s as unknown as Record<string, unknown>;
					return {
						settings: typeof r.settings === 'boolean' ? r.settings : d.settings,
						library: typeof r.library === 'boolean' ? r.library : d.library,
						history: typeof r.history === 'boolean' ? r.history : d.history,
						searchHistory: typeof r.searchHistory === 'boolean' ? r.searchHistory : d.searchHistory,
						nameTr: typeof r.nameTr === 'boolean' ? r.nameTr : d.nameTr,
						// quick-261118-xdresume: absent in every pre-resume blob → the default (ON).
						player: typeof r.player === 'boolean' ? r.player : d.player,
						learned: typeof r.learned === 'boolean' ? r.learned : d.learned
					} satisfies SyncItems;
				})();
			} else {
				// Truly first visit (nothing saved yet): auto-detect UI language once.
				this.appLang = detectAppLang(navigator.language);
			}
		} catch {
			/* corrupt — keep defaults */
		}
		// The language the visitor came with from another Dawn app (?lang=, then dawn-lang) wins over the
		// saved one. static/dawn-lang.js keeps dawn-lang equal to the last choice made here.
		const came = (globalThis as { DawnLang?: { pick(): string | null } }).DawnLang?.pick();
		if (came) this.appLang = came as AppLang;
		// 39-D-40 / RESEARCH Pitfall 5: the save is REQUIRED. Without a persisted version, a user who
		// re-enables Top hits would have it re-hidden on every load (T-39-36). Only a migrated load
		// writes; a first visit and an already-current blob do not.
		if (migrated) this.save();
		this.applyTheme();
	}

	save() {
		if (!browser) return;
		// quick-261116-perf: every save re-syncs the haptics leaf — the settings page
		// toggle (and any programmatic flip) takes effect on the very next tick.
		setHapticsEnabled(this.haptics);
		try {
			localStorage.setItem(
				KEY,
				JSON.stringify({
					appLang: this.appLang,
					lyricsLang: this.lyricsLang,
					// `nameLang` is fully retired (quick-260607-f4y): no longer written and no
					// longer read on load. The per-part fields below are the only name targets.
					artistLang: this.artistLang,
					titleLang: this.titleLang,
					lastfmLang: this.lastfmLang,
					artistSkip: this.artistSkip,
					titleSkip: this.titleSkip,
					lyricsSkip: this.lyricsSkip,
					lastfmSkip: this.lastfmSkip,
					enabledSources: this.enabledSources,
					sourcesDefaultsVersion: this.sourcesDefaultsVersion,
					upnextPerContext: this.upnextPerContext,
					upnextMode: this.upnextMode,
					tapUpnext: this.tapUpnext,
					swipePlayer: this.swipePlayer,
					swipeRow: this.swipeRow,
					bioLang: this.bioLang,
					fontScaleApp: this.fontScaleApp,
					fontScaleTitle: this.fontScaleTitle,
					fontScaleArtist: this.fontScaleArtist,
					fontScaleLyrics: this.fontScaleLyrics,
					lyricsAnchor: this.lyricsAnchor,
					fontScaleNpTitle: this.fontScaleNpTitle,
					fontScaleNpArtist: this.fontScaleNpArtist,
					coverScale: this.coverScale,
					homeGridCols: this.homeGridCols,
					rowActions: this.rowActions,
					showRowMenu: this.showRowMenu,
					trackMenuOrder: this.trackMenuOrder,
					translateMode: this.translateMode,
					zhScript: this.zhScript,
					zhScriptDefaultsVersion: this.zhScriptDefaultsVersion,
					lyricsHideParenTranslation: this.lyricsHideParenTranslation,
					lyricsHideParenLines: this.lyricsHideParenLines,
					lyricsDedupeIdentical: this.lyricsDedupeIdentical,
					aiEngine: this.aiEngine,
					aiModels: this.aiModels,
					lyricsFurigana: this.lyricsFurigana,
					lyricsToolbar: this.lyricsToolbar,
					lyricsInterludeCountdown: this.lyricsInterludeCountdown,
					lyricsSectionLabels: this.lyricsSectionLabels,
					defaultQuality: this.defaultQuality,
					downloadQuality: this.downloadQuality,
					defaultSource: this.defaultSource,
					accent: this.accent,
					reduceMotion: this.reduceMotion,
					shareIncludeTitle: this.shareIncludeTitle,
					haptics: this.haptics,
					showCarModeButton: this.showCarModeButton,
					showVoiceButton: this.showVoiceButton,
					voiceLang: this.voiceLang,
					voiceReadAloud: this.voiceReadAloud,
					theme: this.theme,
					autoExpandOnPlay: this.autoExpandOnPlay,
					showQualityTag: this.showQualityTag,
					showSourceTag: this.showSourceTag,
					videoEnabled: this.videoEnabled,
					videoQuality: this.videoQuality,
					nowbarLyrics: this.nowbarLyrics,
					// --- home layout (w87) ---
					homeSectionOrder: this.homeSectionOrder,
					homeHidden: this.homeHidden,
					homeTags: this.homeTags,
					homeCountries: this.homeCountries,
					homeChartRegion: this.homeChartRegion,
					homeExtraRegions: this.homeExtraRegions,
					homeChartGenres: this.homeChartGenres,
					homeShelfSize: this.homeShelfSize,
					homeLandingTab: this.homeLandingTab,
					homeDensity: this.homeDensity,
					homeSectionDensity: this.homeSectionDensity,
					homeShowSearchPill: this.homeShowSearchPill,
					homeShowRandomize: this.homeShowRandomize,
					homeLayoutVersion: this.homeLayoutVersion,
					// quick-261020-sync: the selection itself travels in the blob (account-level —
					// follows the user). It is NOT in the DEFAULTS aggregate and no reset-group
					// method writes it; the sync engine filters the envelope by it instead.
					syncItems: this.syncItems
				})
			);
		} catch {
			/* quota */
		}
		this.applyTheme();
	}

	/** Take a copy of every setting; the returned function puts it back (Undo after a reset).
	 *  Null when storage is blocked: load() is the one reader of a saved blob, so there is no way back. */
	snapshot(): (() => void) | null {
		if (!browser) return null;
		this.save(); // the blob now holds the live state, on a first visit too
		let blob: string | null = null;
		try {
			blob = localStorage.getItem(KEY);
		} catch {
			/* storage blocked */
		}
		if (blob === null) return null;
		const saved = blob;
		return () => {
			try {
				localStorage.setItem(KEY, saved);
			} catch {
				return;
			}
			this.loaded = false;
			this.load();
			this.save();
		};
	}

	/** Apply live-affecting settings to <html>. */
	applyTheme() {
		if (!browser) return;
		const r = document.documentElement;
		// quick-261023-perks: supporter themes carry their own signature primary
		// (THEME_PRIMARY) so the look is complete; the accent pick only drives the
		// two free themes.
		const primary = THEME_PRIMARY[this.theme] ?? this.accent;
		r.style.setProperty('--color-primary', primary);
		// UX-07 ROOT-CAUSE FIX: the hover var was pinned at #6a48f0 in app.css and never set at
		// runtime, so hover surfaces (buttons/tabs/chips) ignored the chosen accent. Derive it from
		// the accent — ~12% darken matches today's #0abab5 → #09a49f relationship (A3).
		r.style.setProperty('--color-primary-hover', darken(primary, 0.12));
		// quick-261102-rrb: text/icons on a primary fill read this — dark or white, whichever
		// contrasts more with the effective primary (tiffany needs dark; white was 2.41:1).
		r.style.setProperty('--color-on-primary', onColor(primary));
		// quick-261102-s0k: focus rings read this — the primary, adjusted until it clears 3:1
		// against the theme's bg + surface-2 (light-theme tiffany was 2.05–2.26:1).
		r.style.setProperty('--color-focus', focusColor(primary, THEME_SURFACES[this.theme]));
		// Appearance scales (fnp) — multipliers off the per-rule base sizes. 100% → 1 (no change).
		// quick-260920-kxz: the ROOT multiplier — app.css turns it into
		// `html { font-size: calc(100% * var(--fs-app, 1)) }`, so it moves every rem rule at once
		// and the per-part multipliers below compose on top of the rescaled root.
		r.style.setProperty('--fs-app', String(this.fontScaleApp / 100));
		r.style.setProperty('--fs-title', String(this.fontScaleTitle / 100));
		r.style.setProperty('--fs-artist', String(this.fontScaleArtist / 100));
		r.style.setProperty('--fs-lyrics', String(this.fontScaleLyrics / 100));
		r.style.setProperty('--fs-np-title', String(this.fontScaleNpTitle / 100));
		r.style.setProperty('--fs-np-artist', String(this.fontScaleNpArtist / 100));
		r.style.setProperty('--cover-scale', String(this.coverScale / 100));
		r.style.setProperty('--home-grid-cols', String(this.homeGridCols));
		if (this.reduceMotion) r.dataset.reduceMotion = '1';
		else delete r.dataset.reduceMotion;
		// Light/dark theme: set `data-theme="light"` for the light token set; remove the attr
		// for the default dark theme so `:root` rules apply without any extra specificity.
		// quick-261023-perks: supporter themes set their own data-theme value for the
		// matching token block in app.css.
		if (this.theme === 'dark') delete r.dataset.theme;
		else r.dataset.theme = this.theme;
	}

	/** Reset the Appearance settings group — the per-surface editors (song-row + Now Playing
	 *  font scales, cover size, row actions, lyrics anchor) and the on-screen badges (quality tag,
	 *  source tag, now-bar lyric line). Used by the /settings/appearance reset button + Data tab.
	 *
	 *  quick-260919-ebi: reset-group MEMBERSHIP follows the rows, so "Reset this group" keeps
	 *  meaning "reset what this page shows" — homeGridCols moved out to resetHome().
	 *  quick-261103-stg: theme/accent/reduceMotion/fontScaleApp moved OUT to resetLook() (their rows
	 *  now live in the /settings General card), and showQualityTag/showSourceTag/nowbarLyrics moved
	 *  IN from resetPlayback() with their pickers. defaults.ts is untouched — the fields keep their
	 *  DEFAULTS.general / .appearance / .playback homes; only which reset() touches them changed. */
	resetAppearance() {
		const d = DEFAULTS.appearance;
		const p = DEFAULTS.playback;
		this.fontScaleTitle = d.fontScaleTitle;
		this.fontScaleArtist = d.fontScaleArtist;
		// quick-261201-pou: fontScaleLyrics / lyricsAnchor / nowbarLyrics left this page for the NP
		// lyrics sheet, so they reset with the lyrics group (resetTranslation) now.
		this.fontScaleNpTitle = d.fontScaleNpTitle;
		this.fontScaleNpArtist = d.fontScaleNpArtist;
		this.coverScale = d.coverScale;
		this.rowActions = [...d.rowActions];
		this.showRowMenu = d.showRowMenu;
		this.showQualityTag = p.showQualityTag;
		this.showSourceTag = p.showSourceTag;
		this.save();
	}

	/** quick-261103-stg: the app-wide LOOK — theme, accent, reduce motion, app text size. Part of
	 *  resetGeneral(); also called on its own by the Data tab's "Reset appearance" (whose copy
	 *  promises theme + accent + motion + text sizes, but NOT the app language). */
	resetLook() {
		const g = DEFAULTS.general;
		this.theme = g.theme;
		this.accent = g.accent;
		this.reduceMotion = g.reduceMotion;
		this.fontScaleApp = DEFAULTS.appearance.fontScaleApp;
		this.save();
	}

	/** Reset the General settings group — the /settings index General card: app language, share
	 *  title, and (quick-261103-stg) the look via resetLook().
	 *  k3y; shareIncludeTitle added quick-260808-vzu — miss this touchpoint and "reset" silently
	 *  leaves the setting stuck at the user's old value. */
	resetGeneral() {
		const d = DEFAULTS.general;
		this.appLang = d.appLang;
		this.shareIncludeTitle = d.shareIncludeTitle;
		// quick-261116-perf: haptics rides the General reset like shareIncludeTitle.
		this.haptics = d.haptics;
		setHapticsEnabled(this.haptics);
		// quick-261116-carmode: the Car Mode button visibility rides the General reset too.
		this.showCarModeButton = d.showCarModeButton;
		// quick-261122-voice: the voice button prefs ride the General reset too.
		this.showVoiceButton = d.showVoiceButton;
		this.voiceLang = d.voiceLang;
		this.voiceReadAloud = d.voiceReadAloud;
		this.resetLook();
	}

	/** Reset the Translation settings (all per-part target langs + skip whitelists + mode). k3y. */
	resetTranslation() {
		const d = DEFAULTS.translation;
		this.lyricsLang = d.lyricsLang;
		this.artistLang = d.artistLang;
		this.titleLang = d.titleLang;
		this.lastfmLang = d.lastfmLang;
		this.bioLang = d.bioLang;
		this.artistSkip = [...d.artistSkip];
		this.titleSkip = [...d.titleSkip];
		this.lyricsSkip = [...d.lyricsSkip];
		this.lastfmSkip = [...d.lastfmSkip];
		this.translateMode = d.translateMode;
		this.zhScript = d.zhScript; // quick-260919-2jo / zh-leak-openmusic-2026-12-13 — back to TRANSLATION_DEFAULTS.zhScript ('auto')
		this.lyricsHideParenTranslation = d.lyricsHideParenTranslation;
		this.lyricsHideParenLines = d.lyricsHideParenLines;
		this.lyricsDedupeIdentical = d.lyricsDedupeIdentical;
		this.aiEngine = d.aiEngine;
		this.aiModels = { ...d.aiModels };
		this.lyricsFurigana = d.lyricsFurigana;
		this.lyricsToolbar = d.lyricsToolbar;
		this.lyricsInterludeCountdown = d.lyricsInterludeCountdown;
		this.lyricsSectionLabels = d.lyricsSectionLabels;
		// quick-261201-pou: the lyrics sheet's Display group (moved in from Appearance).
		this.fontScaleLyrics = DEFAULTS.appearance.fontScaleLyrics;
		this.lyricsAnchor = DEFAULTS.appearance.lyricsAnchor;
		this.nowbarLyrics = DEFAULTS.playback.nowbarLyrics;
		this.save();
	}

	/** Reset the Playback settings (quality + source + auto-expand + per-source toggles). k3y. */
	resetPlayback() {
		const d = DEFAULTS.playback;
		this.defaultQuality = d.defaultQuality;
		this.downloadQuality = d.downloadQuality;
		this.defaultSource = d.defaultSource;
		this.autoExpandOnPlay = d.autoExpandOnPlay;
		// quick-261103-stg: showQualityTag/showSourceTag/nowbarLyrics moved to resetAppearance().
		this.videoEnabled = d.videoEnabled;
		this.videoQuality = d.videoQuality;
		this.enabledSources = { ...d.enabledSources };
		this.upnextPerContext = { ...DEFAULTS.upnext.perContext };
		this.upnextMode = DEFAULTS.upnext.mode;
		this.tapUpnext = DEFAULTS.upnext.tap;
		this.swipePlayer = { ...d.swipePlayer };
		this.swipeRow = { ...d.swipeRow };
		this.save();
	}

	/** Resolve the effective up-next sourcing mode for a queue context (Phase 17, QUEUE-03).
	 *  A `null` (unknown) context resolves to the global `upnextMode`; otherwise a per-context
	 *  override wins, falling back to the global default. Settings stays a LEAF store — this
	 *  resolver depends on no other store. */
	effectiveUpnextMode(ctx: QueueContext): UpnextMode {
		// Phase 19 (QUEUE-04 / D-06): an explicit Remix ALWAYS generates, regardless of any
		// global 'same-list' override or per-context setting. This early return makes Remix's
		// force-generate airtight (the 'remix' QueueContext carries no other behaviour).
		if (ctx === 'remix') return 'generated';
		if (!ctx) return this.upnextMode;
		// quick-261024-sets4: exact key wins; a country-pack context then falls back to the
		// single 'pack' family key before the global mode.
		return (
			this.upnextPerContext[ctx] ??
			((PACK_CONTEXTS as readonly string[]).includes(ctx) ? this.upnextPerContext.pack : undefined) ??
			this.upnextMode
		);
	}

	/** Display value for one Settings → Playback row (quick-261024-sets4): the 'pack' row
	 *  shows the family resolution — what a tap on any country pack would do. */
	upnextModeForKey(key: UpnextSettingKey): UpnextMode {
		if (key === 'pack') return this.effectiveUpnextMode('cantopop-2026');
		return this.effectiveUpnextMode(key);
	}

	/** Reset the Home layout settings (section order/hidden + tag/country selection + size +
	 *  grid columns + density + landing tab + chrome toggles). k3y.
	 *  quick-260919-ebi: homeGridCols arrived from resetAppearance() with its slider. The VALUE
	 *  still lives in APPEARANCE_DEFAULTS (defaults.ts untouched) — only the group changed. */
	resetHome() {
		const d = DEFAULTS.home;
		this.homeGridCols = DEFAULTS.appearance.homeGridCols;
		this.homeSectionOrder = [...d.homeSectionOrder];
		this.homeHidden = [...d.homeHidden];
		this.homeTags = [...d.homeTags];
		this.homeCountries = [...d.homeCountries];
		this.homeChartRegion = d.homeChartRegion;
		this.homeExtraRegions = [...d.homeExtraRegions];
		this.homeChartGenres = [...d.homeChartGenres];
		this.homeShelfSize = d.homeShelfSize;
		this.homeLandingTab = d.homeLandingTab;
		this.homeDensity = d.homeDensity;
		this.homeSectionDensity = { ...d.homeSectionDensity };
		this.homeShowSearchPill = d.homeShowSearchPill;
		this.homeShowRandomize = d.homeShowRandomize;
		this.homeLayoutVersion = d.homeLayoutVersion;
		this.save();
	}
}

/** quick-261108-swp: localStorage is untrusted — keep each direction only if it is a known act. */
function readSwipeMap(v: unknown, fallback: SwipeMap): SwipeMap {
	const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
	const pick = (x: unknown, d: SwipeMap[keyof SwipeMap]) =>
		SWIPE_ACTS.includes(x as SwipeMap['left']) ? (x as SwipeMap['left']) : d;
	return { left: pick(o.left, fallback.left), right: pick(o.right, fallback.right) };
}

export const settings = new Settings();

/** Resolve an 'auto' translation target to the current app language (ju0). Off + explicit
 * lang codes pass through. appLang ⊆ LyricsLang so the result is always a usable token for
 * translateLines / shouldTranslate. */
export function effectiveTarget(target: 'auto' | LyricsLang): LyricsLang {
	return target === 'auto' ? (settings.appLang as LyricsLang) : target;
}

// tiffany-261020: Tiffany blue first (the default); teal #00c2b8 dropped — visually redundant next to #0abab5.
export const ACCENT_PRESETS = ['#0abab5', '#7c5cff', '#1db954', '#ff0033', '#ff8a00', '#ff4d6d'];
