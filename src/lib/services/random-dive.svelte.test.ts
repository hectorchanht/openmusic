// Double-tap on the cover plays one song away from what the listener has been hearing. The pure helpers
// are tested in random-discovery.test.ts; this file runs playRandomDiscovery itself.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartGenre } from './home-layout';

const m = vi.hoisted(() => ({
	player: {
		inRetrying: false,
		inInterlude: false,
		current: null as unknown,
		next: vi.fn(),
		play: vi.fn(),
		tapStub: vi.fn(),
		tapPlay: vi.fn(),
		playRandomPoolTrack: vi.fn()
	},
	history: { entries: [] as { artist: string; title: string }[] },
	genreChart: vi.fn(),
	enrichTrack: vi.fn(),
	enrichArtist: vi.fn(),
	picks: vi.fn()
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: m.player }));
vi.mock('$lib/stores/history.svelte', () => ({ history: m.history }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/services/charts', () => ({ genreChart: m.genreChart }));
vi.mock('$lib/services/lastfm', () => ({ enrichTrack: m.enrichTrack, enrichArtist: m.enrichArtist }));
vi.mock('$lib/services/picks', () => ({ buildDiversePicks: m.picks }));

import { playRandomDiscovery } from './random-discovery';

const song = (artist: string, title: string) => ({ uid: `${artist}-${title}`, artist, title, image: null });
const rng = () => 0.5;
const tapped = () => m.player.tapStub.mock.calls.map(([a, t]) => `${a}/${t}`);

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(m.player, { inRetrying: false, inInterlude: false, current: null });
	m.history.entries = [];
	m.enrichTrack.mockResolvedValue({ tags: [] });
	m.enrichArtist.mockResolvedValue({ tags: [] });
	m.genreChart.mockResolvedValue([]);
	m.picks.mockResolvedValue([]);
	m.player.tapStub.mockImplementation(async (a: string, t: string) => song(a, t));
});

describe('playRandomDiscovery', () => {
	it('never lands on the current artist, a recent artist or a heard song', async () => {
		m.player.current = song('Now', 'Playing');
		m.history.entries = [{ artist: 'Recent', title: 'Old' }];
		m.genreChart.mockResolvedValue([song('Now', 'Other'), song('Recent', 'New'), song('Fresh', 'Song')]);
		expect(await playRandomDiscovery(rng)).toMatchObject({ kind: 'genre' });
		expect(tapped()).toEqual(['Fresh/Song']);
	});

	it('stays out of the genres being listened to', async () => {
		m.player.current = song('Now', 'Playing');
		m.history.entries = [{ artist: 'Recent', title: 'Old' }];
		m.enrichTrack.mockResolvedValue({ tags: ['Cantopop'] });
		m.enrichArtist.mockResolvedValue({ tags: ['rock'] });
		const asked = new Set<ChartGenre>();
		m.genreChart.mockImplementation(async (g: ChartGenre) => (asked.add(g), []));
		for (let i = 0; i < 40; i++) await playRandomDiscovery();
		expect(asked.size).toBeGreaterThan(3);
		expect([...asked].filter((g) => ['cantopop', 'asian', 'rock'].includes(g))).toEqual([]);
	});

	it('tries the next song when one cannot be played', async () => {
		m.genreChart.mockResolvedValue([song('A', '1'), song('B', '2')]);
		m.player.tapStub.mockResolvedValueOnce(null);
		expect(await playRandomDiscovery(rng)).toMatchObject({ kind: 'genre' });
		expect(tapped()).toHaveLength(2);
	});

	it('is bounded, then falls back to a fresh pick', async () => {
		m.history.entries = [{ artist: 'Recent', title: 'Old' }];
		m.genreChart.mockResolvedValue(['1', '2', '3', '4', '5'].map((n) => song(`A${n}`, n)));
		m.player.tapStub.mockResolvedValue(null);
		m.picks.mockResolvedValue([song('Fresh', 'Y'), song('Recent', 'X')]);
		expect(await playRandomDiscovery(rng)).toEqual({ kind: 'any' });
		expect(m.player.tapStub).toHaveBeenCalledTimes(9);
		expect(m.player.tapPlay).toHaveBeenCalledWith(expect.objectContaining({ artist: 'Fresh' }));
	});

	it('says nothing was found instead of throwing', async () => {
		expect(await playRandomDiscovery(rng)).toBeNull();
		m.genreChart.mockRejectedValue(new Error('down'));
		expect(await playRandomDiscovery(rng)).toBeNull();
	});

	it('with every source down it plays a local song, or asks for a retry', async () => {
		m.player.inInterlude = true;
		m.player.playRandomPoolTrack.mockReturnValue(song('Local', 'File'));
		expect(await playRandomDiscovery(rng)).toEqual({ kind: 'local' });
		m.player.inRetrying = true;
		expect(await playRandomDiscovery(rng)).toBeNull();
		expect(m.player.next).toHaveBeenCalledTimes(1);
		expect(m.genreChart).not.toHaveBeenCalled();
	});
});
