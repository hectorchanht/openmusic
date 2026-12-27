<!-- quick-261120-lsheet (Hector 2026-11-20): THE lyrics settings sheet — every
     lyrics revision lives here, in the Now Playing lyrics pane, and NOWHERE else
     (the Settings translation page's lyrics controls were removed in the same
     change; one function, one home). Opened by the sliders button at the right
     end of the NP tab row (lyrics tab only).

     Groups (spec ~/workspace/openmusic-lyrics-sheet-spec.md):
       1. 來源 Source — current source + the Fix-lyrics picker as a second level
          (same collectLyricCandidates / pin store seam as the track menu's
          picker) + the entry into the ONE shared LyricsEditor. ORIGINAL-language
          sources only: candidates are upstream LRCs; a provider-bundled human
          translation is never a source (MT doctrine 2026-11-20) — translation
          here is always machine-generated.
       2. 翻譯 Translation — settings.lyricsLang + settings.translateMode (the
          existing store fields, unchanged semantics) + the dedupe toggle
          (settings.lyricsDedupeIdentical, default ON) + the skip-whitelist
          chips (settings.lyricsSkip — restored by quick-261121-trfix after the
          lsheet move dropped its only UI) + the force re-translate action.
       3. 顯示行 Lines shown — the two paren toggles.
       4. 同步 Timing — the lyric-offset fixer at the spec's ±0.1s step, writing
          the existing shared offset store; per-line timing routes to the editor.

     Sheet idiom copied from TrackMenu's sub-sheets (scrim + fly + dragClose +
     focusTrap + --radius-sheet family). All controls write the settings store
     and save() immediately, exactly as the old Settings page did. -->
