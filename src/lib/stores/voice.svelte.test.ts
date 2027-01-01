// The voice button, spoken or typed: the request simply happens, with a real Undo; the sheet stops only
// when there is a choice to make or nothing to do. Mic, network, search, player and library are stubbed;
// the intent parser, the endpointer, the confidence score and the proposal helpers are real.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import type { CaptureCallbacks } from '$lib/services/voice-capture';

const m = vi.hoisted(() => {
	const player = {
		playing: false,
		current: null as unknown,
		shuffle: false,
		repeatMode: 'off',
		volume: 0.5,
		muted: false,
		toggle: vi.fn(),
		play: vi.fn(),
		setQueue: vi.fn(),
		setListQueue: vi.fn(),
		next: vi.fn(),
		prev: vi.fn(),
		firstReady: vi.fn(),
		restorePlayback: vi.fn(),
		snapshotPlayback: () => ({ current: player.current, playing: player.playing, shuffle: player.shuffle }),
		toggleShuffle: () => void (player.shuffle = !player.shuffle),
		cycleRepeat: () => void (player.repeatMode = player.repeatMode === 'off' ? 'one' : 'off'),
		setVolume: (v: number) => void (player.volume = Math.min(1, Math.max(0, v))),
		toggleMute: () => void (player.muted = !player.muted)
	};
	type List = { id: string; name: string; tracks: { uid: string }[] };
	const library = {
		liked: [] as { uid: string }[],
		playlists: [] as List[],
		downloaded: new Set<string>(),
		isLikedTrack: (t: { uid: string }) => library.liked.some((x) => x.uid === t.uid),
		toggleLike: (t: { uid: string }) =>
			void (library.liked = library.isLikedTrack(t) ? library.liked.filter((x) => x.uid !== t.uid) : [t, ...library.liked]),
		createPlaylist: (name: string) => {
			const made = { id: 'new', name, tracks: [] };
			library.playlists = [...library.playlists, made];
			return made;
		},
		addToPlaylist: (id: string, t: { uid: string }) => {
			const list = library.playlists.find((x) => x.id === id)!;
			if (!list.tracks.some((x) => x.uid === t.uid)) list.tracks.push(t);
		},
		removeFromPlaylist: (id: string, uid: string) => {
			const list = library.playlists.find((x) => x.id === id)!;
			list.tracks = list.tracks.filter((x) => x.uid !== uid);
		},
		deletePlaylist: (id: string) => void (library.playlists = library.playlists.filter((x) => x.id !== id)),
		downloadUidFor: (t: { uid: string }) => (library.downloaded.has(t.uid) ? t.uid : null),
		isDownloaded: (uid: string) => library.downloaded.has(uid),
		removeDownload: (uid: string) => void library.downloaded.delete(uid)
	};
	const downloads = {
		job: null as { id: string } | null,
		isBusy: () => !!downloads.job,
		jobFor: () => downloads.job,
		enqueue: vi.fn(),
		cancel: vi.fn(() => void (downloads.job = null))
	};
	return {
		player,
		library,
		downloads,
		history: { entries: [] as unknown[], load: vi.fn(), rewind: vi.fn() },
		searchAll: vi.fn(),
		apiFetch: vi.fn(),
		pick: { engine: 'auto', onError: vi.fn() },
		settings: { voiceLang: 'en', appLang: 'en', preferredSource: 'qq', save: vi.fn() },
		mode: 'speech',
		mics: [] as { lang: string; cb: CaptureCallbacks; stop: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn> }[]
	};
});

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/stores/player.svelte', () => ({ player: m.player }));
vi.mock('$lib/stores/library.svelte', () => ({ library: m.library }));
vi.mock('$lib/stores/history.svelte', () => ({ history: m.history }));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: m.settings }));
vi.mock('$lib/stores/downloads.svelte', () => ({ downloads: m.downloads }));
vi.mock('$lib/services/sleep-timer', () => ({ canFadeVolume: () => true }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/stores/ai-engine.svelte', () => ({ aiEngine: { pick: () => m.pick } }));
vi.mock('$lib/services/catalog', () => ({ searchAll: m.searchAll }));
vi.mock('$lib/services/lyric-original', () => ({ resolveLyricOriginal: async () => null }));
vi.mock('$lib/services/api-base', async (orig) => ({
	...(await orig<typeof import('$lib/services/api-base')>()),
	apiFetch: m.apiFetch
}));
vi.mock('$lib/services/voice-capture', () => ({
	captureMode: () => m.mode,
	stopSpeaking: () => {},
	startCapture: (lang: string, _a: string, cb: CaptureCallbacks) => {
		const mic = { lang, cb, stop: vi.fn(), abort: vi.fn() };
		m.mics.push(mic);
		return mic;
	}
}));

import { voice } from './voice.svelte';
import { ensureFoldReady } from '$lib/services/zh-convert';

const song = (n: number, over: Partial<Track> = {}): Track =>
	({ uid: `qq-${n}`, source: 'qq', songid: `${n}`, title: `Song ${n}`, artist: 'Adele', album: '', ...over }) as Track;
const mic = () => m.mics[m.mics.length - 1];
const reply = (kind: string, query = '', answer = '') => new Response(JSON.stringify({ intent: { kind, query, answer } }));
const intent = (kind: string, query = '', answer = '') => m.apiFetch.mockImplementation(async () => reply(kind, query, answer));
const found = (...tracks: Track[]) => m.searchAll.mockResolvedValue({ interleaved: tracks });
const shows = (phase: string) => vi.waitFor(() => expect(voice.phase).toBe(phase));
const uids = (list: unknown) => (list as Track[]).map((t) => t.uid);
const undo = () => voice.executed.undo?.();

/** Type it and wait until it has been done. */
async function done(text: string) {
	const n = voice.executed.n;
	voice.start();
	voice.toggleInput();
	voice.transcript = text;
	voice.submit();
	await vi.waitFor(() => expect(voice.executed.n).toBe(n + 1));
	expect(voice.open).toBe(false);
}
async function asked(text: string, phase: string) {
	voice.submitText(text);
	await shows(phase);
}

beforeAll(() => ensureFoldReady()); // loaded on first use; cold, it outlasts waitFor on a busy host
beforeEach(() => {
	voice.close();
	const { player, library, downloads } = m;
	for (const f of [player.toggle, player.play, player.setQueue, player.setListQueue, player.next, player.prev, player.firstReady, player.restorePlayback, m.searchAll, m.apiFetch, m.pick.onError, m.history.rewind, downloads.enqueue, downloads.cancel])
		f.mockReset();
	player.toggle.mockImplementation(() => void (player.playing = !player.playing));
	player.firstReady.mockImplementation(async (list: Track[]) => list[0]);
	downloads.cancel.mockImplementation(() => void (downloads.job = null));
	Object.assign(player, { playing: false, current: null, shuffle: false, repeatMode: 'off', volume: 0.5, muted: false });
	library.liked = [];
	library.playlists = [];
	library.downloaded.clear();
	downloads.job = null;
	m.history.entries = [];
	m.settings.voiceLang = 'en';
	m.mode = 'speech';
	m.searchAll.mockResolvedValue({ interleaved: [] });
	m.mics.length = 0;
	vi.stubGlobal('Audio', class {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('VOICE-DIRECT-GATE a request happens without a confirm step', () => {
	it.each(['spoken', 'typed'])('%s: the song plays, the sheet closes, nothing asks for an OK', async (how) => {
		intent('play_song', 'hello');
		found(song(1, { title: 'Hello' }));
		const n = voice.executed.n;
		voice.start();
		if (how === 'spoken') {
			mic().cb.onInterim('play hel');
			expect(voice.transcript).toBe('play hel');
			mic().cb.onFinal('play hello');
		} else {
			voice.toggleInput();
			voice.transcript = 'play hello';
			voice.submit();
		}
		await vi.waitFor(() => expect(voice.executed.n).toBe(n + 1));
		expect(uids(m.player.setQueue.mock.calls[0][0])).toEqual(['qq-1']);
		expect(m.player.play.mock.calls[0]).toMatchObject([{ uid: 'qq-1' }, { fresh: true, forceGenerated: true }]);
		expect(voice.executed.proposal).toMatchObject({ kind: 'play-song', track: { uid: 'qq-1' } });
		expect(voice.open).toBe(false);
	});

	it('the old song plays on until the new one is ready, then the cut', async () => {
		m.player.current = song(9);
		m.player.playing = true;
		intent('play_song', 'hello');
		found(song(1, { title: 'Hello' }));
		let ready!: (t: Track) => void;
		m.player.firstReady.mockReturnValue(new Promise((r) => (ready = r)));
		voice.start();
		mic().cb.onFinal('play hello');
		await vi.waitFor(() => expect(m.player.firstReady).toHaveBeenCalled());
		expect([voice.phase, m.player.playing]).toEqual(['thinking', true]);
		expect(m.player.setQueue).not.toHaveBeenCalled();
		ready(song(1, { title: 'Hello' }));
		await vi.waitFor(() => expect(m.player.play).toHaveBeenCalledTimes(1));
	});

	it('undo puts back the song, its queue and the history', async () => {
		m.player.current = song(9);
		m.player.playing = true;
		const played = (m.history.entries = [song(9)]);
		intent('play_song', 'hello');
		found(song(1, { title: 'Hello' }));
		await done('play hello');
		undo();
		expect(m.history.rewind).toHaveBeenCalledWith(played);
		expect(m.player.restorePlayback).toHaveBeenCalledWith(expect.objectContaining({ current: song(9), playing: true }), { seek: true });
	});

	it('a song picked by hand after it is not undone', async () => {
		m.player.current = song(9);
		intent('play_song', 'hello');
		found(song(1, { title: 'Hello' }));
		await done('play hello');
		expect(voice.movedOn()).toBe(false); // the old song is still the current one for a moment
		m.player.current = song(1, { title: 'Hello' });
		expect(voice.movedOn()).toBe(false);
		m.player.current = song(5);
		expect(voice.movedOn()).toBe(true);
		undo();
		expect(m.player.restorePlayback).not.toHaveBeenCalled();
		expect(m.history.rewind).not.toHaveBeenCalled();
	});

	it('a song no source can play says so and leaves the music alone', async () => {
		intent('play_song', 'hello');
		found(song(1, { title: 'Hello' }));
		m.player.firstReady.mockResolvedValue(null);
		await asked('play hello', 'card');
		expect(voice.proposal).toMatchObject({ kind: 'none', reason: 'not-found' });
		expect(m.player.setQueue).not.toHaveBeenCalled();
	});

	it('an artist plays as a list of their own songs', async () => {
		intent('play_artist', 'Adele');
		found(song(1), song(2, { artist: 'Someone' }), song(3));
		await done('play songs by Adele');
		expect(uids(m.player.setListQueue.mock.calls[0][0])).toEqual(['qq-1', 'qq-3']);
		expect(m.player.play.mock.calls[0]).toMatchObject([{ uid: 'qq-1' }, { fresh: true, sameList: true }]);
	});
});

describe('VOICE-DIRECT-GATE it stops by itself', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		m.player.current = song(9);
	});

	it('a complete command and a short silence: the mic closes and the command runs', async () => {
		voice.start();
		mic().cb.onInterim('next song');
		await vi.advanceTimersByTimeAsync(1_050);
		expect(voice.phase).toBe('listening');
		await vi.advanceTimersByTimeAsync(100);
		expect(mic().abort).toHaveBeenCalled();
		expect([voice.phase, voice.transcript]).toEqual(['thinking', 'next song']); // readable before it goes
		await vi.advanceTimersByTimeAsync(400);
		expect(m.player.next).toHaveBeenCalledTimes(1);
	});

	it('half a sentence is never cut, however long the pause', async () => {
		voice.start();
		mic().cb.onInterim('play the');
		await vi.advanceTimersByTimeAsync(10_000);
		expect(voice.phase).toBe('listening');
	});

	it('said twice: acts at once, on one copy', async () => {
		voice.start();
		mic().cb.onInterim('next song next song');
		expect([voice.phase, voice.transcript]).toEqual(['thinking', 'next song']);
	});

	it('the browser gives up in mid-sentence: it listens on and joins the words', async () => {
		voice.start();
		mic().cb.onFinal('play the');
		expect([voice.phase, m.mics.length]).toEqual(['listening', 2]);
		mic().cb.onInterim('beatles');
		expect(voice.transcript).toBe('play the beatles');
	});

	it('Done takes what was heard, finished or not', async () => {
		intent('unknown');
		voice.start();
		mic().cb.onInterim('play the');
		voice.submit();
		expect(mic().stop).toHaveBeenCalled();
		mic().cb.onFinal('play the');
		await vi.advanceTimersByTimeAsync(0);
		expect([m.mics.length, voice.phase]).toEqual([1, 'card']);
	});
});

describe('VOICE-DIRECT-GATE not sure, or several wanted: real choices', () => {
	const strangers = [song(1, { title: 'Abc', artist: 'One' }), song(2, { title: 'Def', artist: 'Two' })];

	it('a weak match lists the hits; the tapped one plays with no further step', async () => {
		intent('play_song', 'qwertyuiop');
		found(...strangers);
		await asked('play qwertyuiop', 'choose');
		expect(voice.proposal).toMatchObject({ kind: 'choose', why: 'unsure', tracks: strangers });
		expect(m.player.play).not.toHaveBeenCalled();
		voice.choose('qq-2');
		await vi.waitFor(() => expect(m.player.play.mock.calls[0]?.[0]).toMatchObject({ uid: 'qq-2' }));
	});

	it('"a few songs by X" offers the songs, or all of them', async () => {
		intent('play_artist', '張學友');
		const his = [1, 2, 3].map((n) => song(n, { artist: '張學友' }));
		found(...his);
		await asked('播幾首張學友', 'choose');
		expect(voice.proposal).toMatchObject({ kind: 'choose', why: 'several' });
		voice.chooseAll();
		await vi.waitFor(() => expect(uids(m.player.setListQueue.mock.calls[0]?.[0] ?? [])).toEqual(['qq-1', 'qq-2', 'qq-3']));
	});
});

describe('VOICE-DIRECT-GATE every command can be undone', () => {
	beforeEach(() => {
		m.player.current = song(9);
		m.player.playing = true;
	});

	it.each([
		['pause', () => m.player.playing, false],
		['shuffle on', () => m.player.shuffle, true],
		['repeat this song', () => m.player.repeatMode, 'one'],
		['volume up', () => m.player.volume, 0.7],
		['volume down', () => m.player.volume, 0.3],
		['like this song', () => m.library.liked.length, 1]
	] as [string, () => unknown, unknown][])('%s', async (text, read, after) => {
		m.player.restorePlayback.mockImplementation((s: { shuffle: boolean }) => void (m.player.shuffle = s.shuffle));
		const before = read();
		await done(text);
		expect(read()).toBe(after);
		expect(m.apiFetch).not.toHaveBeenCalled(); // settled by the rules, on this device
		undo();
		expect(read()).toBe(before);
	});

	it('resume', async () => {
		m.player.playing = false;
		await done('resume');
		expect(m.player.playing).toBe(true);
		undo();
		expect(m.player.playing).toBe(false);
	});

	it.each([
		['shuffle off', 'shuffle', true, false],
		['repeat off', 'repeatMode', 'one', 'off']
	] as const)('%s', async (text, key, before, after) => {
		Object.assign(m.player, { [key]: before });
		m.player.restorePlayback.mockImplementation((s: { shuffle: boolean }) => void (m.player.shuffle = s.shuffle));
		await done(text);
		expect(m.player[key]).toBe(after);
		undo();
		expect(m.player[key]).toBe(before);
	});

	it.each([['next song', 'next'], ['previous song', 'prev']] as const)('%s goes back to the same spot', async (text, fn) => {
		await done(text);
		expect(m.player[fn]).toHaveBeenCalledTimes(1);
		undo();
		expect(m.player.restorePlayback).toHaveBeenCalledWith(expect.objectContaining({ current: song(9) }), { seek: true });
	});

	it('download: a running job is cancelled, a file that landed is removed', async () => {
		let land!: () => void;
		m.downloads.enqueue.mockImplementation(() => {
			m.downloads.job = { id: 'j1' };
			return new Promise<void>((r) => (land = r));
		});
		await done('download this song');
		undo();
		expect(m.downloads.cancel).toHaveBeenCalledWith('j1');
		m.library.downloaded.add('qq-9');
		land();
		await vi.waitFor(() => expect(m.library.downloaded.size).toBe(0));
	});

	it('add to a playlist: an old one loses the song, a new one goes away', async () => {
		m.library.playlists = [{ id: 'p', name: 'Mine', tracks: [] }];
		await asked('add this song to a playlist', 'choose');
		voice.addToPlaylist('p');
		expect(uids(m.library.playlists[0].tracks)).toEqual(['qq-9']);
		undo();
		expect(m.library.playlists[0].tracks).toEqual([]);

		await asked('add this song to a playlist', 'choose');
		voice.addToPlaylist(null, 'Fresh');
		expect(m.library.playlists.map((p) => p.name)).toEqual(['Mine', 'Fresh']);
		undo();
		expect(m.library.playlists.map((p) => p.name)).toEqual(['Mine']);
	});

	it('nothing changed, nothing to undo', async () => {
		m.library.liked = [song(9)];
		await done('like this song');
		expect([voice.executed.undo, m.library.liked.length]).toEqual([null, 1]);
	});
});

describe('VOICE-DIRECT-GATE one button, two ways in', () => {
	it('typing keeps the spoken words, and the first new spoken word replaces them', () => {
		voice.start();
		mic().cb.onInterim('play hello');
		voice.toggleInput();
		expect([voice.phase, voice.transcript]).toEqual(['typing', 'play hello']);
		expect(mic().abort).toHaveBeenCalled();
		voice.transcript = 'play halo';
		voice.toggleInput();
		expect([voice.phase, voice.transcript]).toEqual(['listening', 'play halo']);
		mic().cb.onInterim('stop');
		expect(voice.transcript).toBe('stop');
	});

	it('silence after switching back leaves the typed words, ready to send', () => {
		voice.start();
		voice.toggleInput();
		voice.transcript = 'play halo';
		voice.toggleInput();
		mic().cb.onError('no-speech');
		expect([voice.phase, voice.transcript]).toEqual(['typing', 'play halo']);
	});

	it('the chip language rules typing too, and only restarts an open microphone', async () => {
		voice.start();
		voice.toggleInput();
		voice.setLang('yue');
		expect([m.mics.length, voice.phase]).toEqual([1, 'typing']);
		intent('unknown');
		await asked('qwerty', 'card');
		expect(JSON.parse(m.apiFetch.mock.calls[0][1].body)).toMatchObject({ text: 'qwerty', lang: 'yue' });
		voice.listen();
		voice.setLang('cmn');
		expect(mic().lang).toBe('cmn');
	});

	it('empty text sends nothing', () => {
		voice.start();
		voice.toggleInput();
		voice.transcript = '  ';
		voice.submit();
		expect(voice.phase).toBe('typing');
	});
});

describe('understanding falls back and is superseded safely', () => {
	it('uses the built-in rules when the AI route is down, and reports the failure', async () => {
		m.apiFetch.mockRejectedValue(new TypeError('offline'));
		found(song(1, { title: 'Hello' }));
		await done('play hello');
		expect(voice.executed.proposal).toMatchObject({ kind: 'play-song' });
		expect(m.pick.onError).toHaveBeenCalledWith('failed', 'offline');
	});

	it('uses what the fast sources found when a slow one never answers', async () => {
		vi.useFakeTimers();
		intent('play_song', 'hello');
		m.searchAll.mockImplementation((_q, _p, _o, _s, onPartial) => {
			onPartial({ interleaved: [song(1, { title: 'Hello' })] });
			return new Promise(() => {});
		});
		voice.submitText('hello');
		await vi.advanceTimersByTimeAsync(7_000);
		expect(m.player.play.mock.calls[0]?.[0]).toMatchObject({ uid: 'qq-1' });
	});

	it.each(['the AI answer', 'the search', 'the song'])('Close while waiting for %s: nothing plays later', async (stage) => {
		let late!: () => void;
		const held = <T,>(value: T) => new Promise<T>((r) => (late = () => r(value)));
		const hits = { interleaved: [song(1, { title: 'Hello' })] };
		intent('play_song', 'hello');
		m.searchAll.mockResolvedValue(hits);
		const gate = stage === 'the AI answer' ? m.apiFetch : stage === 'the search' ? m.searchAll : m.player.firstReady;
		gate.mockReturnValue(held(stage === 'the AI answer' ? reply('play_song', 'hello') : stage === 'the search' ? hits : song(1)));
		voice.submitText('hello');
		await vi.waitFor(() => expect(gate).toHaveBeenCalled());
		voice.close();
		late();
		await new Promise((r) => setTimeout(r, 20));
		expect(m.player.play).not.toHaveBeenCalled();
		expect([voice.open, voice.proposal, voice.phase]).toEqual([false, null, 'listening']);
	});

	it('speaking again closes the old microphone and ignores its words', () => {
		voice.start();
		const old = mic();
		voice.listen();
		expect(old.abort).toHaveBeenCalled();
		old.cb.onInterim('stale');
		old.cb.onError('network');
		expect([voice.transcript, voice.phase]).toEqual(['', 'listening']);
	});

	it('a microphone refusal is shown', () => {
		voice.start();
		mic().cb.onError('denied');
		expect([voice.phase, voice.error]).toEqual(['error', 'denied']);
	});
});

describe('music while the microphone is open', () => {
	beforeEach(() => {
		m.player.current = song(9);
		m.player.playing = true;
	});

	it('pauses to listen and resumes when the listener closes the sheet', () => {
		voice.start();
		expect(m.player.playing).toBe(false);
		voice.close();
		expect(m.player.playing).toBe(true);
	});

	it('still resumes after "say again"', () => {
		voice.start();
		voice.listen();
		voice.close();
		expect(m.player.playing).toBe(true);
	});

	it('comes back for typing and for the search, not only at the end', () => {
		voice.start();
		voice.toggleInput();
		expect(m.player.playing).toBe(true);
		voice.toggleInput();
		expect(m.player.playing).toBe(false);
		m.apiFetch.mockReturnValue(new Promise(() => {}));
		mic().cb.onFinal('play hello');
		expect([voice.phase, m.player.playing]).toEqual(['thinking', true]);
	});

	it('a recorded half sentence: the music is off again while it listens on', () => {
		voice.start();
		mic().cb.onUploading?.();
		expect(m.player.playing).toBe(true);
		mic().cb.onFinal('play the');
		expect([m.mics.length, m.player.playing]).toEqual([2, false]);
		voice.close();
		expect(m.player.playing).toBe(true);
	});

	it('a spoken "pause" leaves it paused without a blip of sound; undo plays on', async () => {
		const n = voice.executed.n;
		voice.start();
		mic().cb.onFinal('pause');
		await vi.waitFor(() => expect(voice.executed.n).toBe(n + 1));
		expect(m.player.toggle).toHaveBeenCalledTimes(1);
		expect(m.player.playing).toBe(false);
		undo();
		expect(m.player.playing).toBe(true);
	});

	it('does not start music that was not playing before', () => {
		m.player.playing = false;
		voice.start();
		voice.close();
		expect(m.player.toggle).not.toHaveBeenCalled();
	});
});

describe('lists, answers and dead ends', () => {
	it('liked songs play from the top as the liked list', async () => {
		intent('play_liked');
		m.library.liked = [song(1), song(2)];
		await done('play my songs');
		expect(m.player.setListQueue.mock.calls[0][1]).toBe('liked');
		expect(m.player.play.mock.calls[0]).toMatchObject([{ uid: 'qq-1' }, { sameList: true }]);
	});

	it.each([
		['play_liked', 'no-liked'],
		['play_history', 'no-history'],
		['next', 'nothing-playing'],
		['like', 'nothing-playing'],
		['download', 'nothing-playing'],
		['add_to_playlist', 'nothing-playing'],
		['resume', 'nothing-playing'],
		['play_song', 'not-found']
	])('%s with nothing to act on explains why', async (kind, reason) => {
		intent(kind, 'zzz');
		await asked('zzz', 'card');
		expect(voice.proposal).toMatchObject({ kind: 'none', reason });
	});

	it('"resume" with nothing loaded plays the last played songs', async () => {
		m.history.entries = [song(3)];
		await done('resume');
		expect(voice.executed.proposal).toMatchObject({ kind: 'play-list', source: 'history', tracks: [{ uid: 'qq-3' }] });
	});

	it('a question is answered on a card', async () => {
		intent('answer', '', 'Adele sings it.');
		await asked('who sings hello', 'card');
		expect(voice.proposal).toEqual({ kind: 'answer', text: 'Adele sings it.' });
	});
});
