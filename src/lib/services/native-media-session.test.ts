// The Android lock-screen bridge (coverage-261228b, T3). If it goes wrong the music notification
// disappears and Android stops the background audio, which no web test would notice.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({
	setMetadata: vi.fn(),
	setPlaybackState: vi.fn(),
	setPositionState: vi.fn(),
	setActionHandler: vi.fn()
}));
const resolveArtworkDataUrl = vi.hoisted(() => vi.fn());
vi.mock('@jofr/capacitor-media-session', () => ({ MediaSession: plugin }));
vi.mock('$lib/services/media-artwork', () => ({ resolveArtworkDataUrl }));

import { createNativeMediaSession } from './native-media-session';

const ART = 'data:image/jpeg;base64,AAAA';
const meta = (title: string, artwork: MediaImage[] = [{ src: `https://c/${title}.jpg` }]) =>
	({ title, artist: 'Artist', album: 'Album', artwork }) as unknown as MediaMetadata;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const sentTitles = () => plugin.setMetadata.mock.calls.map(([m]) => m.title);

beforeEach(() => {
	vi.resetAllMocks();
	Object.values(plugin).forEach((fn) => fn.mockResolvedValue(undefined));
	resolveArtworkDataUrl.mockResolvedValue(ART);
});

describe('metadata', () => {
	it('sends the artwork as bytes, once, never as a remote url', async () => {
		const ms = createNativeMediaSession();
		ms.metadata = meta('A', [{ src: 'https://c/96.jpg' }, { src: 'https://c/512.jpg' }]);
		await flush();
		expect(resolveArtworkDataUrl.mock.calls[0][0]).toEqual({ cover: 'https://c/96.jpg', title: 'A', artist: 'Artist' });
		expect(plugin.setMetadata.mock.calls).toEqual([
			[{ title: 'A', artist: 'Artist', album: 'Album', artwork: [{ src: ART, sizes: 'any', type: '' }] }]
		]);
	});

	it('without artwork clears the last cover with a path the plugin does not fetch', async () => {
		resolveArtworkDataUrl.mockResolvedValue(null);
		createNativeMediaSession().metadata = meta('A', []);
		await flush();
		expect(resolveArtworkDataUrl.mock.calls[0][0].cover).toBeNull();
		// The plugin downloads anything starting with "http" and crashes the app when that fails.
		expect(plugin.setMetadata.mock.calls[0][0].artwork[0].src).toBe('/favicon.svg');
	});

	it('a slow cover for the previous song never overwrites the current one', async () => {
		let finishA!: (url: string) => void;
		resolveArtworkDataUrl.mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve)));
		const ms = createNativeMediaSession();
		ms.metadata = meta('A');
		const { isCancelled } = resolveArtworkDataUrl.mock.calls[0][1];
		expect(isCancelled()).toBe(false);
		ms.metadata = meta('B');
		expect(isCancelled()).toBe(true);
		await flush();
		finishA(ART);
		await flush();
		expect(sentTitles()).toEqual(['B']);
	});

	it('reads back what was written, and null sends nothing', async () => {
		const ms = createNativeMediaSession();
		const a = meta('A');
		ms.metadata = a;
		expect(ms.metadata).toBe(a);
		await flush();
		ms.metadata = null;
		await flush();
		expect(ms.metadata).toBeNull();
		expect(sentTitles()).toEqual(['A']);
	});
});

describe('playback state and position', () => {
	it('starts at none and forwards each state (the notification needs an explicit "playing")', () => {
		const ms = createNativeMediaSession();
		expect(ms.playbackState).toBe('none');
		ms.playbackState = 'playing';
		expect(ms.playbackState).toBe('playing');
		expect(plugin.setPlaybackState).toHaveBeenCalledWith({ playbackState: 'playing' });
	});

	it('forwards the position; no argument resets it', () => {
		const ms = createNativeMediaSession();
		ms.setPositionState({ duration: 200, position: 30, playbackRate: 1.5 });
		ms.setPositionState();
		expect(plugin.setPositionState.mock.calls).toEqual([
			[{ duration: 200, position: 30, playbackRate: 1.5 }],
			[{ duration: 0, position: 0, playbackRate: 1 }]
		]);
	});
});

describe('lock-screen buttons', () => {
	it('passes the seek target through to the player', () => {
		const handler = vi.fn();
		createNativeMediaSession().setActionHandler('seekto', handler);
		const [options, callback] = plugin.setActionHandler.mock.calls[0];
		expect(options).toEqual({ action: 'seekto' });
		callback({ action: 'seekto', seekTime: 42 });
		expect(handler).toHaveBeenCalledWith({ action: 'seekto', seekTime: 42 });
	});

	it('null removes the button', () => {
		createNativeMediaSession().setActionHandler('nexttrack', null);
		expect(plugin.setActionHandler).toHaveBeenCalledWith({ action: 'nexttrack' }, null);
	});
});

// vi.fn handles the promises it returns, so an unhandled rejection would never show up here.
// Each call gets a stand-in promise instead, and the test checks that a catch was attached.
it('a rejecting plugin never reaches the player', async () => {
	const caught = vi.fn();
	Object.values(plugin).forEach((fn) => fn.mockReturnValue({ catch: caught }));
	const ms = createNativeMediaSession();
	ms.metadata = meta('A');
	ms.playbackState = 'playing';
	ms.setPositionState();
	ms.setActionHandler('play', () => {});
	await flush();
	Object.values(plugin).forEach((fn) => expect(fn).toHaveBeenCalledOnce());
	expect(caught).toHaveBeenCalledTimes(4);
	expect(() => caught.mock.calls.forEach(([onRejected]) => onRejected(new Error('no service')))).not.toThrow();
});
