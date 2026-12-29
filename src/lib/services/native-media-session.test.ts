import { describe, it, expect, vi, beforeEach } from 'vitest';

// Android lock-screen / notification adapter — coverage burn 2026-12-21b. A regression here has
// no web symptom: the notification vanishes, shows the wrong cover, or the native plugin crashes
// the process on a remote artwork URL.

const { plugin, resolveArt } = vi.hoisted(() => ({
	plugin: {
		setMetadata: vi.fn(async (_m: unknown) => {}),
		setPlaybackState: vi.fn(async (_s: unknown) => {}),
		setPositionState: vi.fn(async (_s: unknown) => {}),
		setActionHandler: vi.fn(async (_o: unknown, _h: unknown) => {})
	},
	resolveArt: vi.fn()
}));
vi.mock('@jofr/capacitor-media-session', () => ({ MediaSession: plugin }));
vi.mock('$lib/services/media-artwork', () => ({ resolveArtworkDataUrl: resolveArt }));

import { createNativeMediaSession } from './native-media-session';

const meta = (title: string, src?: string) =>
	({ title, artist: 'A', album: 'B', artwork: src ? [{ src }, { src: 'second' }] : [] }) as unknown as MediaMetadata;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	vi.clearAllMocks();
	resolveArt.mockResolvedValue(null);
});

describe('createNativeMediaSession', () => {
	it('sends one data: artwork entry, never the remote URL', async () => {
		resolveArt.mockResolvedValue('data:image/png;base64,AA');
		const ms = createNativeMediaSession();
		const m = meta('T', 'https://cdn/x.jpg');
		ms.metadata = m;
		expect(ms.metadata).toBe(m);
		await flush();
		expect(resolveArt.mock.calls[0][0]).toEqual({ cover: 'https://cdn/x.jpg', title: 'T', artist: 'A' });
		expect(plugin.setMetadata.mock.calls).toEqual([
			[
				{
					title: 'T',
					artist: 'A',
					album: 'B',
					artwork: [{ src: 'data:image/png;base64,AA', sizes: 'any', type: '' }]
				}
			]
		]);
	});

	it('unresolvable artwork → a network-free placeholder, so the metadata still lands', async () => {
		createNativeMediaSession().metadata = meta('T', 'https://cdn/404.jpg');
		await flush();
		const sent = plugin.setMetadata.mock.calls[0][0] as { artwork: { src: string }[] };
		expect(sent.artwork[0].src).toBe('/favicon.svg');
	});

	it('a slow cover for the previous track never overwrites the current one', async () => {
		let finishA!: (v: string) => void;
		resolveArt.mockImplementationOnce(() => new Promise<string>((r) => (finishA = r)));
		resolveArt.mockResolvedValueOnce('data:b');
		const ms = createNativeMediaSession();
		ms.metadata = meta('A');
		ms.metadata = meta('B');
		const opts = resolveArt.mock.calls.map((c) => c[1] as { isCancelled: () => boolean });
		expect(opts.map((o) => o.isCancelled())).toEqual([true, false]);
		await flush();
		finishA('data:a');
		await flush();
		expect(plugin.setMetadata.mock.calls.map((c) => (c[0] as { title: string }).title)).toEqual(['B']);
	});

	it('forwards playback state, and zeroes an omitted position', () => {
		const ms = createNativeMediaSession();
		expect(ms.playbackState).toBe('none');
		ms.playbackState = 'playing';
		expect(ms.playbackState).toBe('playing');
		expect(plugin.setPlaybackState).toHaveBeenCalledWith({ playbackState: 'playing' });
		ms.setPositionState();
		ms.setPositionState({ duration: 200, position: 30, playbackRate: 1.5 });
		expect(plugin.setPositionState.mock.calls.map((c) => c[0])).toEqual([
			{ duration: 0, position: 0, playbackRate: 1 },
			{ duration: 200, position: 30, playbackRate: 1.5 }
		]);
	});

	it('passes action details through, and null unregisters', () => {
		const ms = createNativeMediaSession();
		const handler = vi.fn();
		ms.setActionHandler('seekto', handler);
		const [opts, bridged] = plugin.setActionHandler.mock.calls[0];
		expect(opts).toEqual({ action: 'seekto' });
		(bridged as (d: unknown) => void)({ action: 'seekto', seekTime: 9 });
		expect(handler).toHaveBeenCalledWith({ action: 'seekto', seekTime: 9 });
		ms.setActionHandler('seekto', null);
		expect(plugin.setActionHandler.mock.calls[1][1]).toBeNull();
	});

	it('a plugin rejection never escapes to the player', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		plugin.setPlaybackState.mockRejectedValueOnce(new Error('bridge down'));
		plugin.setMetadata.mockRejectedValueOnce(new Error('bridge down'));
		const ms = createNativeMediaSession();
		ms.playbackState = 'paused';
		ms.metadata = meta('T');
		await flush();
		await flush();
		process.off('unhandledRejection', unhandled);
		expect(plugin.setMetadata).toHaveBeenCalledTimes(1);
		expect(unhandled).not.toHaveBeenCalled();
	});
});
