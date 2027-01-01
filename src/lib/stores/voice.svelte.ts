// AI voice button — the runes store (quick-261122-voice).
//
// Flow (Hector 2026-11-23: do it, do not announce it):
//   tap the big button → `listening` (words shown live) ⇄ `typing` (the same button switches)
//   → the sentence is finished (voice-endpoint.ts, or the Done button / Enter)
//   → `thinking`: intent, then search, then the song is made ready, all while the current song plays
//   → it happens; the sheet closes; a toast says what happened and carries a real Undo.
//
// Nothing between the sentence and the action asks for an OK. Two things stop the sheet instead:
//   `choose` — not sure enough (voice-confidence.ts), several songs were asked for, or a playlist has
//              to be picked: one list of real choices;
//   `card`   — there is nothing to do: an answer to a question, or why it was not possible.
//
// Decisions:
//  - STT: hybrid — Web Speech where present, Whisper upload otherwise (voice-capture.ts).
//  - AI: Workers AI behind a monthly neuron cap + KV cache, rule parser as the never-throw floor
//    (voice-ai.ts / voice-intent.ts). Commands the rules settle alone never leave the device.
//  - One text: spoken and typed words live in `transcript`; whichever came last is what is sent.
//  - The music pauses only while the microphone is open (it would hear itself) and comes back the
//    moment it closes; typing never pauses it. The new song cuts in when it is ready to sound.
//
// House rules: stores emit raw data, never localized text (the sheet maps reasons → t());
// every async step is generation-guarded (`gen`) so a cancel/re-listen supersedes it.
import { browser } from '$app/environment';
import type { Track } from '$lib/sources/types';
import { player, type PlaybackSnapshot } from '$lib/stores/player.svelte';
import { library } from '$lib/stores/library.svelte';
import { history } from '$lib/stores/history.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { downloads } from '$lib/stores/downloads.svelte';
import { logAction } from '$lib/stores/actionLog.svelte';
import { searchAll } from '$lib/services/catalog';
import { dedupeShelfList, sameSongKey } from '$lib/services/dedupe';
import { ensureFoldReady } from '$lib/services/zh-convert';
import { canFadeVolume } from '$lib/services/sleep-timer';
import { rankSearchResults, lyricOriginalAsk } from '$lib/services/search-rank';
import { resolveLyricOriginal } from '$lib/services/lyric-original';
import { apiFetch } from '$lib/services/api-base';
import { aiEngine } from '$lib/stores/ai-engine.svelte';
import { pickBody, type AiError } from '$lib/config/ai-engines';
import {
	isCompleteCommand,
	isConfidentLocal,
	normalizeIntent,
	parseIntentLocal,
	resolveVoiceLang,
	wantsSeveral,
	type ControlAction,
	type VoiceIntent,
	type VoiceLang
} from '$lib/services/voice-intent';
import { captureMode, startCapture, stopSpeaking, type CaptureError, type CaptureHandle } from '$lib/services/voice-capture';
import { createEndpointer } from '$lib/services/voice-endpoint';
import { confidence, foundScore, isSure, understoodScore } from '$lib/services/voice-confidence';
import { CHOICES, LIST_CAP, controlFor, pickArtistTracks, type VoiceProposal } from '$lib/services/voice-plan';

export type VoicePhase = 'listening' | 'typing' | 'thinking' | 'choose' | 'card' | 'error';
type Undo = (() => void) | null;

const INTENT_TIMEOUT_MS = 8000;
const PICKED_TIMEOUT_MS = 22_000;
const SEARCH_TIMEOUT_MS = 7000;
/** After an automatic stop the words stay readable this long, however fast the action is. */
const READABLE_MS = 400;
const VOLUME_STEP = 0.2;

