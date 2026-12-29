import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import type { CaptureCallbacks } from '$lib/services/voice-capture';

// The voice button's store (0% covered before the 2026-12-28 burn). Its one promise: NOTHING plays
// until the user presses OK, and OK runs exactly what the card shows. Everything around the store
// is a stub; the state machine, the proposal building and the generation guard are the real code.

const h = vi.hoisted(() => ({
	player: {
		playing: false,
		current: null as unknown,
		toggle: vi.fn(),
		setQueue: vi.fn(),
		setListQueue: vi.fn(),
		play: vi.fn(async () => {}),
		next: vi.fn(),
		prev: vi.fn()
	},
	library: { liked: [] as unknown[] },
	history: { entries: [] as unknown[], load: vi.fn() },
	settings: { voiceLang: 'yue', appLang: 'zh-Hant', preferredSource: 'netease' },
	pick: { engine: 'auto' } as { engine: string; onError?: ReturnType<typeof vi.fn> },
	apiFetch: vi.fn(),
	searchAll: vi.fn(),
	cb: null as CaptureCallbacks | null,
	handle: { stop: vi.fn(), abort: vi.fn() }
}));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/library.svelte', () => ({ library: h.library }));
vi.mock('$lib/stores/history.svelte', () => ({ history: h.history }));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: h.settings }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/stores/ai-engine.svelte', () => ({ aiEngine: { pick: () => h.pick } }));
vi.mock('$lib/services/catalog', () => ({ searchAll: h.searchAll }));
vi.mock('$lib/services/search-rank', () => ({
	rankSearchResults: (list: Track[]) => ({ tracks: list }),
	lyricOriginalAsk: () => null
}));
vi.mock('$lib/services/lyric-original', () => ({ resolveLyricOriginal: async () => null }));
vi.mock('$lib/services/api-base', () => ({ apiFetch: h.apiFetch }));
vi.mock('$lib/services/voice-capture', () => ({
	captureMode: () => 'speech',
	stopSpeaking: vi.fn(),
	startCapture: (_lang: string, _app: string, cb: CaptureCallbacks) => {
		h.cb = cb;
		return h.handle;
	}
}));

import { voice } from './voice.svelte';

const song = (n: number, artist = 'Artist') =>
	({ uid: `netease:${n}`, source: 'netease', songid: String(n), title: `Song ${n}`, artist, album: '' }) as Track;

const intent = (kind: string, query = '', answer = '') =>
	h.apiFetch.mockResolvedValue(new Response(JSON.stringify({ intent: { kind, query, answer } })));
const results = (...list: Track[]) => h.searchAll.mockResolvedValue({ interleaved: list });

async function ask(text = 'something') {
	voice.submitText(text);
	await vi.waitFor(() => expect(voice.phase).toBe('card'));
	return voice.proposal;
}

const nothingPlayed = () => {
	expect(h.player.play).not.toHaveBeenCalled();
	expect(h.player.setQueue).not.toHaveBeenCalled();
	expect(h.player.setListQueue).not.toHaveBeenCalled();
};

beforeEach(() => {
	voice.close();
	vi.clearAllMocks();
	h.player.toggle.mockImplementation(() => {
		h.player.playing = !h.player.playing;
	});
	h.player.playing = false;
	h.player.current = null;
	h.library.liked = [];
	h.history.entries = [];
	h.pick = { engine: 'auto' };
	h.cb = null;
	results();
});

