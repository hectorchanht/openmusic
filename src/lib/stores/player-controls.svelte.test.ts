// Player controls with no test before: headphones pulled out, the sleep timer's backup alarm,
// shuffle, lock-screen and headset keys, and a tap on a song while offline.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/services/catalog', () => ({
	ensureTrackDetails: vi.fn(async (t: unknown) => t),
	searchAll: vi.fn(async () => ({ interleaved: [] })),
	lyricByName: vi.fn(async () => null),
	evictSearch: vi.fn()
}));
vi.mock('$lib/services/blob-store', () => ({
	blobStore: { get: vi.fn(async () => null), put: vi.fn(), del: vi.fn(), has: vi.fn(async () => false) }
}));
const { storage } = memStorage();
vi.stubGlobal('localStorage', storage);

import { library } from './library.svelte';
import { player } from './player.svelte';
import { sleepTimer } from './sleepTimer.svelte';

const song = (n: number): Track =>
	({ uid: `qq-${n}`, source: 'qq', songid: `${n}`, title: `Song ${n}`, artist: 'A', album: '' }) as Track;

function attachAudio(over: Record<string, unknown> = {}) {
	const el = {
		paused: false,
		ended: false,
		currentTime: 1,
		duration: 200,
		readyState: 4,
		volume: 1,
		src: 'https://cdn.example/a.mp3',
		setAttribute() {},
		addEventListener() {},
		play: vi.fn(async () => {}),
		pause: vi.fn(() => void (el.paused = true)),
		...over
	};
	player.attach(el as unknown as HTMLAudioElement);
	return el;
}
const deliberate = () => (player as unknown as { deliberatePause: boolean }).deliberatePause;

beforeEach(() => {
	vi.useFakeTimers();
	sleepTimer.cancel();
	player.queue = [1, 2, 3, 4, 5, 6].map(song);
	player.current = player.queue[1];
	player.shuffle = false;
	player.playing = true;
	(player as unknown as { deliberatePause: boolean }).deliberatePause = false;
});
afterEach(() => {
	sleepTimer.cancel();
	player.onSleepTimerSet(); // drops any alarm a test left armed
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('headphones pulled out', () => {
	it('pauses, as a pause the player will not undo', () => {
		const el = attachAudio();
		player.pauseForRouteLoss();
		expect(el.pause).toHaveBeenCalledTimes(1);
		expect(deliberate()).toBe(true);
	});

	it.each([
		['the element is already paused', { paused: true }, true],
		['nothing is audible yet', {}, false]
	])('does nothing when %s, so a later load can still be rescued', (_n, over, playing) => {
		const el = attachAudio(over);
		player.playing = playing;
		player.pauseForRouteLoss();
		expect(el.pause).not.toHaveBeenCalled();
		expect(deliberate()).toBe(false);
	});
});

// A locked phone can stop sending `timeupdate`; this alarm is then the only thing that stops the music.
describe('sleep timer with no playback events', () => {
	it('stops the music when the minutes are over', () => {
		const el = attachAudio();
		sleepTimer.set('minutes', 5);
		player.onSleepTimerSet();
		vi.advanceTimersByTime(5 * 60_000 - 1_000);
		expect(el.pause).not.toHaveBeenCalled();
		vi.advanceTimersByTime(12_000); // the last second, then the fade-out
		expect(el.pause).toHaveBeenCalledTimes(1);
		expect(sleepTimer.active).toBe(false);
	});

	it('a longer timer set later replaces the first alarm', () => {
		const el = attachAudio();
		sleepTimer.set('minutes', 5);
		player.onSleepTimerSet();
		sleepTimer.set('minutes', 30);
		player.onSleepTimerSet();
		vi.advanceTimersByTime(20 * 60_000);
		expect(el.pause).not.toHaveBeenCalled();
		expect(sleepTimer.active).toBe(true);
	});

	it('switching to end-of-track, or cancelling, drops the alarm', () => {
		const el = attachAudio();
		sleepTimer.set('minutes', 5);
		player.onSleepTimerSet();
		sleepTimer.set('end-of-track');
		player.onSleepTimerSet();
		vi.advanceTimersByTime(10 * 60_000);
		expect(el.pause).not.toHaveBeenCalled();
		expect(sleepTimer.mode).toBe('end-of-track');
	});
});

describe('shuffle', () => {
	const order = () => player.queue.map((t) => t.uid);

	it('mixes only what comes after the playing song and loses nothing', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const before = order();
		player.toggleShuffle();
		expect(player.shuffle).toBe(true);
		expect(order().slice(0, 2)).toEqual(before.slice(0, 2));
		expect(order().slice(2)).not.toEqual(before.slice(2));
		expect([...order()].sort()).toEqual(before);
	});

	it('turning it off keeps the order on screen', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		player.toggleShuffle();
		const mixed = order();
		player.toggleShuffle();
		expect(player.shuffle).toBe(false);
		expect(order()).toEqual(mixed);
	});

	it.each([0, 1])('is safe with %i song(s) in the queue', (n) => {
		player.queue = [song(1)].slice(0, n);
		player.current = player.queue[0] ?? null;
		const before = order();
		player.toggleShuffle();
		expect(player.shuffle).toBe(true);
		expect(order()).toEqual(before);
	});
});