<script lang="ts">
	import { fly } from 'svelte/transition';
	import ModalScrim from '$lib/components/ModalScrim.svelte';
	import { Check, ChevronLeft, ChevronRight, Mic2, Pencil, RefreshCw, RotateCcw, Sparkles, X } from '@lucide/svelte';
	import { t } from '$lib/i18n';
	import { settings, effectiveTarget, FONT_SCALE_MIN, FONT_SCALE_MAX, type LyricsLang, type SourceLang, type TranslateMode } from '$lib/stores/settings.svelte';
	import { lyricsTranslation } from '$lib/stores/lyrics-translation.svelte';
	import { SOURCES } from '$lib/sources/registry';
	import { names } from '$lib/stores/names.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { collectLyricCandidates, type LyricCandidate } from '$lib/services/catalog';
	import { combinedSignal } from '$lib/services/abort-signal';
	import { parseLyrics } from '$lib/stores/lyric-script.svelte';
	import { readLyrics, pinLyrics, unpinLyrics, hasLyricPin } from '$lib/stores/lyric-pins.svelte';
	import { player } from '$lib/stores/player.svelte';
	// quick-261120-gsync: the ONE shared gesture file-tag writer (TrackMenu calls it too).
	import { writeTagsForGesture } from '$lib/services/gesture-tag-sync';
	import {
		getEffectiveLyricOffset,
		setLyricOffset,
		resetLyricOffset,
		scheduleLyricOffsetVote
	} from '$lib/stores/lyric-offset.svelte';
	// quick-261130-lytbar: the lyrics-tab toolbar's ONE flag (persisted as settings.lyricsToolbar).
	import { lyricSyncOpen, setLyricSyncOpen } from '$lib/stores/lyric-offset.svelte';
	import { formatLyricOffset } from '$lib/services/lrc';
	import { dragClose } from '$lib/actions/dragClose';
	import { focusTrap } from '$lib/actions/focusTrap';
	import { tapBounce } from '$lib/actions/tapBounce';
	import type { Track } from '$lib/sources/types';
	import MenuActionButton from '$lib/components/MenuActionButton.svelte';
	import SettingPicker from '$lib/components/SettingPicker.svelte';
	import SettingToggle from '$lib/components/SettingToggle.svelte';
	import AiEnginePicker from '$lib/components/AiEnginePicker.svelte';
	import GlossaryText from '$lib/components/GlossaryText.svelte';
	import LyricsEditor from '$lib/components/LyricsEditor.svelte';
	import CommunityLyricsList from '$lib/components/CommunityLyricsList.svelte';

	let {
		open = false,
		onclose,
		track
	}: {
		open?: boolean;
		onclose: () => void;
		track: Track | null;
	} = $props();

	// The language options mirror the Settings translation page's list verbatim:
	// 'off'/'auto' are chrome (labels via t()), every other label is the language's
	// own endonym — the same in every UI language, so it needs no dictionary entry.
	const langs: { v: 'auto' | LyricsLang; label: string }[] = [
		{ v: 'off', label: 'Off' },
		{ v: 'auto', label: 'Auto' },
		{ v: 'zh-Hant', label: '繁體中文' },
		{ v: 'zh-Hans', label: '简体中文' },
		{ v: 'en', label: 'English' },
		{ v: 'ja', label: '日本語' },
		{ v: 'ko', label: '한국어' },
		{ v: 'es', label: 'Español' },
		{ v: 'fr', label: 'Français' },
		{ v: 'de', label: 'Deutsch' },
		{ v: 'pt', label: 'Português' },
		{ v: 'it', label: 'Italiano' },
		{ v: 'ru', label: 'Русский' },
		{ v: 'tr', label: 'Türkçe' },
		{ v: 'ar', label: 'العربية' },
		{ v: 'hi', label: 'हिन्दी' },
		{ v: 'id', label: 'Bahasa Indonesia' },
		{ v: 'vi', label: 'Tiếng Việt' },
		{ v: 'th', label: 'ไทย' }
	];
	const langOptions = $derived(
		langs.map((l) => ({
			v: l.v,
			lang: l.v === 'off' || l.v === 'auto' ? undefined : l.v,
			label: l.v === 'off' ? t('settings.optOff') : l.v === 'auto' ? t('settings.bioAuto') : l.label
		}))
	);
	const modeOptions = $derived([
		{ v: 'replace' as TranslateMode, label: t('settings.optReplace') },
		{ v: 'below' as TranslateMode, label: t('settings.optShowBelow') }
	]);

	// quick-261121-trfix: the SKIP-WHITELIST sources — the Settings translation
	// page's list verbatim (the 17 SourceLang tags; endonym labels are literal,
	// no dictionary entries). The control itself was LOST when the lyrics
	// controls moved into this sheet (quick-261120-lsheet moved lang/mode/dedupe
	// but not skip), leaving settings.lyricsSkip unreachable from the UI. This
	// restores its home — same store field, same toggle semantics as the page's
	// artist/title skip rows, no new setting, no migration.
	const sources: { v: SourceLang; label: string }[] = [
		{ v: 'zh-Hant', label: '繁體中文' },
		{ v: 'zh-Hans', label: '简体中文' },
		{ v: 'en', label: 'English' },
		{ v: 'ja', label: '日本語' },
		{ v: 'ko', label: '한국어' },
		{ v: 'es', label: 'Español' },
		{ v: 'fr', label: 'Français' },
		{ v: 'de', label: 'Deutsch' },
		{ v: 'pt', label: 'Português' },
		{ v: 'it', label: 'Italiano' },
		{ v: 'ru', label: 'Русский' },
		{ v: 'tr', label: 'Türkçe' },
		{ v: 'ar', label: 'العربية' },
		{ v: 'hi', label: 'हिन्दी' },
		{ v: 'id', label: 'Bahasa Indonesia' },
		{ v: 'vi', label: 'Tiếng Việt' },
		{ v: 'th', label: 'ไทย' }
	];
	function toggleLyricsSkip(v: SourceLang) {
		const cur = settings.lyricsSkip;
		settings.lyricsSkip = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
		settings.save();
	}

	// quick-261121-trfix (Hector 2026-11-21): FORCE REFRESH at the point of use.
	// Sends the store request for THIS track + the current EFFECTIVE target; the
	// pane's translate effect consumes it, busts that song+target's client
	// translation caches and re-runs — one song, one language, never a bulk
	// re-translate. This explicit action is the sanctioned exception to the
	// no-re-translate-on-switch rule.
	function retranslate() {
		if (!track?.uid || settings.lyricsLang === 'off') return;
		lyricsTranslation.requestRetranslate(track.uid, effectiveTarget(settings.lyricsLang));
		toast.show(t('lyricsSettings.retranslateStarted'));
	}

	// --- source level ------------------------------------------------------------
	let level = $state<'main' | 'source'>('main');
	let candidates = $state<LyricCandidate[]>([]);
	let loading = $state(false);
	let gen = 0;
	let ac: AbortController | null = null;

	const pinnedLrc = $derived(track ? readLyrics(track) : null);
	// quick-261122-ugcb3: asked directly — the read-differs inference broke with the community rung.
	const hasPin = $derived(hasLyricPin(track));

	async function openSource() {
		if (!track?.uid) return;
		level = 'source';
		const g = ++gen;
		ac?.abort();
		const ctrl = new AbortController();
		ac = ctrl;
		candidates = [];
		loading = true;
		const list = await collectLyricCandidates(
			track.artist,
			track.title,
			combinedSignal(15_000, ctrl.signal)
		);
		if (g !== gen || ctrl.signal.aborted) return;
		candidates = list;
		loading = false;
	}
	// design-lint T28 (conv-558): Retry keeps its place while the re-ask is out — disabled +
	// spinner in place + bottom bar — instead of vanishing into the first-open wait spinner.
	let retrying = $state(false);
	async function retrySource() {
		if (retrying) return;
		retrying = true;
		try {
			await openSource();
		} finally {
			retrying = false;
		}
	}
	function pickCandidate(lrc: string) {
		if (!track?.uid) return;
		pinLyrics(track.uid, lrc);
		toast.show(t('toast.lyricsPinned'));
		// quick-261120-gpick: the sheet's pick is FULLY the track menu's pick now —
		// the pin also lands in the downloaded FILE through the ONE shared gesture
		// writer (TrackMenu.pickLyrics has written it since F3; this pick was the
		// one caller that silently skipped the file, so a sheet pick and a menu
		// pick for the same song left the file in different states). Same gates,
		// same failure toast; the service probes the blob itself — this sheet
		// never probed one on open (the same binding as useAutomatic below).
		writeTagsForGesture(track, { lyrics: lrc }, { onFailure: () => toast.show(t('toast.tagsFailed')) });
		level = 'main';
	}
	function useAutomatic() {
		if (!track?.uid) return;
		unpinLyrics(track.uid);
		// quick-261120-gsync: FULLY the track menu's reset now — the unpin also re-syncs
		// the downloaded FILE through the ONE shared gesture writer, with the post-unpin
		// fallback read (the track's own lrc). When the fallback is EMPTY there is no
		// write at all: the codec has no clear verb (an absent/empty `lyrics` field means
		// "leave the file's lyrics alone", retag.ts D-4), so the file keeps its embedded
		// LRC until a non-empty lyric set is written over it. The service probes the
		// blob itself — this sheet never probed one on open.
		const fallback = readLyrics(player.current?.uid === track.uid ? player.current : track);
		if (fallback) writeTagsForGesture(track, { lyrics: fallback }, { onFailure: () => toast.show(t('toast.tagsFailed')) });
		toast.show(t('menu.lyricsAuto'));
		level = 'main';
	}

	// --- editor ------------------------------------------------------------------
	let editorOpen = $state(false);
	// quick-261122-ugcb3: fork-to-edit — a community version seeds the editor instead of the
	// current read; cleared when the editor closes.
	let forkLrc = $state<string | null>(null);
	function openEditor() {
		onclose();
		editorOpen = true;
	}
	function forkEditor(lrc: string) {
		forkLrc = lrc;
		openEditor();
	}

	// --- offset (group 4) ----------------------------------------------------------
	const offset = $derived(getEffectiveLyricOffset(track?.uid));
	function nudge(delta: number) {
		const uid = track?.uid;
		if (!uid) return;
		setLyricOffset(uid, offset + delta);
		scheduleLyricOffsetVote(uid, readLyrics(track) ?? '');
	}
	function resetOffset() {
		const uid = track?.uid;
		if (uid) resetLyricOffset(uid);
	}

	$effect(() => {
		if (!open) {
			level = 'main';
			ac?.abort();
		}
	});
