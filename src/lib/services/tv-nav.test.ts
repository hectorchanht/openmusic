import { describe, it, expect } from 'vitest';
import { keyToAction, pickNext, isTvUserAgent, shouldEnterTv, type TvRect } from './tv-nav';

describe('keyToAction (dawn-tv-big-screen)', () => {
	it('maps D-pad, OK and Back by key name', () => {
		expect(keyToAction({ key: 'ArrowUp' })).toBe('up');
		expect(keyToAction({ key: 'ArrowDown' })).toBe('down');
		expect(keyToAction({ key: 'ArrowLeft' })).toBe('left');
		expect(keyToAction({ key: 'ArrowRight' })).toBe('right');
		expect(keyToAction({ key: 'Enter' })).toBe('select');
		expect(keyToAction({ key: 'Escape' })).toBe('back');
		expect(keyToAction({ key: 'GoBack' })).toBe('back');
	});

	it('maps media keys', () => {
		expect(keyToAction({ key: 'MediaPlayPause' })).toBe('playpause');
		expect(keyToAction({ key: 'MediaTrackNext' })).toBe('next');
		expect(keyToAction({ key: 'MediaTrackPrevious' })).toBe('prev');
	});

	it('falls back to TV keyCodes when the key is Unidentified (Tizen / webOS)', () => {
		expect(keyToAction({ key: 'Unidentified', keyCode: 10009 })).toBe('back');
		expect(keyToAction({ key: 'Unidentified', keyCode: 461 })).toBe('back');
		expect(keyToAction({ key: 'Unidentified', keyCode: 10252 })).toBe('playpause');
		expect(keyToAction({ keyCode: 415 })).toBe('play');
		expect(keyToAction({ keyCode: 19 })).toBe('pause');
		expect(keyToAction({ keyCode: 40 })).toBe('down');
	});

	it('returns null for keys that mean nothing on TV', () => {
		expect(keyToAction({ key: 'a', keyCode: 65 })).toBeNull();
		expect(keyToAction({})).toBeNull();
	});

	it('leaves typing keys to a focused text field', () => {
		expect(keyToAction({ key: ' ' }, true)).toBeNull();
		expect(keyToAction({ key: 'Backspace' }, true)).toBeNull();
		expect(keyToAction({ key: 'ArrowLeft' }, true)).toBeNull();
		expect(keyToAction({ key: 'ArrowRight' }, true)).toBeNull();
		// Up/Down still leave the field, Enter still submits, Escape still backs out.
		expect(keyToAction({ key: 'ArrowDown' }, true)).toBe('down');
		expect(keyToAction({ key: 'Enter' }, true)).toBe('select');
		expect(keyToAction({ key: 'Escape' }, true)).toBe('back');
	});
});

describe('pickNext — spatial navigation', () => {
	// A 3x2 grid of 100x100 tiles with 20px gaps:
	// [0][1][2]
	// [3][4][5]
	const grid: TvRect[] = [0, 1, 2, 3, 4, 5].map((i) => ({
		left: (i % 3) * 120,
		top: Math.floor(i / 3) * 120,
		width: 100,
		height: 100
	}));

	it('moves to the neighbour in each direction', () => {
		expect(pickNext(grid[4], grid, 'left')).toBe(3);
		expect(pickNext(grid[4], grid, 'right')).toBe(5);
		expect(pickNext(grid[4], grid, 'up')).toBe(1);
		expect(pickNext(grid[1], grid, 'down')).toBe(4);
	});

	it('stays put at an edge (no wrap)', () => {
		expect(pickNext(grid[0], grid, 'left')).toBe(-1);
		expect(pickNext(grid[0], grid, 'up')).toBe(-1);
		expect(pickNext(grid[5], grid, 'right')).toBe(-1);
		expect(pickNext(grid[5], grid, 'down')).toBe(-1);
	});

	it('prefers the in-line target over a nearer off-line one', () => {
		const from: TvRect = { left: 0, top: 0, width: 100, height: 40 };
		const cands: TvRect[] = [
			{ left: 300, top: 50, width: 100, height: 40 }, // nearer vertically, off to the side
			{ left: 10, top: 200, width: 80, height: 40 } // further, directly below
		];
		expect(pickNext(from, cands, 'down')).toBe(1);
	});

	it('moves from a wide header down onto a shelf row and back up', () => {
		const header: TvRect = { left: 0, top: 0, width: 1000, height: 60 };
		const row: TvRect[] = [
			{ left: 0, top: 100, width: 200, height: 200 },
			{ left: 220, top: 100, width: 200, height: 200 }
		];
		expect(pickNext(header, row, 'down')).toBe(0);
		expect(pickNext(row[1], [header], 'up')).toBe(0);
	});

	it('ignores hidden (zero-size) candidates', () => {
		const from: TvRect = { left: 0, top: 0, width: 100, height: 100 };
		expect(pickNext(from, [{ left: 200, top: 0, width: 0, height: 0 }], 'right')).toBe(-1);
	});
});

describe('isTvUserAgent', () => {
	it('recognises the big TV platforms', () => {
		const tvs = [
			'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36',
			'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager',
			'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0 Mobile Safari/537.36',
			'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4) AppleWebKit/537.36 Chrome/112.0 Safari/537.36',
			'Mozilla/5.0 (Linux; Android 12; Chromecast) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36 OpenMusicTV',
			'Mozilla/5.0 (Linux; VIDAA 5.0; Hisense) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/89 Safari/537.36'
		];
		for (const ua of tvs) expect(isTvUserAgent(ua), ua).toBe(true);
	});

	it('does not claim phones, tablets or desktops', () => {
		const others = [
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
			'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
			'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
		];
		for (const ua of others) expect(isTvUserAgent(ua), ua).toBe(false);
		expect(isTvUserAgent('')).toBe(false);
		expect(isTvUserAgent(null)).toBe(false);
	});
});

describe('shouldEnterTv', () => {
	const tv = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) TV Safari/537.36';
	const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1';
	it('sends a TV on the home path to /tv', () => {
		expect(shouldEnterTv({ ua: tv, pathname: '/', optedOut: false, query: null })).toBe(true);
	});
	it('never redirects a deep link, an opted-out TV, or a phone', () => {
		expect(shouldEnterTv({ ua: tv, pathname: '/song/x', optedOut: false, query: null })).toBe(false);
		expect(shouldEnterTv({ ua: tv, pathname: '/', optedOut: true, query: null })).toBe(false);
		expect(shouldEnterTv({ ua: phone, pathname: '/', optedOut: false, query: null })).toBe(false);
	});
	it('honours ?tv=0 and ?tv=1', () => {
		expect(shouldEnterTv({ ua: tv, pathname: '/', optedOut: false, query: '0' })).toBe(false);
		expect(shouldEnterTv({ ua: phone, pathname: '/', optedOut: true, query: '1' })).toBe(true);
	});
});
