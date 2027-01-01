<script lang="ts">
	// quick-261122-voice — the voice assistant sheet: say it or type it, and it happens.
	// Mounted ONCE (ungated) by the (app) layout, driven by `voice.open`. The store owns the
	// flow; this host only renders and localizes (stores never localize — house rule), shows the
	// Undo toast, and wires the overlays Back gesture (SleepTimerSheet's $effect idiom).
	//
	// VOICE-DIRECT-GATE (Hector 2026-11-23): no "I will play X" card and no OK button, anywhere.
	// The sheet stops only to offer real choices, or to say why nothing could be done.
	//
	// Elderly-first shape: one huge button, words appear live while speaking. Typing is the second
	// door, behind that same button; its icon says which mode is on.
	import { flushSync, untrack } from 'svelte';
	import { RadioList } from '@dawn-studio/astryx-svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import { fly, fade } from '$lib/motion';
	import { Mic, Keyboard, Check, X, Loader, Play, Plus, ListMusic, ChevronDown, MessageCircle } from '@lucide/svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { overlays } from '$lib/stores/overlays.svelte';
	import { voice } from '$lib/stores/voice.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { coverGradient } from '$lib/services/cover-gradient';
	import { ttsLang, VOICE_LANGS, type VoiceLang } from '$lib/services/voice-intent';
	import { speak } from '$lib/services/voice-capture';
	import type { VoiceProposal } from '$lib/services/voice-plan';
	import { examplesFor } from '$lib/services/voice-examples';
	import { undoToast } from '$lib/services/undo-toast';
	import { KEYBOARD_MIN_PX } from '$lib/services/keyboard-open';
	import { library } from '$lib/stores/library.svelte';
	import InlineTextForm from '$lib/components/InlineTextForm.svelte';
	import CoverArt from '$lib/components/CoverArt.svelte';
	import AiEnginePicker from '$lib/components/AiEnginePicker.svelte';
	import { aiEngine } from '$lib/stores/ai-engine.svelte';
	import { engineOf } from '$lib/config/ai-engines';
	import { t, type TranslationKey } from '$lib/i18n';

	const LANG_LABEL: Record<VoiceLang, string> = { yue: '廣東話', cmn: '普通話', en: 'English' };

	let input = $state<HTMLInputElement | null>(null);
	let naming = $state(false); // the playlist list shows the name field
	$effect(() => {
		if (voice.phase !== 'choose') naming = false;
	});
	const examples = $derived(voice.open ? examplesFor(voice.lang, voice.can, voice.visits) : []);

	// The on-screen keyboard covers the bottom of the page without shrinking it: lift the sheet by
	// what is covered, and tighten it so the button, the words and Done all stay in view.
	let covered = $state(0);
	$effect(() => {
		const vv = window.visualViewport;
		if (!voice.open || !vv) return;
		const measure = () => (covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
		measure();
		vv.addEventListener('resize', measure);
		vv.addEventListener('scroll', measure);
		return () => {
			vv.removeEventListener('resize', measure);
			vv.removeEventListener('scroll', measure);
			covered = 0;
		};
	});
	/** Typing on a short screen, whether the keyboard covers the page or shrinks it. */
	let screenH = $state(0);
	const tight = $derived(voice.phase === 'typing' && (covered >= KEYBOARD_MIN_PX || (screenH > 0 && screenH < 480)));

	// conv-685: the engine that answers, closed to one quiet line (one decision per screen); it opens
	// by itself when the picked engine failed, because the reason is in there.
	let aiOpen = $state(false);
	const aiShown = $derived(aiOpen || !!aiEngine.errors.voice);
	const aiName = $derived(engineOf(aiEngine.active('voice'))?.label || t('settings.optAuto'));

	$effect(() => {
		if (voice.open) {
			untrack(() => overlays.open('voice', () => voice.close()));
			return () => untrack(() => overlays.dismiss('voice'));
		}
	});

	function genreLabel(q: string): string {
		if (q === '粤剧') return t('voice.genreOpera');
		if (q === '80年代 粤语 金曲') return t('voice.genreGoldies');
		if (q === '轻松 音乐') return t('voice.genreRelax');
		return names.dnTitle(q, '');
	}

	const NONE_KEY: Record<Extract<VoiceProposal, { kind: 'none' }>['reason'], TranslationKey> = {
		'not-found': 'voice.notFound',
		'not-understood': 'voice.notUnderstood',
		'no-liked': 'voice.noLiked',
		'no-history': 'voice.noHistory',
		'nothing-playing': 'voice.nothingPlaying',
		'no-volume': 'voice.noVolume'
	};
	const ERROR_KEY: Record<string, TranslationKey> = {
		denied: 'voice.errDenied',
		'no-speech': 'voice.errNoSpeech',
		network: 'voice.errNetwork',
		unsupported: 'voice.errUnsupported'
	};

	const DID: Record<Extract<VoiceProposal, { kind: 'control' }>['action'], TranslationKey> = {
		pause: 'voice.didPause',
		resume: 'voice.didResume',
		next: 'voice.didNext',
		previous: 'voice.didPrevious',
		shuffle_on: 'toast.shuffleOn',
		shuffle_off: 'toast.shuffleOff',
		repeat_one: 'toast.repeatOneOn',
		repeat_off: 'toast.repeatOff',
		volume_up: 'voice.didVolumeUp',
		volume_down: 'voice.didVolumeDown'
	};

	/** One sentence: what was just done (the toast), or what the card says. */
	function sentenceOf(p: VoiceProposal | null): string {
		if (!p) return '';
		switch (p.kind) {
			case 'play-song':
				return t('voice.didPlaySong', {
					title: names.dnTitle(p.track.title, p.track.artist),
					artist: names.dnArtist(p.track.artist)
				});
			case 'play-list':
				if (p.source === 'liked') return t('voice.didPlayLiked');
				if (p.source === 'history') return t('voice.didPlayHistory');
				if (p.source === 'artist') return t('voice.didPlay', { what: names.dnArtist(p.label) });
				return t('voice.didPlay', { what: genreLabel(p.label) });
			case 'control':
				return t(DID[p.action]);
			case 'like':
				return t('toast.liked');
			case 'download':
				return t('toast.downloading', { label: names.dnTitle(p.track.title, p.track.artist) });
			case 'playlist-added':
				return t('toast.addedToPlaylist');
			case 'choose':
				return t(p.why === 'several' ? 'voice.chooseSeveral' : 'voice.chooseUnsure');
			case 'choose-playlist':
				return t('menu.addToPlaylist');
			case 'answer':
				return names.zhLock(p.text);
			case 'none':
				return t(NONE_KEY[p.reason], { query: names.dnTitle(p.query, '') });
		}
	}

	const sentence = $derived(sentenceOf(voice.proposal));

	// Read an answer aloud once (a new proposal object = a new card). What is done is not announced.
	let spokenFor: VoiceProposal | null = null;
	$effect(() => {
		const p = voice.proposal;
		if (voice.phase !== 'card' || !p || p === spokenFor) return;
		spokenFor = p;
		if (settings.voiceReadAloud) untrack(() => speak(sentence, ttsLang(voice.lang, settings.appLang)));
	});

	// After it happened: say what, and offer the way back. No Undo when nothing changed.
	let lastExecuted = 0;
	$effect(() => {
		const e = voice.executed;
		if (e.n === lastExecuted) return;
		lastExecuted = e.n;
		untrack(() => (e.undo ? undoToast(sentenceOf(e.proposal), e.undo) : toast.show(sentenceOf(e.proposal))));
	});

	// Another song was picked meanwhile: an Undo from before it would take that song away.
	$effect(() => {
		const undo = voice.executed.undo;
		if (voice.movedOn() && undo) untrack(() => toast.action?.run === undo && toast.dismiss());
	});

	function toggleInput() {
		voice.toggleInput();
		// iOS opens the keyboard only for a focus() inside the tap itself, so render the field now.
		flushSync();
		input?.focus();
	}

	function submitTyped(e: SubmitEvent) {
		e.preventDefault();
		voice.submit();
	}
</script>

<svelte:window bind:innerHeight={screenH} />

{#snippet field()}
	<form class="type" id="voice-type" onsubmit={submitTyped}>
		<input bind:this={input} bind:value={voice.transcript} lang={ttsLang(voice.lang, settings.appLang)} placeholder={t('voice.typePlaceholder')} aria-label={t('voice.typePlaceholder')} autocomplete="off" enterkeyhint="go" />
	</form>
{/snippet}

{#if voice.open}
	<Sheet label={t('voice.button')} closeLabel={t('voice.close')} onclose={() => voice.close()} opacity={0.6}>
	<div
		class="sheet"
		class:tight
		style:--covered="{covered}px"
		transition:fly={{ y: 320, duration: 220 }}
	>
		<button class="x btn-soft" aria-label={t('voice.close')} onclick={() => voice.close()} use:tapBounce><X size={26} /></button>

		{#if voice.phase === 'listening' || voice.phase === 'typing'}
			{@const typing = voice.phase === 'typing'}
			<p class="prompt" aria-live="polite">{t(typing ? 'voice.typing' : 'voice.listening')}</p>
			<button class="mic btn-primary" class:live={!typing} aria-label={t(typing ? 'voice.speakInstead' : 'voice.typeInstead')} title={t(typing ? 'voice.speakInstead' : 'voice.typeInstead')} onclick={toggleInput} use:tapBounce>
				{#if typing}<Keyboard size={tight ? 32 : 56} strokeWidth={2} />{:else}<span class="ring"></span><Mic size={56} strokeWidth={2} />{/if}
			</button>
			{#if typing}
				{@render field()}
			{:else if voice.transcript}
				<p class="heard" aria-live="polite">{names.zhLock(voice.transcript)}</p>
			{:else}
				<div class="examples">
					<p>{t('voice.hint')}</p>
					<ul>{#each examples as x (x.text)}<li>{names.zhLock(x.text)}</li>{/each}</ul>
				</div>
			{/if}
			<button class="done btn-surface btn-strong" aria-label={t('voice.done')} title={t('voice.done')} disabled={typing && !voice.transcript.trim()} onclick={() => voice.submit()} use:tapBounce><Check size={20} /></button>
			<RadioList
				class="langs"
				label={t('settings.voiceLang')}
				isLabelHidden
				options={VOICE_LANGS.map((l) => ({ value: l, label: LANG_LABEL[l] }))}
				value={voice.lang}
				onchange={(l) => voice.setLang(l as VoiceLang)}
			/>
		{:else if voice.phase === 'thinking'}
			{#if voice.transcript}<p class="said"><span>{t('voice.heard')}</span> “{names.zhLock(voice.transcript)}”</p>{/if}
			<div class="spinner" aria-live="polite"><Loader size={48} class="spin" /> <span>{t('voice.thinking')}</span></div>
		{:else if voice.phase === 'choose' && voice.proposal}
			{@const p = voice.proposal}
			{#if voice.transcript}<p class="said"><span>{t('voice.heard')}</span> “{names.zhLock(voice.transcript)}”</p>{/if}
			<p class="prompt" aria-live="assertive">{sentence}</p>
			{#if p.kind === 'choose'}
				{#if p.why === 'several'}
					<button class="all btn-primary" onclick={() => voice.chooseAll()} use:tapBounce><Play size={24} fill="currentColor" /> {t('library.playAll')}</button>
				{/if}
				<div class="rows">
					{#each p.tracks as tr (tr.uid)}
						<button class="row btn-surface" onclick={() => voice.choose(tr.uid)} use:tapBounce>
							<span class="row-art"><CoverArt src={tr.cover} fallback={coverGradient(tr.uid)} heal={tr} /></span>
							<span class="row-text"><b>{names.dnTitle(tr.title, tr.artist)}</b><small>{names.dnArtist(tr.artist)}</small></span>
						</button>
					{/each}
				</div>
			{:else if p.kind === 'choose-playlist'}
				<div class="rows">
					{#each library.playlists as pl (pl.id)}
						<button class="row btn-surface" onclick={() => voice.addToPlaylist(pl.id)} use:tapBounce>
							<span class="row-art glyph"><ListMusic size={24} /></span>
							<span class="row-text"><b>{names.zhLock(pl.name)}</b></span>
						</button>
					{/each}
					{#if naming}
						<InlineTextForm label={t('menu.newPlaylistPrompt')} submitLabel={t('menu.newPlaylist')} onsubmit={(name) => { naming = false; voice.addToPlaylist(null, name); }} oncancel={() => (naming = false)} />
					{:else}
						<button class="row btn-surface" onclick={() => (naming = true)} use:tapBounce>
							<span class="row-art glyph"><Plus size={24} /></span>
							<span class="row-text"><b>{t('menu.newPlaylist')}</b></span>
						</button>
					{/if}
				</div>
			{/if}
			<button class="again btn-ghost btn-strong" aria-label={t('voice.askAgain')} title={t('voice.askAgain')} onclick={() => voice.listen()} use:tapBounce><Mic size={26} /></button>
		{:else if voice.phase === 'card' && voice.proposal}
			{#if voice.transcript}<p class="said"><span>{t('voice.heard')}</span> “{names.zhLock(voice.transcript)}”</p>{/if}
			<div class="card">
				{#if voice.proposal.kind === 'answer'}<span class="glyph"><MessageCircle size={40} /></span>{/if}
				<p class="sentence" aria-live="assertive">{sentence}</p>
			</div>
			<div class="actions">
				<button class="again btn-primary" aria-label={t('voice.askAgain')} title={t('voice.askAgain')} onclick={() => voice.listen()} use:tapBounce><Mic size={30} /></button>
				<button class="again btn-ghost btn-strong" aria-label={t('voice.close')} title={t('voice.close')} onclick={() => voice.close()} use:tapBounce><X size={26} /></button>
			</div>
		{:else if voice.phase === 'error'}
			<p class="prompt err" aria-live="assertive">{t(ERROR_KEY[voice.error ?? 'no-speech'])}</p>
			{#if voice.error !== 'unsupported' && voice.error !== 'denied'}
				<button class="mic btn-primary" aria-label={t('voice.askAgain')} title={t('voice.askAgain')} onclick={() => voice.listen()} use:tapBounce><Mic size={56} /></button>
			{/if}
			{@render field()}
			<button class="done btn-surface btn-strong" aria-label={t('voice.done')} title={t('voice.done')} disabled={!voice.transcript.trim()} onclick={() => voice.submit()} use:tapBounce><Check size={20} /></button>
		{/if}

		{#if voice.phase !== 'thinking' && !tight}
			<div class="ai">
				<button type="button" class="ai-line btn-ghost btn-muted" aria-expanded={aiShown} onclick={() => (aiOpen = !aiShown)}>
					{t('ai.engine')}: {aiName} <ChevronDown size={16} />
				</button>
				{#if aiShown}<AiEnginePicker feature="voice" onchange={() => voice.reask()} />{/if}
			</div>
		{/if}
	</div>
	</Sheet>
{/if}

<style>
	.sheet {
		position: fixed; left: 0; right: 0; bottom: var(--covered, 0px); z-index: 81;
		max-width: 560px; margin: 0 auto;
		max-height: calc(92dvh - var(--covered, 0px)); overflow-y: auto; overscroll-behavior: contain;
		background: var(--color-surface-2);
		border: 1px solid var(--color-border); border-bottom: none;
		border-radius: 24px 24px 0 0;
		padding: 28px 20px calc(24px + env(safe-area-inset-bottom, 0px));
		display: flex; flex-direction: column; align-items: center; gap: 18px;
		box-shadow: 0 -12px 48px rgba(0, 0, 0, 0.55);
		text-align: center;
	}
	.x { position: absolute; top: 10px; inset-inline-end: 10px; width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; cursor: pointer; }
	.prompt { font-size: 1.5rem; font-weight: 700; line-height: 1.3; margin: 12px 40px 0; color: var(--color-text); }
	.prompt.err { color: var(--color-text); font-size: 1.3rem; }
	.mic {
		position: relative; width: 132px; height: 132px; border-radius: 50%;
		display: grid; place-items: center; cursor: pointer;
	}
	.mic .ring { position: absolute; inset: -10px; border-radius: 50%; border: 4px solid var(--color-primary); opacity: 0.6; animation: voice-pulse 1.4s ease-out infinite; }
	@keyframes voice-pulse { from { transform: scale(0.92); opacity: 0.7; } to { transform: scale(1.25); opacity: 0; } }
	.heard { font-size: 1.6rem; font-weight: 600; min-height: 2.2em; margin: 0; color: var(--color-text); word-break: break-word; }
	.done { min-height: 56px; padding: 0 32px; border-radius: 28px; font-size: 1.2rem; font-weight: 700; cursor: pointer; }
	/* The kit's radio list drawn as chips: the circle is hidden, its input covers the chip. */
	.sheet :global(.langs.langs) { font: inherit; }
	.sheet :global(.langs.langs .ax-radio__list) { flex-flow: row wrap; gap: 8px; justify-content: center; }
	.sheet :global(.langs.langs .ax-radio__row) { position: relative; align-items: center; min-height: 44px; padding: 0 18px; border-radius: 22px; border: 1px solid var(--color-border); }
	.sheet :global(.langs.langs .ax-radio__control) { position: static; width: 0; margin-inline-end: -0.625rem; }
	.sheet :global(.langs.langs .ax-radio__circle) { display: none; }
	.sheet :global(.langs.langs .ax-radio__item-label) { font-size: 1.05rem; font-weight: 400; color: var(--color-text-muted); }
	.sheet :global(.langs.langs .ax-radio__row:has(:checked)) { background: var(--color-surface); border-color: var(--color-primary); }
	.sheet :global(.langs.langs .ax-radio__row:has(:checked) .ax-radio__item-label) { font-weight: 700; color: var(--color-primary); }
	.sheet :global(.langs.langs .ax-radio__row:has(:focus-visible)) { outline: 2px solid var(--color-primary); outline-offset: 2px; }
	.said { margin: 12px 40px 0; font-size: 1.15rem; color: var(--color-text-muted); }
	.said span { display: block; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; }
	.spinner { display: flex; flex-direction: column; align-items: center; gap: 12px; font-size: 1.4rem; font-weight: 600; color: var(--color-text); padding: 24px 0; }
	.spinner :global(.spin) { animation: voice-spin 1s linear infinite; color: var(--color-primary); }
	@keyframes voice-spin { to { transform: rotate(360deg); } }
	.sheet > * { flex: none; }
	.done:disabled { opacity: 0.4; }
	.examples { color: var(--color-text-muted); font-size: 1rem; }
	.examples p, .examples ul { margin: 0; padding: 0; list-style: none; }
	.examples li { color: var(--color-text); font-size: 1.25rem; font-weight: 600; line-height: 1.6; }
	.card { width: 100%; display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 18px; border-radius: 20px; background: var(--color-surface); border: 2px solid var(--color-border); }
	.glyph { color: var(--color-primary); display: grid; place-items: center; }
	.sentence { font-size: 1.4rem; font-weight: 600; line-height: 1.3; margin: 0; color: var(--color-text); word-break: break-word; }
	.actions { width: 100%; display: flex; flex-direction: column; gap: 12px; }
	.again, .all { width: 100%; min-height: 60px; border-radius: 20px; display: flex; align-items: center; justify-content: center; gap: 12px; font-size: 1.25rem; font-weight: 800; cursor: pointer; }
	.rows { width: 100%; display: flex; flex-direction: column; gap: 8px; }
	.row { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 8px; border-radius: 14px; text-align: start; cursor: pointer; }
	.row-art { width: 48px; height: 48px; border-radius: 8px; overflow: hidden; flex: none; position: relative; }
	.row-art :global(img) { width: 100%; height: 100%; object-fit: cover; }
	.row-text { display: flex; flex-direction: column; min-width: 0; }
	.row-text b { font-size: 1.1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.row-text small { font-size: 0.95rem; color: var(--color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	/* Keyboard up: everything shrinks and stacks; nothing overlaps, and the rest scrolls. */
	.sheet.tight { gap: 8px; padding-top: 12px; padding-bottom: 12px; }
	.tight .prompt { font-size: 1.05rem; margin-top: 0; }
	.tight .mic { width: 64px; height: 64px; }
	.tight .done { min-height: 48px; }
	.type { width: 100%; display: flex; gap: 8px; }
	.ai { width: 100%; display: flex; flex-direction: column; align-items: center; gap: 12px; }
	.ai-line { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 16px; border-radius: 22px; font-size: 0.95rem; cursor: pointer; }
	.ai-line[aria-expanded='true'] :global(svg) { transform: rotate(180deg); }
	.type input { flex: 1; min-width: 0; min-height: 56px; border-radius: 16px; border: 2px solid var(--color-border); background: var(--color-surface); color: var(--color-text); font-size: 1.2rem; padding: 0 16px; }
</style>
