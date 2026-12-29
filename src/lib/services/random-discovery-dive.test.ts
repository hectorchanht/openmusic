import { beforeEach, describe, expect, it, vi } from 'vitest';

// playRandomDiscovery (the cover double-tap): random-discovery.test.ts covers its pure helpers, the
// dive itself never ran under test before the 2026-12-28 burn.

const h = vi.hoisted(() => ({
	player: {
		inRetrying: false,
		inInterlude: false,
		current: null as unknown,
		next: vi.fn(),
		play: vi.fn(async () => {}),
		tapStub: vi.fn(),
		playRandomPoolTrack: vi.fn()
	},
	history: { entries: [] as { artist: string; title: string }[] },
	genreChart: vi.fn(),
	enrichTrack: vi.fn(),
	enrichArtist: vi.fn(),
	buildDiversePicks: vi.fn()
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/history.svelte', () => ({ history: h.history }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));
vi.mock('$lib/services/charts', () => ({ genreChart: h.genreChart }));
vi.mock('$lib/services/lastfm', () => ({ enrichTrack: h.enrichTrack, enrichArtist: h.enrichArtist }));
vi.mock('$lib/services/picks', () => ({ buildDiversePicks: h.buildDiversePicks }));

import { playRandomDiscovery } from './random-discovery';

beforeEach(() => {
	vi.resetAllMocks();
	Object.assign(h.player, { inRetrying: false, inInterlude: false, current: { artist: 'Now', title: 'Playing' } });
	h.history.entries = [];
	h.enrichTrack.mockResolvedValue({ tags: [] });
	h.enrichArtist.mockResolvedValue({ tags: [] });
	h.genreChart.mockResolvedValue([]);
	h.buildDiversePicks.mockResolvedValue([]);
	h.player.tapStub.mockResolvedValue(null);
});

describe('playRandomDiscovery', () => {
	it('never opens a genre the user is in, from the current track or recent artists', async () => {
		h.enrichTrack.mockResolvedValue({ tags: ['rock'] });
		h.history.entries = [{ artist: 'Old', title: 'One' }];
		h.enrichArtist.mockResolvedValue({ tags: ['hip-hop'] });
		for (let i = 0; i < 20; i++) await playRandomDiscovery(() => i / 20);
		const opened = new Set(h.genreChart.mock.calls.map((c) => c[0]));
		expect(opened.size).toBeGreaterThan(3);
		expect(opened).not.toContain('rock');
		expect(opened).not.toContain('hiphop');
	});

	it('skips the current artist and heard songs, and plays through tapStub', async () => {
		h.history.entries = [{ artist: 'Heard', title: 'Before' }];
		h.genreChart.mockResolvedValue([
			{ artist: 'Now', title: 'Other' },
			{ artist: 'Heard', title: 'Another' },
			{ artist: 'New', title: 'Song', image: 'https://i/x.jpg' }
		]);
		h.player.tapStub.mockResolvedValue({ uid: 'netease:1' });
		expect(await playRandomDiscovery(() => 0)).toEqual({ kind: 'genre', genre: h.genreChart.mock.calls[0][0] });
		expect(h.player.tapStub.mock.calls).toEqual([['New', 'Song', 'https://i/x.jpg', 'home-discovery']]);
	});

	it('bounds the work: 3 genres × 3 unresolvable songs, then the fallback pick', async () => {
		h.genreChart.mockImplementation(async (g: string) =>
			Array.from({ length: 9 }, (_, i) => ({ artist: `${g}${i}`, title: 'T' }))
		);
		const seen = { uid: 'a', artist: 'Now', title: 'Playing' };
		const fresh = { uid: 'b', artist: 'Fresh', title: 'T' };
		h.buildDiversePicks.mockResolvedValue([seen, fresh]);
		expect(await playRandomDiscovery(() => 0)).toEqual({ kind: 'any' });
		expect(h.genreChart).toHaveBeenCalledTimes(3);
		expect(h.player.tapStub).toHaveBeenCalledTimes(9);
		expect(h.player.play).toHaveBeenCalledWith(fresh, { fresh: true });
	});

	it('nothing resolves, or a dependency throws → null, never a throw', async () => {
		expect(await playRandomDiscovery()).toBeNull();
		h.genreChart.mockRejectedValue(new Error('boom'));
		expect(await playRandomDiscovery()).toBeNull();
	});

	it('sources down: stays in the local pool, no network', async () => {
		h.player.inInterlude = true;
		h.player.playRandomPoolTrack.mockReturnValueOnce({ uid: 'device:1' }).mockReturnValueOnce(null);
		expect(await playRandomDiscovery()).toEqual({ kind: 'local' });
		expect(await playRandomDiscovery()).toBeNull();
		expect(h.genreChart).not.toHaveBeenCalled();
	});

	it('nothing local either: one revival probe', async () => {
		h.player.inRetrying = true;
		expect(await playRandomDiscovery()).toBeNull();
		expect(h.player.next).toHaveBeenCalledTimes(1);
		expect(h.enrichTrack).not.toHaveBeenCalled();
	});
});