class Voice {
	open = $state(false);
	phase = $state<VoicePhase>('listening');
	/** THE sentence: live words, the final transcript, or what was typed. The last edit wins. */
	transcript = $state('');
	proposal = $state<VoiceProposal | null>(null);
	error = $state<CaptureError | null>(null);
	/** Counts visits, so the examples move on each time. */
	visits = $state(0);
	/** Bumped when something was done — the host shows the toast off it, with Undo when there is one. */
	executed = $state<{ n: number; proposal: VoiceProposal | null; undo: Undo }>({ n: 0, proposal: null, undo: null });

	// Plain fields — internal guards the UI never reads (house convention).
	private gen = 0;
	private capture: CaptureHandle | null = null;
	private abort: AbortController | null = null;
	/** Music was playing when the mic opened — it resumes the moment the mic closes. */
	private ducked = false;
	/** Music was on when the request was made (`player.playing` lags while it resumes). */
	private musicOn = false;
	/** This microphone session has produced words. */
	private spoke = false;
	/** The listener pressed Done: take what was heard, finished sentence or not. */
	private finishing = false;
	private volumeWorks: boolean | null = null;
	private ear = createEndpointer((text, why) => {
		logAction('voice.autostop', { why });
		this.transcript = text;
		this.capture?.abort();
		this.capture = null;
		void this.understand(text, this.gen, this.heardSure, true);
	});
	private heardSure: number | undefined;

	get lang(): VoiceLang {
		const nav = browser && typeof navigator !== 'undefined' ? [...(navigator.languages ?? [navigator.language])] : [];
		return resolveVoiceLang(settings.voiceLang, settings.appLang, nav);
	}

	get supported(): boolean {
		return browser && captureMode() !== 'none';
	}

	/** What a command could act on right now — the examples only teach what works. */
	get can(): { song: boolean; volume: boolean; liked: boolean } {
		return { song: !!player.current, volume: !!player.current && this.canSetVolume(), liked: library.liked.length > 0 };
	}

	/** iOS ignores volume writes. Asked once, on a spare element, so the song never blinks. */
	private canSetVolume(): boolean {
		this.volumeWorks ??= typeof Audio === 'function' && canFadeVolume(new Audio());
		return this.volumeWorks;
	}

	/** Entry point — MUST be called from the tap handler (Web Speech needs the user gesture). */
	start() {
		if (!browser) return;
		history.load();
		void ensureFoldReady();
		this.open = true;
		this.visits++;
		this.listen();
	}

	/** Open the microphone. `keep`: typed words stay until the first spoken one replaces them. */
	listen({ keep = false } = {}) {
		const gen = this.reset('listening');
		stopSpeaking();
		if (!keep || captureMode() !== 'speech') this.transcript = '';
		this.duck();
		logAction('voice.listen', { lang: this.lang, mode: captureMode() });
		this.openMic(gen, '');
	}

	/** `said`: the unfinished start of the sentence, when the recogniser gave up in the middle of it. */
	private openMic(gen: number, said: string) {
		const join = (text: string) => (said ? `${said}${/\p{Script=Han}$/u.test(said) ? '' : ' '}${text}` : text);
		this.capture = startCapture(this.lang, settings.appLang, {
			onInterim: (text, sure) => {
				if (gen !== this.gen || !text) return;
				this.spoke = true;
				this.heardSure = sure;
				this.transcript = join(text);
				if (!this.finishing) this.ear.hear(this.transcript);
			},
			onUploading: () => {
				if (gen !== this.gen) return;
				this.phase = 'thinking';
				this.unduck();
			},
			onFinal: (text, sure) => {
				if (gen !== this.gen) return;
				this.ear.cancel();
				this.capture = null;
				this.transcript = join(text);
				if (!said && !this.finishing && !isCompleteCommand(this.transcript)) {
					// The browser ends at the first breath. "播張學友嘅…" is not a request yet: listen on, once.
					this.phase = 'listening';
					this.duck(); // a recorded clip gave the music back while it was being read
					return this.openMic(gen, this.transcript);
				}
				void this.understand(this.transcript, gen, sure, !this.finishing);
			},
			onError: (code) => {
				if (gen !== this.gen) return;
				this.ear.cancel();
				this.capture = null;
				if (said) return void this.understand(said, gen, this.heardSure);
				this.unduck();
				if (code === 'no-speech' && this.transcript) {
					this.phase = 'typing'; // the typed words are still there; nothing was lost
					return;
				}
				logAction('voice.error', { code });
				this.error = code;
				this.phase = 'error';
			}
		}, aiEngine.pick('voice'));
	}