</script>

{#if open && track}
	<ModalScrim label={t('menu.close')} onclose={onclose} z={90} />
	<div
		class="sheet"
		role="dialog"
		aria-modal="true"
		aria-label={level === 'source' ? t('menu.fixLyrics') : t('lyricsSettings.title')}
		transition:fly={{ y: 240, duration: 200 }}
		use:dragClose={{ onclose }}
		use:focusTrap
	>
		<div class="sheet-head">
			{#if level === 'source'}
				<button class="back btn-soft" aria-label={t('lyricsEditor.back')} onclick={() => (level = 'main')} use:tapBounce><ChevronLeft size={18} /></button>
				<span>{t('menu.fixLyrics')}</span>
			{:else}
				<span>{t('lyricsSettings.title')}</span>
			{/if}
			<button class="x btn-soft" aria-label={t('menu.close')} onclick={onclose} use:tapBounce><X size={18} /></button>
		</div>

		{#if level === 'source'}
			{#if loading && !candidates.length && !retrying}
				<div class="wait"><span class="row-spinner motion-always"></span></div>
			{:else if !candidates.length}
				<p class="none">{t('menu.lyricsPickerNone')}</p>
				<MenuActionButton icon={Mic2} onclick={retrySource} busy={retrying}>{t('menu.lyricsRetry')}</MenuActionButton>
			{:else}
				{#each candidates as c (c.source)}
					{@const current = c.lrc === pinnedLrc}
					{@const text = parseLyrics(c.lrc).map((l) => l.text.trim()).filter(Boolean).join('\n')}
					<div class="lyr-card" class:on={current}>
						<div class="lyr-head">
							<span class="dl-src">{names.zhLock(SOURCES[c.source]?.label ?? c.source)}</span>
							{#if current}<span class="lyr-cur"><Check size={14} /> {t('menu.currentLyrics')}</span>{/if}
						</div>
						<div class="lyr-body" role="group" aria-label={t('nowplaying.lyrics')} data-no-drag>{text}</div>
						<MenuActionButton icon={Mic2} onclick={() => pickCandidate(c.lrc)}>{t('menu.useTheseLyrics')}</MenuActionButton>
					</div>
				{/each}
			{/if}
			<!-- quick-261122-ugcb3: community versions join the picker as labelled candidates. -->
			<CommunityLyricsList {track} current={pinnedLrc} onpick={pickCandidate} onfork={forkEditor} />
			{#if hasPin}
				<MenuActionButton icon={Sparkles} onclick={useAutomatic}>{t('menu.lyricsAuto')}</MenuActionButton>
			{/if}
			<MenuActionButton icon={Pencil} onclick={openEditor}>{t('menu.writeOwnLyrics')}</MenuActionButton>
		{:else}
			<h3 class="grp">{t('lyricsSettings.source')}</h3>
			<button class="row" onclick={openSource /* design-lint: skip T28 — navigation: opens the source level at once, whose list shows its own wait spinner */} use:tapBounce>
				<span class="row-label">{t('menu.fixLyrics')}</span>
				<span class="row-value">{hasPin ? t('lyricsSettings.yourVersion') : t('lyricsSettings.autoSource')}</span>
				<ChevronRight size={16} />
			</button>
			<MenuActionButton icon={Pencil} onclick={openEditor}>{t('menu.writeOwnLyrics')}</MenuActionButton>

			<h3 class="grp">{t('lyricsSettings.translation')}</h3>
			<SettingPicker
				label={t('settings.lyricsTranslation')}
				options={langOptions}
				value={settings.lyricsLang}
				onpick={(v) => { settings.lyricsLang = v; settings.save(); }}
			/>
			{#if settings.lyricsLang !== 'off'}
				<SettingPicker
					label={t('settings.lyricsTranslateMode')}
					options={modeOptions}
					value={settings.translateMode}
					onpick={(v) => { settings.translateMode = v; settings.save(); }}
				/>
				<AiEnginePicker feature="translate" />
			{/if}
			<SettingToggle
				label={t('lyricsSettings.dedupe')}
				checked={settings.lyricsDedupeIdentical}
				onchange={() => { settings.lyricsDedupeIdentical = !settings.lyricsDedupeIdentical; settings.save(); }}
			/>
			{#if settings.lyricsLang !== 'off'}
				<!-- quick-261121-trfix: the restored skip-whitelist control (see the
				     script note) + the force-refresh action, both in the Translation
				     group where they are used. -->
				<div class="skip">
					<p class="sublabel">{t('settings.skipLanguages')}</p>
					<div class="chips">
						{#each sources as s (s.v)}
							<button class="chip skipchip" lang={s.v} class:on={settings.lyricsSkip.includes(s.v)} onclick={() => toggleLyricsSkip(s.v)} use:tapBounce>{s.label}</button>
						{/each}
					</div>
					<p class="hint">{t('settings.skipLanguagesNote')}</p>
				</div>
				<MenuActionButton icon={RefreshCw} onclick={retranslate}>{t('lyricsSettings.retranslate')}</MenuActionButton>
			{/if}

			<h3 class="grp">{t('lyricsSettings.display')}</h3>
			<!-- quick-261130-lytbar (Hector 2026-11-23, GOLD "改 UI 唔准掉功能"): the lyrics-tab
			     TOOLBAR (the timing row above the lyrics) Show/Hide — the toggle the lsheet move
			     dropped (it only survived inside TrackMenu's Fix-lyrics picker). Same flag as
			     that LyricsTimingToggle and the row's own ✕; persisted, takes effect live. The
			     sheet's own entry (the NP subnav sliders button) is NOT part of the toolbar, so
			     hiding the toolbar never hides the way back here. -->
			<SettingToggle
				label={t('lyricsSettings.toolbar')}
				checked={lyricSyncOpen()}
				onchange={() => setLyricSyncOpen(!lyricSyncOpen())}
			/>
			<!-- quick-261201-lyinterlude (Hector 2026-11-23 17:19 CST): the interlude ring's
			     countdown number — default OFF (ring only), opt-in detail. The ONE flag every
			     interlude surface reads through InterludeRing. -->
			<SettingToggle
				label={t('lyricsSettings.interludeCountdown')}
				checked={settings.lyricsInterludeCountdown}
				onchange={() => { settings.lyricsInterludeCountdown = !settings.lyricsInterludeCountdown; settings.save(); }}
			/>
			<!-- openmusic-academy-tap-to-define: section labels, default OFF. The description is
			     visible (not an (i)) because its words are themselves tappable. -->
			<div>
				<SettingToggle
					label={t('lyricsSettings.sectionLabels')}
					checked={settings.lyricsSectionLabels}
					onchange={() => { settings.lyricsSectionLabels = !settings.lyricsSectionLabels; settings.save(); }}
				/>
				<p class="hint"><GlossaryText own text={t('lyricsSettings.sectionLabelsDesc')} /></p>
			</div>
			<SettingToggle
				label={t('settings.embeddedTranslations')}
				checked={settings.lyricsHideParenLines}
				onchange={() => { settings.lyricsHideParenLines = !settings.lyricsHideParenLines; settings.save(); }}
			/>
			<SettingToggle
				label={t('settings.inlineTranslations')}
				checked={settings.lyricsHideParenTranslation}
				onchange={() => { settings.lyricsHideParenTranslation = !settings.lyricsHideParenTranslation; settings.save(); }}
			/>
			<!-- quick-261120-furi: furigana — ruby readings over kanji in Japanese
			     lyrics (local engine, services/furigana). Inert for lines without
			     kana, so it needs no per-song gating here. -->
			<SettingToggle
				label={t('lyricsSettings.furigana')}
				checked={settings.lyricsFurigana}
				onchange={() => { settings.lyricsFurigana = !settings.lyricsFurigana; settings.save(); }}
			/>
			<!-- quick-261201-pou (point-of-use audit batch 1, rows C3/C5): the lyrics DISPLAY
			     controls that lived in Settings → Appearance (text size inside the NP preview editor,
			     Nowbar lyric line) now live HERE, beside the lyrics they change — ANTIDOTE BESIDE THE
			     SNAKE. Same store fields, same save(), no Settings copy left (ONE FUNCTION ONE PATH).
			     Both apply live. Row C4 (active-line position, settings.lyricsAnchor) is NOT here: the
			     pane pins the line at 50% since quick-261123-lyricspin, so a slider would be a silent
			     no-op — it is retired, not moved. -->
			<div class="rng" data-pou="lyrics-size">
				<div class="rng-lab"><span>{t('settings.fontSizeLyrics')}</span><span class="rng-val">{settings.fontScaleLyrics}%</span></div>
				<input type="range" min={FONT_SCALE_MIN} max={FONT_SCALE_MAX} step="5" value={settings.fontScaleLyrics} aria-label={t('settings.fontSizeLyrics')} oninput={(e) => { settings.fontScaleLyrics = Number((e.currentTarget as HTMLInputElement).value); settings.save(); }} />
			</div>
			<SettingToggle
				label={t('settings.nowbarLyrics')}
				checked={settings.nowbarLyrics}
				onchange={() => { settings.nowbarLyrics = !settings.nowbarLyrics; settings.save(); }}
			/>

			<h3 class="grp">{t('lyricsSettings.sync')}</h3>
			<div class="offset-row">
				<button type="button" class="btn-surface" onclick={() => nudge(-0.1)} aria-label={t('lyrics.offsetEarlier')} use:tapBounce>−0.1s</button>
				<button type="button" class="readout btn-surface" onclick={resetOffset} aria-label={t('lyrics.offsetReset', { value: formatLyricOffset(offset) })} use:tapBounce>{formatLyricOffset(offset)}</button>
				<button type="button" class="btn-surface" onclick={() => nudge(0.1)} aria-label={t('lyrics.offsetLater')} use:tapBounce>+0.1s</button>
				<!-- quick-261213-offsettitle: explicit one-click reset here too — readout tap alone is undiscoverable. -->
				<button type="button" class="offset-reset btn-surface" onclick={resetOffset} aria-label={t('lyrics.offsetResetButton')} use:tapBounce><RotateCcw size={12} aria-hidden="true" />{t('lyrics.offsetResetButton')}</button>
			</div>
			<p class="hint">{t('lyricsSettings.perLineHint')}</p>
		{/if}
	</div>
{/if}

<LyricsEditor
	open={editorOpen}
	onclose={() => {
		editorOpen = false;
		forkLrc = null;
	}}
	{track}
	initialLrc={forkLrc ?? (track ? readLyrics(track) : null)}
/>

<style>
	/* Sheet family idiom — see LyricsEditor.svelte / TrackMenu .menu (same tokens). */
	.sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 91; max-height: 86dvh; overflow-y: auto; background: var(--color-bg); border-radius: var(--radius-sheet) var(--radius-sheet) 0 0; box-shadow: var(--ui-sheet-shadow); padding: 10px 14px calc(14px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 8px; }
	/* quick-261120-segfix: this sheet is a SCROLLING flex column — its children keep
	   their geometry and the column scrolls. Without this, flex shrink compressed the
	   two SettingPicker rows to clipped strips (their overflow-x:auto zeroes their
	   automatic minimum size) while min-height siblings rendered fine. */
	.sheet > :global(*) { flex: none; }
	@media (min-width: 640px) { .sheet { left: 50%; right: auto; width: min(560px, calc(100vw - 32px)); transform: translateX(-50%); border-radius: var(--radius-sheet); bottom: 16px; } }
	.sheet-head { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 0.95rem; min-height: 32px; }
	.sheet-head .x { margin-left: auto; }
	.sheet-head .x, .sheet-head .back { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 50%; cursor: pointer; flex: none; }
	.grp { margin: 10px 0 0; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-text-muted); }
	.row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface); color: var(--color-text); cursor: pointer; text-align: start; }
	.row-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.row-value { color: var(--color-text-muted); font-size: 0.85rem; flex: none; }
	.row :global(svg) { color: var(--color-text-muted); flex: none; }
	.wait { display: grid; place-items: center; padding: 28px 0; }
	.row-spinner { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--color-border); border-top-color: var(--color-primary); animation: spin 0.8s linear infinite; }
	@keyframes spin { to { transform: rotate(360deg); } }
	.none { color: var(--color-text-muted); font-size: 0.85rem; margin: 8px 0; }
	.lyr-card { border: 1px solid var(--color-border); border-radius: 12px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
	.lyr-card.on { border-color: var(--color-primary); }
	.lyr-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.85rem; }
	.lyr-cur { display: inline-flex; align-items: center; gap: 4px; color: var(--color-primary); font-size: 0.8rem; }
	.lyr-body { max-height: 7.5em; overflow-y: auto; white-space: pre-line; font-size: 0.8rem; line-height: 1.5; color: var(--color-text-muted); }
	/* quick-261121-trfix: skip-whitelist chips — the Settings translation page's
	   chip idiom, restated in the sheet's own styles (scoped CSS does not travel). */
	.sublabel { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.5px; color: var(--color-text-muted); margin: 4px 0 8px; }
	.chips { display: flex; flex-wrap: wrap; gap: 6px; }
	.chip { background: var(--color-surface-2); border: 1px solid var(--color-border); color: var(--color-text); padding: 8px 14px; border-radius: 999px; font-size: 0.8125rem; cursor: pointer; min-height: 36px; }
	.skipchip.on { background: var(--color-surface); color: var(--color-primary); border-color: var(--color-primary); }
	.skip .hint { margin-top: 8px; }
	.offset-row { display: flex; align-items: center; justify-content: center; gap: 8px; }
	.offset-row button { min-height: 44px; padding: 6px 14px; border-radius: var(--radius-full); cursor: pointer; font-variant-numeric: tabular-nums; }
	.offset-row .readout { min-width: 84px; font-weight: 600; }
	.hint { color: var(--color-text-muted); font-size: 0.75rem; line-height: 1.4; margin: 0; }
	/* quick-261201-pou: the Display group's two sliders (the Appearance page's .lab/.val idiom). */
	.rng { padding: 4px 2px; }
	.rng-lab { display: flex; align-items: baseline; justify-content: space-between; font-size: 0.875rem; margin-bottom: 6px; }
	.rng-val { color: var(--color-primary); font-variant-numeric: tabular-nums; font-size: 0.8125rem; }
	.rng input[type='range'] { width: 100%; accent-color: var(--color-primary); }
</style>
