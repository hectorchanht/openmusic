import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseGameLink, stripGameParam, seatGameSong, CHART_TRIES, type GameSeatDeps } from './game-deep-link';

// quick-261207-sblink — the Dawn Games hub card links to `openmusic.dawnstudio.app/?game=songbeat`.
// SONGBEAT-LINK tests run in the deploy gate (package.json test:gate): if any seam below breaks,
// the hub card silently degrades to "open the app and find the game yourself", so a deploy fails.

type T = { id: string };
function deps(over: Partial<GameSeatDeps<T>> = {}): GameSeatDeps<T> {
	return {
		hasCurrent: () => false,
		history: () => [],
		arrive: async () => true,
		chart: async () => [],
		resolve: async (s) => ({ id: `${s.artist}-${s.title}` }),
		...over
	};
}

describe('SONGBEAT-LINK parseGameLink', () => {
	it('accepts the hub link, case-insensitive', () => {
		expect(parseGameLink('?game=songbeat')).toBe('songbeat');
		expect(parseGameLink('?x=1&game=SongBeat')).toBe('songbeat');
	});
	it('rejects absent, unknown and junk values (closed enum)', () => {
		expect(parseGameLink('')).toBeNull();
		expect(parseGameLink(null)).toBeNull();
		expect(parseGameLink('?game=')).toBeNull();
		expect(parseGameLink('?game=tetris')).toBeNull();
		expect(parseGameLink('?game=<script>')).toBeNull();
		expect(parseGameLink('?play=abc')).toBeNull();
	});
	it('stripGameParam keeps the other params', () => {
		expect(stripGameParam('?game=songbeat')).toBe('');
		expect(stripGameParam('?tv=0&game=songbeat')).toBe('?tv=0');
	});
});

describe('SONGBEAT-LINK seatGameSong ladder', () => {
	it('1. a seated song (restored last-played) wins with no network', async () => {
		const chart = vi.fn(async () => [{ artist: 'a', title: 't' }]);
		const arrive = vi.fn(async () => true);
		expect(await seatGameSong(deps({ hasCurrent: () => true, chart, arrive }))).toBe('current');
		expect(chart).not.toHaveBeenCalled();
		expect(arrive).not.toHaveBeenCalled();
	});
	it('2. else the newest history entry', async () => {
		const arrive = vi.fn(async () => true);
		expect(await seatGameSong(deps({ history: () => [{ id: 'new' }, { id: 'old' }], arrive }))).toBe('history');
		expect(arrive).toHaveBeenCalledWith({ id: 'new' });
	});
	it('3. a brand-new visitor gets the top of the chart', async () => {
		const arrive = vi.fn(async () => true);
		const seat = await seatGameSong(deps({ chart: async () => [{ artist: 'A', title: 'One' }], arrive }));
		expect(seat).toBe('chart');
		expect(arrive).toHaveBeenCalledWith({ id: 'A-One' });
	});
	it('a dead history entry and dead chart entries fall through, capped at CHART_TRIES', async () => {
		const resolveFn = vi.fn(async (s: { artist: string; title: string }) => (s.title === 'ok' ? { id: 'ok' } : null));
		const names = [
			{ artist: 'a', title: 'x' },
			{ artist: 'a', title: 'y' },
			{ artist: 'a', title: 'ok' },
			{ artist: 'a', title: 'never-tried' }
		];
		const seat = await seatGameSong(
			deps({
				history: () => [{ id: 'dead' }],
				arrive: async (t) => t.id !== 'dead',
				chart: async () => names,
				resolve: resolveFn
			})
		);
		expect(seat).toBe('chart');
		expect(resolveFn).toHaveBeenCalledTimes(CHART_TRIES);
	});
	it('never throws: every rung failing reports none', async () => {
		const seat = await seatGameSong(
			deps({
				history: () => [{ id: 'h' }],
				arrive: async () => {
					throw new Error('boom');
				},
				chart: async () => {
					throw new Error('chart down');
				}
			})
		);
		expect(seat).toBe('none');
	});
});

// Seam wiring: each end of the link, checked in source so a refactor that drops one fails here.
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

describe('SONGBEAT-LINK seam wiring', () => {
	it('root layout reads the param after restore and calls arriveGame', () => {
		const s = src('routes/+layout.svelte');
		expect(s).toMatch(/parseGameLink\(location\.search\)/);
		expect(s).toMatch(/restoring[\s\S]{0,80}\.then\(/);
		expect(s).toMatch(/arriveGame\(game\)/);
	});
	it('(app) layout keeps a game link off the landing-tab and TV redirects', () => {
		const s = src('routes/(app)/+layout.svelte');
		expect(s).toMatch(/const gameLink = parseGameLink\(location\.search\) !== null/);
		expect((s.match(/!gameLink &&/g) ?? []).length).toBe(2);
	});
	it('arriveGame raises the game tab and expands Now Playing', () => {
		const s = src('lib/services/game-arrival.ts');
		expect(s).toMatch(/requestNpTab\('game'\)/);
		expect(s).toMatch(/player\.expand\(\)/);
	});
	it('NowPlaying opens on a pending tab request and renders the game pane for it', () => {
		const s = src('lib/components/NowPlaying.svelte');
		expect(s).toMatch(/const openedOn = untrack\(\(\) => takePendingNpTab\(\)\)/);
		expect(s).toMatch(/let tab = \$state<Tab>\(openedOn \?\? 'lyrics'\)/);
		expect(s).toMatch(/tab === 'game'\}\{@render gamePane\(\)\}/);
	});
	it('Song Beat still auto-pins (focus lock) when a round starts', () => {
		const s = src('lib/components/NpGame.svelte');
		expect(s).toMatch(/nextScrollLock\(scrollLocked, endState \? 'roundEnd' : 'roundStart'\)/);
	});
});