	/** The big button: microphone ⇄ keyboard. The words so far come along and can be edited. */
	toggleInput() {
		if (this.phase === 'typing') return this.listen({ keep: true });
		this.reset('typing');
		this.unduck();
	}

	/** The chips rule both ways of asking; an open microphone restarts in the new language. */
	setLang(lang: VoiceLang) {
		settings.voiceLang = lang;
		settings.save();
		if (this.phase === 'listening') this.listen();
	}

	/** The one Done button (and Enter): send the sentence, spoken or typed. */
	submit() {
		if (this.phase === 'listening' && (this.spoke || !this.transcript)) {
			this.finishing = true;
			this.ear.cancel();
			this.capture?.stop();
			return;
		}
		this.submitText(this.transcript);
	}

	submitText(text: string) {
		const t = text.trim();
		if (!t) return;
		const gen = this.reset('thinking');
		this.transcript = t;
		void this.understand(t, gen, 1);
	}

	/** Another engine was picked on the card: ask it the same sentence. */
	reask() {
		if ((this.phase === 'card' || this.phase === 'choose') && this.transcript) this.submitText(this.transcript);
	}

	/** THE pipeline, for spoken and typed words alike. `heard` = how sure the recogniser was. */
	private async understand(text: string, gen: number, heard?: number, auto = false) {
		this.phase = 'thinking';
		const readable = auto ? new Promise((r) => setTimeout(r, READABLE_MS)) : null;
		const signal = this.newSignal();
		const rules = parseIntentLocal(text);
		const command = isConfidentLocal(text, rules);
		this.musicOn = player.playing || this.ducked;
		if (command && rules.kind === 'pause') this.ducked = false; // it is paused already: no blip of sound
		else this.unduck();
		const { intent, via } = command ? { intent: rules, via: 'ai' as const } : await this.fetchIntent(text, rules, signal);
		if (gen !== this.gen) return;
		logAction('voice.intent', { kind: intent.kind, query: intent.query });
		const proposal = await this.propose(intent, signal, (tracks) =>
			confidence(heard, understoodScore(intent, rules, via), foundScore(intent, tracks)), wantsSeveral(text));
		await readable;
		if (gen !== this.gen) return;
		await this.settle(proposal, gen, signal);
	}

	/** Do it, or show what has to be picked or read. */
	private async settle(p: VoiceProposal, gen: number, signal: AbortSignal): Promise<void> {
		if (p.kind === 'answer' || p.kind === 'none' || p.kind === 'choose' || p.kind === 'choose-playlist') {
			this.proposal = p;
			this.phase = p.kind === 'choose' || p.kind === 'choose-playlist' ? 'choose' : 'card';
			return;
		}
		let undo: Undo;
		this.movedOn = () => false;
		if (p.kind === 'play-song' || p.kind === 'play-list') {
			const tracks = p.kind === 'play-song' ? [p.track] : p.tracks;
			const ready = await player.firstReady(tracks, signal);
			if (gen !== this.gen) return;
			if (!ready) return this.settle({ kind: 'none', reason: 'not-found', query: p.kind === 'play-song' ? p.track.title : p.label || tracks[0].title }, gen, signal);
			undo = this.play(p, ready);
		} else if (p.kind === 'control') undo = this.control(p.action);
		else if (p.kind === 'like') undo = this.like(p.track);
		else if (p.kind === 'download') undo = this.download(p.track);
		else return;
		this.done(p, undo);
	}