describe('voice — propose first, play only on OK', () => {
	it('a song request shows the top hit + 3 alternates and plays nothing by itself', async () => {
		intent('play_song', 'Song 1');
		results(song(1), song(2), song(3), song(4), song(5));
		const p = await ask();
		expect(p).toMatchObject({ kind: 'play-song', track: { uid: 'netease:1' } });
		expect(p?.kind === 'play-song' && p.alternates.map((t) => t.uid)).toEqual(['netease:2', 'netease:3', 'netease:4']);
		nothingPlayed();
	});

	it('OK plays the song the card shows, including after an alternate was picked', async () => {
		intent('play_song', 'x');
		results(song(1), song(2));
		await ask();
		voice.pickAlternate('netease:2');
		const before = voice.executed.n;
		voice.confirm();
		expect(h.player.setQueue).toHaveBeenCalledWith([expect.objectContaining({ uid: 'netease:2' })], 'search');
		expect(h.player.play).toHaveBeenCalledWith(expect.objectContaining({ uid: 'netease:2' }), { fresh: true });
		expect(voice.executed.n).toBe(before + 1);
		expect(voice.open).toBe(false);
		expect(voice.proposal).toBeNull();
	});

	it.each([
		['play_liked', 'liked', 'liked'],
		['play_history', 'history', 'history'],
		['play_genre', 'genre', 'search'],
		['play_artist', 'artist', 'search']
	])('%s proposes a list and OK queues all of it', async (kind, source, context) => {
		const list = [song(1), song(2), song(3)];
		h.library.liked = list;
		h.history.entries = list;
		results(...list);
		intent(kind, 'Artist');
		expect(await ask()).toMatchObject({ kind: 'play-list', source });
		voice.confirm();
		const [queued, ctx] = h.player.setListQueue.mock.calls[0];
		expect(queued.map((t: Track) => t.uid)).toEqual(list.map((t) => t.uid));
		expect(ctx).toBe(context);
		expect(h.player.play).toHaveBeenCalledWith(expect.objectContaining({ uid: 'netease:1' }), {
			fresh: true,
			sameList: true
		});
	});

	it.each([
		['play_song', 'not-found'],
		['play_artist', 'not-found'],
		['play_genre', 'not-found'],
		['play_liked', 'no-liked'],
		['play_history', 'no-history'],
		['unknown', 'not-understood'],
		['pause', 'nothing-playing'],
		['resume', 'nothing-playing']
	])('%s with nothing to offer says %s, and OK plays nothing', async (kind, reason) => {
		intent(kind, 'zzz');
		expect(await ask()).toMatchObject({ kind: 'none', reason });
		const before = voice.executed.n;
		voice.confirm();
		nothingPlayed();
		expect(voice.executed.n).toBe(before);
	});

	it('resume with nothing loaded offers the listening history', async () => {
		h.history.entries = [song(7)];
		intent('resume');
		expect(await ask()).toMatchObject({ kind: 'play-list', source: 'history' });
	});

	it('a failed search is "not found", not a stuck card', async () => {
		intent('play_song', 'x');
		h.searchAll.mockRejectedValue(new Error('offline'));
		expect(await ask()).toEqual({ kind: 'none', reason: 'not-found', query: 'x' });
	});

	it('slow sources: the partial results are used once the time cap passes', async () => {
		vi.useFakeTimers();
		try {
			intent('play_song', 'x');
			h.searchAll.mockImplementation((_q, _p, _o, _s, onPartial) => {
				onPartial({ interleaved: [song(9)] });
				return new Promise(() => {});
			});
			voice.submitText('x');
			await vi.advanceTimersByTimeAsync(7000);
			expect(voice.proposal).toMatchObject({ kind: 'play-song', track: { uid: 'netease:9' } });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('voice — transport controls', () => {
	const run = async (kind: string, playing: boolean) => {
		h.player.current = song(1);
		h.player.playing = playing;
		intent(kind);
		await ask();
		voice.confirm();
	};

	it.each([
		['pause', true, 1],
		['pause', false, 0],
		['resume', false, 1],
		['resume', true, 0]
	])('%s while playing=%s toggles %i time(s)', async (kind, playing, times) => {
		await run(kind, playing);
		expect(h.player.toggle).toHaveBeenCalledTimes(times);
	});

	it('next and previous go to the matching player call', async () => {
		await run('next', true);
		expect(h.player.next).toHaveBeenCalledTimes(1);
		await run('previous', true);
		expect(h.player.prev).toHaveBeenCalledTimes(1);
		expect(h.player.next).toHaveBeenCalledTimes(1);
	});
});

describe('voice — the microphone and the music', () => {
	beforeEach(() => {
		h.player.current = song(1);
		h.player.playing = true;
	});

	it('opening the mic pauses the music; closing without a choice resumes it', () => {
		voice.start();
		expect(voice.open).toBe(true);
		expect(h.player.playing).toBe(false);
		voice.close();
		expect(h.player.playing).toBe(true);
		expect(h.handle.abort).toHaveBeenCalled();
	});

	it('closing never starts music that was already paused', () => {
		h.player.playing = false;
		voice.start();
		voice.close();
		expect(h.player.toggle).not.toHaveBeenCalled();
	});

	it('an answer card has nothing to run: OK closes and resumes the music', async () => {
		voice.start();
		intent('answer', '', 'It is 1987.');
		h.cb!.onFinal('when');
		await vi.waitFor(() => expect(voice.proposal).toEqual({ kind: 'answer', text: 'It is 1987.' }));
		voice.confirm();
		expect(voice.open).toBe(false);
		expect(h.player.playing).toBe(true);
	});

	it('shows interim words, then the capture error', () => {
		voice.start();
		h.cb!.onInterim('play te');
		expect(voice.transcript).toBe('play te');
		h.cb!.onError('denied');
		expect(voice.phase).toBe('error');
		expect(voice.error).toBe('denied');
	});

	it('callbacks from a closed session are ignored', () => {
		voice.start();
		const old = h.cb!;
		voice.close();
		old.onInterim('late');
		old.onFinal('late');
		old.onError('network');
		expect(voice.transcript).not.toBe('late');
		expect(voice.phase).toBe('listening');
		expect(h.apiFetch).not.toHaveBeenCalled();
	});

	it('closing while the engine is thinking drops its answer', async () => {
		let answer!: (r: Response) => void;
		h.apiFetch.mockReturnValue(new Promise<Response>((r) => (answer = r)));
		voice.start();
		h.cb!.onFinal('play x');
		expect(voice.phase).toBe('thinking');
		voice.close();
		answer(new Response(JSON.stringify({ intent: { kind: 'play_liked' } })));
		await new Promise((r) => setTimeout(r, 0));
		expect(voice.proposal).toBeNull();
		expect(voice.phase).toBe('listening');
	});
});

describe('voice — the intent request', () => {
	it('blank text asks nothing', () => {
		voice.submitText('   ');
		expect(h.apiFetch).not.toHaveBeenCalled();
	});

	it('an unreachable route falls back to the local rules', async () => {
		h.apiFetch.mockRejectedValue(new TypeError('offline'));
		h.player.current = song(1);
		expect(await ask('pause')).toEqual({ kind: 'control', action: 'pause' });
	});

	it('a picked engine that fails tells its listener', async () => {
		const onError = vi.fn();
		h.pick = { engine: 'openai', onError };
		h.apiFetch.mockRejectedValue(new TypeError('offline'));
		await ask('pause');
		expect(onError).toHaveBeenCalledWith('failed', 'offline');
	});

	it('reask sends the same sentence again, from the card only', async () => {
		intent('unknown');
		await ask('same words');
		h.apiFetch.mockClear();
		intent('unknown');
		voice.reask();
		await vi.waitFor(() => expect(voice.phase).toBe('card'));
		expect(JSON.parse(h.apiFetch.mock.calls[0][1].body)).toEqual({ text: 'same words', lang: 'yue' });
		voice.close();
		h.apiFetch.mockClear();
		voice.reask();
		expect(h.apiFetch).not.toHaveBeenCalled();
	});
});
