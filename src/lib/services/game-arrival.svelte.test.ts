// The Dawn Games link: seat a song, then open Now Playing on the game. The song ladder itself is in
// game-deep-link.test.ts; this is the wiring to the real stores' shapes.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	player: { current: null as unknown, expand: vi.fn() },
	history: { entries: [] as unknown[], load: vi.fn() },
	arriveTrack: vi.fn(),
	deezerChart: vi.fn(),
	resolveStub: vi.fn(),
	tab: vi.fn()
}));
vi.mock('$lib/stores/player.svelte', () => ({ player: h.player }));
vi.mock('$lib/stores/history.svelte', () => ({ history: h.history }));
vi.mock('$lib/stores/np-tab.svelte', () => ({ requestNpTab: h.tab }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));
vi.mock('$lib/services/share-arrival', () => ({ arriveTrack: h.arriveTrack }));
vi.mock('$lib/services/deezer', () => ({ deezerChart: h.deezerChart }));
vi.mock('$lib/services/discovery', () => ({ resolveStub: h.resolveStub }));
import { arriveGame } from './game-arrival';

beforeEach(() => {
	vi.clearAllMocks();
	h.player.current = null;
	h.history.entries = [];
	h.deezerChart.mockResolvedValue({ tracks: [] });
	h.arriveTrack.mockImplementation(async (t) => {
		h.player.current = t;
		return 'armed';
	});
});
const opened = () => {
	expect(h.tab).toHaveBeenCalledWith('game');
	expect(h.tab.mock.invocationCallOrder[0]).toBeLessThan(h.player.expand.mock.invocationCallOrder[0]);
};

describe('arriveGame', () => {
	it('opens the game on the song already there', async () => {
		h.player.current = { uid: 'x' };
		expect(await arriveGame('songbeat')).toBe('current');
		opened();
		expect(h.arriveTrack).not.toHaveBeenCalled();
	});

	it('else on the last played song, read after the history is loaded', async () => {
		h.history.load.mockImplementationOnce(() => void (h.history.entries = [{ uid: 'last' }]));
		expect(await arriveGame('songbeat')).toBe('history');
		expect(h.arriveTrack).toHaveBeenCalledWith({ uid: 'last' });
		opened();
	});

	it('else on a chart song that can be found', async () => {
		h.deezerChart.mockResolvedValue({ tracks: [{ artist: 'A', title: 'T' }] });
		h.resolveStub.mockResolvedValue({ uid: 'chart' });
		expect(await arriveGame('songbeat')).toBe('chart');
		expect(h.resolveStub).toHaveBeenCalledWith('A', 'T');
		opened();
	});

	it('opens nothing when no song could be seated', async () => {
		h.history.entries = [{ uid: 'gone' }];
		h.arriveTrack.mockResolvedValue('notfound');
		expect(await arriveGame('songbeat')).toBe('none');
		expect(h.player.expand).not.toHaveBeenCalled();
		expect(h.tab).not.toHaveBeenCalled();
	});
});