	/** True when the song of the last request was left for another one: its toast must go (reactive). */
	movedOn: () => boolean = () => false;

	private done(p: VoiceProposal, undo: Undo) {
		logAction('voice.done', { kind: p.kind, undo: !!undo });
		this.executed = { n: this.executed.n + 1, proposal: p, undo };
		this.dismiss();
	}

	private async fetchIntent(text: string, rules: VoiceIntent, signal: AbortSignal): Promise<{ intent: VoiceIntent; via: 'rules' | 'ai' }> {
		const ai = aiEngine.pick('voice');
		// A picked chat engine reasons before it answers; the built-in one does not.
		const timeout = AbortSignal.timeout(ai.engine === 'auto' ? INTENT_TIMEOUT_MS : PICKED_TIMEOUT_MS);
		try {
			const res = await apiFetch('/api/voice/intent', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ text, lang: this.lang, ...pickBody(ai) }),
				signal: AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal
			});
			const data = (await res.json()) as { intent?: unknown; via?: string; error?: AiError; detail?: string };
			ai.onError?.(data.error ?? null, data.detail);
			return { intent: normalizeIntent(data.intent), via: data.via === 'rules' ? 'rules' : 'ai' };
		} catch (e) {
			if (!signal.aborted) ai.onError?.('failed', (e as Error)?.message);
			// Offline / route down — the same rules the edge falls back to.
			return { intent: rules, via: 'rules' };
		}
	}

	/** Search with a time cap, keeping the best PARTIAL result if slow sources lag. */
	private async search(query: string, signal: AbortSignal): Promise<Track[]> {
		let latest: Track[] = [];
		const done = searchAll(query, 1, {}, signal, (p) => {
			latest = p.interleaved;
		})
			.then((r) => {
				latest = r.interleaved;
			})
			.catch(() => {});
		await Promise.race([done, new Promise((r) => setTimeout(r, SEARCH_TIMEOUT_MS))]);
		await ensureFoldReady(); // 张学友 and 張學友 are one name to the matcher
		// quick-261210-fame (spec #4): voice plays its top-1 WITHOUT confirmation, so it ranks through
		// THE search ranker — the same order the search page shows (was: unranked dedupe order).
		// conv-524: voice plays its top-1 unconfirmed, so a sung/spoken lyric line gets the same
		// split-pool original tie-break the search page applies before its terminal ranking.
		const hint = await resolveLyricOriginal(lyricOriginalAsk(latest, query, settings.preferredSource));
		return rankSearchResults(latest, query, settings.preferredSource, hint).tracks;
	}

	private async propose(
		intent: VoiceIntent,
		signal: AbortSignal,
		sureOf: (tracks: Track[]) => number,
		several: boolean
	): Promise<VoiceProposal> {
		const none = (reason: Extract<VoiceProposal, { kind: 'none' }>['reason'], query = ''): VoiceProposal => ({ kind: 'none', reason, query });
		const control = controlFor(intent.kind);
		if (control) {
			if (control === 'volume_up' || control === 'volume_down') return this.canSetVolume() ? { kind: 'control', action: control } : none('no-volume');
			if (player.current) return { kind: 'control', action: control };
			// "Resume" with nothing loaded = carry on where they left off → last played song.
			const last = control === 'resume' ? (dedupeShelfList(history.entries) as Track[]) : [];
			return last.length ? { kind: 'play-list', source: 'history', label: '', tracks: last.slice(0, LIST_CAP) } : none('nothing-playing');
		}
		switch (intent.kind) {
			case 'answer':
				return { kind: 'answer', text: intent.answer };
			case 'like':
			case 'download':
				return player.current ? { kind: intent.kind, track: player.current } : none('nothing-playing');
			case 'add_to_playlist':
				return player.current ? { kind: 'choose-playlist', track: player.current } : none('nothing-playing');
			case 'play_liked': {
				const list = dedupeShelfList(library.liked);
				return list.length ? { kind: 'play-list', source: 'liked', label: '', tracks: list.slice(0, LIST_CAP * 5) } : none('no-liked');
			}
			case 'play_history': {
				const list = dedupeShelfList(history.entries) as Track[];
				return list.length ? { kind: 'play-list', source: 'history', label: '', tracks: list.slice(0, LIST_CAP) } : none('no-history');
			}
			case 'play_song':
			case 'play_artist':
			case 'play_genre': {
				const found = await this.search(intent.query, signal);
				if (!found.length) return none('not-found', intent.query);
				const list = intent.kind === 'play_artist' ? pickArtistTracks(found, intent.query) : found.slice(0, LIST_CAP);
				const score = sureOf(list);
				const sure = isSure(score);
				logAction('voice.confidence', { score: Math.round(score * 100) / 100, sure });
				if (!sure) return { kind: 'choose', why: 'unsure', label: intent.query, tracks: list.slice(0, CHOICES) };
				if (several && intent.kind === 'play_artist') return { kind: 'choose', why: 'several', label: intent.query, tracks: list };
				if (intent.kind === 'play_song') return { kind: 'play-song', track: list[0] };
				return { kind: 'play-list', source: intent.kind === 'play_artist' ? 'artist' : 'genre', label: intent.query, tracks: list };
			}
			default:
				return none('not-understood');
		}
	}

	/** One of the listed songs was tapped. */
	choose(uid: string) {
		const p = this.proposal;
		const track = p?.kind === 'choose' && p.tracks.find((t) => t.uid === uid);
		if (track) this.runPicked({ kind: 'play-song', track });
	}

	chooseAll() {
		const p = this.proposal;
		if (p?.kind === 'choose') this.runPicked({ kind: 'play-list', source: 'artist', label: p.label, tracks: p.tracks });
	}

	private runPicked(p: VoiceProposal) {
		const gen = this.reset('thinking');
		void this.settle(p, gen, this.newSignal());
	}

	/** Put the song in a playlist (`null` = a new one called `name`). */
	addToPlaylist(id: string | null, name = '') {
		const p = this.proposal;
		if (p?.kind !== 'choose-playlist') return;
		const made = id === null ? library.createPlaylist(name) : null;
		const target = made?.id ?? id!;
		const size = () => library.playlists.find((x) => x.id === target)?.tracks.length ?? 0;
		const before = size();
		library.addToPlaylist(target, p.track);
		const added = size() > before;
		this.done({ kind: 'playlist-added', track: p.track },
			made ? () => library.deletePlaylist(made.id) : added ? () => library.removeFromPlaylist(target, p.track.uid) : null);
	}

	private snapshot(): PlaybackSnapshot {
		return { ...player.snapshotPlayback(), playing: this.musicOn };
	}

	/** The cut: `ready` can sound now, so the old song stops exactly when this one starts. What was
	 *  asked for is the seed: a song grows similar songs after it, a list plays on and then grows. */
	private play(p: Extract<VoiceProposal, { kind: 'play-song' | 'play-list' }>, ready: Track): Undo {
		const before = this.snapshot();
		const played = history.entries;
		if (p.kind === 'play-song') {
			player.setQueue([ready], 'search');
			void player.play(ready, { fresh: true, forceGenerated: true });
		} else {
			const ctx = p.source === 'liked' ? 'liked' : p.source === 'history' ? 'history' : 'search';
			player.setListQueue([ready, ...p.tracks.filter((t) => t.uid !== ready.uid && !sameSongKey(t, ready))], ctx);
			void player.play(ready, { fresh: true, sameList: true });
		}
		// Once the listener has picked something else by themselves, this Undo is over.
		let began = false;
		const asked = p.kind === 'play-song' ? [ready] : p.tracks;
		this.movedOn = () => {
			const ours = asked.some((t) => t.uid === player.current?.uid || (!!player.current && sameSongKey(t, player.current)));
			began ||= ours;
			return began && !ours;
		};
		const movedOn = this.movedOn;
		return () => {
			if (movedOn()) return;
			history.rewind(played);
			player.restorePlayback(before, { seek: true });
		};
	}

	/** Run a player control; returns how to take it back (null = it was like that already). */
	private control(action: ControlAction): Undo {
		const flip = () => player.toggle();
		switch (action) {
			case 'pause':
				if (player.playing) flip();
				return this.musicOn ? () => void (player.playing || flip()) : null;
			case 'resume':
				if (this.musicOn) return null;
				if (!player.playing) flip();
				return () => void (player.playing && flip());
			case 'next':
			case 'previous': {
				const before = this.snapshot();
				const played = history.entries;
				if (action === 'next') player.next();
				else player.prev();
				return () => {
					history.rewind(played);
					player.restorePlayback(before, { seek: true });
				};
			}
			case 'shuffle_on':
			case 'shuffle_off': {
				if (player.shuffle === (action === 'shuffle_on')) return null;
				const before = player.snapshotPlayback();
				player.toggleShuffle();
				return () => {
					// The song moved on meanwhile: give the mode back, leave the song alone.
					if (player.current?.uid === before.current?.uid) player.restorePlayback({ ...before, playing: player.playing });
					else if (player.shuffle !== before.shuffle) player.toggleShuffle();
				};
			}
			case 'repeat_one':
			case 'repeat_off': {
				const was = player.repeatMode;
				if (was === (action === 'repeat_one' ? 'one' : 'off')) return null;
				player.cycleRepeat();
				return () => void (player.repeatMode !== was && player.cycleRepeat());
			}
			case 'volume_up':
			case 'volume_down': {
				const { volume, muted } = player;
				if (muted && action === 'volume_up') player.toggleMute();
				player.setVolume(volume + (action === 'volume_up' ? VOLUME_STEP : -VOLUME_STEP));
				if (player.volume === volume && player.muted === muted) return null;
				return () => {
					player.setVolume(volume);
					if (player.muted !== muted) player.toggleMute();
				};
			}
		}
	}

	private like(track: Track): Undo {
		if (library.isLikedTrack(track)) return null;
		library.toggleLike(track);
		return () => void (library.isLikedTrack(track) && library.toggleLike(track));
	}

	private download(track: Track): Undo {
		if (downloads.isBusy(track) || library.downloadUidFor(track)) return null;
		const result = downloads.enqueue(track);
		return () => {
			const job = downloads.jobFor(track);
			if (job && downloads.isBusy(track)) downloads.cancel(job.id);
			// A file that landed before (or during) the undo goes too.
			void result.then(() => library.isDownloaded(track.uid) && library.removeDownload(track.uid));
		};
	}

	close() {
		this.dismiss();
	}

	private dismiss() {
		this.reset('listening');
		stopSpeaking();
		this.unduck();
		this.open = false;
		this.transcript = '';
	}

	/** Supersede whatever is running and go to `phase`; returns the new generation. */
	private reset(phase: VoicePhase): number {
		this.ear.cancel();
		this.capture?.abort();
		this.capture = null;
		this.abort?.abort();
		this.abort = null;
		this.proposal = null;
		this.error = null;
		this.spoke = this.finishing = false;
		this.heardSure = undefined;
		this.phase = phase;
		return ++this.gen;
	}

	private newSignal(): AbortSignal {
		this.abort = new AbortController();
		return this.abort.signal;
	}

	private duck() {
		if (!player.playing) return;
		this.ducked = true;
		player.toggle();
	}

	private unduck() {
		if (this.ducked && !player.playing && player.current) player.toggle();
		this.ducked = false;
	}
}

export const voice = new Voice();