// The handlers the phone's lock screen, headset and car call. Every value comes from outside the app.
// (coverage-270101)
describe('lock-screen and headset keys', () => {
	type Details = { seekTime?: number; seekOffset?: number };
	let keys: Record<string, (d: Details) => void>;
	const armed = (uid: string | null) => void ((player as unknown as { armedUid: string | null }).armedUid = uid);
	function attachWithKeys(over: Record<string, unknown> = {}) {
		keys = {};
		vi.stubGlobal('navigator', {
			onLine: true,
			mediaSession: {
				metadata: null,
				playbackState: 'none',
				setPositionState() {},
				setActionHandler: (k: string, f: (d: Details) => void) => void (keys[k] = f)
			}
		});
		return attachAudio(over);
	}
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.stubGlobal('localStorage', storage);
	});

	it('play resumes a loaded song, and loads one that never was (a bare resume would be silent)', () => {
		const play = vi.spyOn(player, 'play').mockResolvedValue(undefined as never);
		const el = attachWithKeys({ paused: true });
		armed(player.current!.uid);
		keys.play({});
		expect(el.play).toHaveBeenCalledTimes(1);
		expect(play).not.toHaveBeenCalled();
		armed(null);
		keys.play({});
		expect(play).toHaveBeenCalledWith(player.current, { fresh: false });
		expect(el.play).toHaveBeenCalledTimes(1);
	});

	it.each(['pause', 'stop'])('%s is a pause the player will not undo', (key) => {
		const el = attachWithKeys();
		keys[key]({});
		expect(el.pause).toHaveBeenCalledTimes(1);
		expect(deliberate()).toBe(true);
	});

	it.each<[string, Details, number]>([
		['seekbackward', {}, 90],
		['seekbackward', { seekOffset: 500 }, 0],
		['seekforward', { seekOffset: NaN }, 110],
		['seekforward', { seekOffset: 500 }, 200],
		['seekto', { seekTime: 50 }, 50],
		['seekto', { seekTime: 9_999 }, 200],
		['seekto', { seekTime: Infinity }, 100],
		['seekto', {}, 100]
	])('%s %o from 1:40 of 3:20 lands at %i s', (key, details, expected) => {
		const el = attachWithKeys({ currentTime: 100 });
		keys[key](details);
		expect(el.currentTime).toBe(expected);
	});
});

// Offline, a tap on a shelf or chart song may only use what is on the phone. (coverage-270101)
describe('tapping a name-only song while offline', () => {
	beforeEach(() => {
		vi.stubGlobal('navigator', { onLine: false });
		vi.spyOn(player, 'play').mockResolvedValue(undefined as never);
		library.downloads = [song(9)] as typeof library.downloads;
	});
	afterEach(() => {
		library.downloads = [];
		vi.unstubAllGlobals();
		vi.stubGlobal('localStorage', storage);
	});

	it.each(['playStub', 'spliceStub'] as const)('%s plays the downloaded copy', async (method) => {
		expect((await player[method]('A', 'Song 9'))?.uid).toBe('qq-9');
		expect(player.play).toHaveBeenCalledTimes(1);
	});

	it.each(['playStub', 'spliceStub'] as const)('%s says "offline" for any other song and keeps the music', async (method) => {
		const before = player.current;
		expect(await player[method]('A', 'Not here')).toBeNull();
		expect(player.error).toBe('offline.body');
		expect([player.loading, player.pendingTrack]).toEqual([false, null]);
		expect(player.play).not.toHaveBeenCalled();
		expect(player.current).toEqual(before);
	});
});
