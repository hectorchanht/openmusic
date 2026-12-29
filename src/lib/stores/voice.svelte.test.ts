// The voice button: nothing plays before the listener says OK, OK does exactly what the card shows,
// and music paused for the microphone comes back. Mic, network, search and player are stubbed; the
// intent parser and the proposal helpers are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import type { CaptureCallbacks } from '$lib/services/voice-capture';

const m = vi.hoisted(() => ({
	player: {
		playing: false,
		current: null as unknown,
		toggle: vi.fn(),
		play: vi.fn(async () => {}),
		setQueue: vi.fn(),
		setListQueue: vi.fn(),
		next: vi.fn(),
		prev: vi.fn()
	},
	library: { liked: [] as unknown[] },
	history: { entries: [] as unknown[], load: vi.fn() },
	searchAll: vi.fn(),
	apiFetch: vi.fn(),
	pick: { engine: 'auto', onError: vi.fn() },
	mics: [] as { cb: CaptureCallbacks; stop: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn> }[]
}));

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/stores/player.svelte', () => ({ player: m.player }));
vi.mock('$lib/stores/library.svelte', () => ({ library: m.library }));
vi.mock('$lib/stores/history.svelte', () => ({ history: m.history }));
vi.mock('$lib/stores/settings.svelte', () => ({
	settings: { voiceLang: 'en', appLang: 'en', preferredSource: 'qq' }
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/stores/ai-engine.svelte', () => ({ aiEngine: { pick: () => m.pick } }));
vi.mock('$lib/services/catalog', () => ({ searchAll: m.searchAll }));
vi.mock('$lib/services/lyric-original', () => ({ resolveLyricOriginal: async () => null }));
vi.mock('$lib/services/api-base', async (orig) => ({
	...(await orig<typeof import('$lib/services/api-base')>()),
	apiFetch: m.apiFetch
}));
vi.mock('$lib/services/voice-capture', () => ({
	captureMode: () => 'speech',
	stopSpeaking: () => {},
	startCapture: (_l: string, _a: string, cb: CaptureCallbacks) => {
		const mic = { cb, stop: vi.fn(), abort: vi.fn() };
		m.mics.push(mic);
		return mic;
	}
}));

import { voice } from './voice.svelte';

const song = (n: number, over: Partial<Track> = {}): Track =>
	({ uid: `qq-${n}`, source: 'qq', songid: `${n}`, title: `Song ${n}`, artist: 'Adele', album: '', ...over }) as Track;
const mic = () => m.mics[m.mics.length - 1];
const intent = (kind: string, query = '', answer = '') =>
	m.apiFetch.mockResolvedValue(new Response(JSON.stringify({ intent: { kind, query, answer } })));
const card = () => vi.waitFor(() => expect(voice.phase).toBe('card'));
async function ask(text: string) {
	voice.submitText(text);
	await card();
}

beforeEach(() => {
	voice.close();
	for (const f of [m.player.toggle, m.player.play, m.player.setQueue, m.player.setListQueue, m.player.next, m.player.prev, m.searchAll, m.apiFetch, m.pick.onError])
		f.mockReset();
	m.player.toggle.mockImplementation(() => void (m.player.playing = !m.player.playing));
	m.player.playing = false;
	m.player.current = null;
	m.library.liked = [];
	m.history.entries = [];
	m.searchAll.mockResolvedValue({ interleaved: [] });
	m.mics.length = 0;
});
afterEach(() => vi.useRealTimers());

describe('a spoken song request', () => {
	it('shows the song first and plays it only after OK', async () => {
		intent('play_song', 'hello');
		m.searchAll.mockResolvedValue({ interleaved: [song(1, { title: 'Hello' })] });
		voice.start();
		mic().cb.onInterim('play hel');
		expect(voice.transcript).toBe('play hel');
		mic().cb.onFinal('play hello');
		await card();
		expect(voice.proposal).toMatchObject({ kind: 'play-song', track: { uid: 'qq-1' } });
		expect(m.player.play).not.toHaveBeenCalled();

		const n = voice.executed.n;
		voice.confirm();
		expect(m.player.setQueue.mock.calls[0][0].map((t: Track) => t.uid)).toEqual(['qq-1']);
		expect((m.player.play.mock.calls as unknown[][])[0][0]).toMatchObject({ uid: 'qq-1' });
		expect(voice.executed.n).toBe(n + 1);
		expect(voice.open).toBe(false);
	});

	it('OK plays the alternate the listener picked', async () => {
		intent('play_song', 'hello');
		m.searchAll.mockResolvedValue({
			interleaved: [song(1, { title: 'Hello' }), song(2, { title: 'Hello Again', artist: 'Neil' })]
		});
		await ask('hello');
		const p = voice.proposal;
		if (p?.kind !== 'play-song') throw new Error('expected a song card');
		const other = p.alternates[0].uid;
		voice.pickAlternate(other);
		voice.confirm();
		expect((m.player.play.mock.calls as unknown[][])[0][0]).toMatchObject({ uid: other });
	});

	it('a search that finds nothing says so, and OK then plays nothing', async () => {
		intent('play_song', 'zzz');
		await ask('zzz');
		expect(voice.proposal).toEqual({ kind: 'none', reason: 'not-found', query: 'zzz' });
		voice.confirm();
		expect(m.player.play).not.toHaveBeenCalled();
	});

	it('shows what the fast sources found when a slow one never answers', async () => {
		vi.useFakeTimers();
		intent('play_song', 'hello');
		m.searchAll.mockImplementation((_q, _p, _o, _s, onPartial) => {
			onPartial({ interleaved: [song(1, { title: 'Hello' })] });
			return new Promise(() => {});
		});
		voice.submitText('hello');
		await vi.advanceTimersByTimeAsync(7_000);
		expect(voice.phase).toBe('card');
		expect(voice.proposal).toMatchObject({ kind: 'play-song', track: { uid: 'qq-1' } });
	});
});

describe('understanding falls back and is superseded safely', () => {
	it('uses the built-in rules when the AI route is down, and reports the failure', async () => {
		m.apiFetch.mockRejectedValue(new TypeError('offline'));
		m.library.liked = [song(1), song(2)];
		m.player.current = song(9);
		await ask('next song');
		expect(voice.proposal).toEqual({ kind: 'control', action: 'next' });
		expect(m.pick.onError).toHaveBeenCalledWith('failed', 'offline');
	});

	it('an answer that arrives after Close is dropped', async () => {
		let reply!: (r: Response) => void;
		m.apiFetch.mockReturnValue(new Promise((r) => (reply = r)));
		voice.start();
		mic().cb.onFinal('pause');
		voice.close();
		reply(new Response(JSON.stringify({ intent: { kind: 'answer', query: '', answer: 'late' } })));
		await new Promise((r) => setTimeout(r, 0));
		expect(voice.open).toBe(false);
		expect(voice.proposal).toBeNull();
	});

	it('search results that arrive after Close open no card', async () => {
		let found!: (r: unknown) => void;
		intent('play_song', 'hello');
		m.searchAll.mockReturnValue(new Promise((r) => (found = r)));
		voice.start();
		mic().cb.onFinal('hello');
		await vi.waitFor(() => expect(m.searchAll).toHaveBeenCalled());
		voice.close();
		found({ interleaved: [song(1, { title: 'Hello' })] });
		await new Promise((r) => setTimeout(r, 20));
		expect(voice.proposal).toBeNull();
		expect(voice.phase).toBe('listening');
	});

	it('speaking again closes the old microphone and ignores its words', () => {
		voice.start();
		const old = mic();
		voice.listen();
		expect(old.abort).toHaveBeenCalled();
		old.cb.onInterim('stale');
		old.cb.onError('network');
		expect(voice.transcript).toBe('');
		expect(voice.phase).toBe('listening');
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

	it('stays paused after a confirmed "pause"', async () => {
		intent('pause');
		voice.start();
		mic().cb.onFinal('pause');
		await card();
		voice.confirm();
		expect(m.player.playing).toBe(false);
	});

	it('resumes after an answer card is closed with OK', async () => {
		intent('answer', '', 'Adele sings it.');
		voice.start();
		mic().cb.onFinal('who sings hello');
		await card();
		voice.confirm();
		expect(m.player.playing).toBe(true);
	});

	it('does not start music that was not playing before', () => {
		m.player.playing = false;
		voice.start();
		voice.close();
		expect(m.player.toggle).not.toHaveBeenCalled();
	});
});

describe('lists and controls', () => {
	it('liked songs play from the top as the liked list', async () => {
		intent('play_liked');
		m.library.liked = [song(1), song(2)];
		await ask('play my songs');
		voice.confirm();
		expect(m.player.setListQueue.mock.calls[0][1]).toBe('liked');
		expect((m.player.play.mock.calls as unknown[][])[0]).toMatchObject([{ uid: 'qq-1' }, { sameList: true }]);
	});

	it.each([
		['play_liked', 'no-liked'],
		['play_history', 'no-history'],
		['next', 'nothing-playing'],
		['resume', 'nothing-playing']
	])('%s with nothing to act on explains why', async (kind, reason) => {
		intent(kind);
		await ask('x');
		expect(voice.proposal).toMatchObject({ kind: 'none', reason });
	});

	it('"resume" with nothing loaded offers the last played songs', async () => {
		intent('resume');
		m.history.entries = [song(3)];
		await ask('resume');
		expect(voice.proposal).toMatchObject({ kind: 'play-list', source: 'history', tracks: [{ uid: 'qq-3' }] });
	});
});
