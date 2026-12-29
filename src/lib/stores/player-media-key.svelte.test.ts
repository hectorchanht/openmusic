// The play key of the lock screen and headset, and the better cover for a song that starts with a
// Netease picture. attach() and both paths are the real player; play(), the network search for a
// cover and the audio element are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const h = vi.hoisted(() => ({ heal: vi.fn(), sync: vi.fn() }));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/cover-first-paint', async (orig) => ({
	...(await orig<typeof import('$lib/services/cover-first-paint')>()),
	healBeforePaint: h.heal
}));
vi.mock('$lib/services/cover-pick-shared', () => ({
	coverPickKeys: async () => null,
	fetchCoverPick: async () => null,
	submitCoverPick: async () => {}
}));

import { player } from './player.svelte';
import { PLAY_TRUTH_STALL_MS } from '$lib/services/play-truth';

const song = (n: number) => ({ uid: `netease:${n}`, source: 'netease', songid: `${n}`, title: `T${n}`, artist: 'A', album: '' }) as Track;
type Internals = {
	armedUid: string | null;
	srcSetAt: number;
	lastSrcKind: string | null;
	playGen: number;
	adoptedCoverUid: string | null;
	reresolveCurrent(): Promise<void>;
	redriveDownloadBlob(): Promise<void>;
	syncCoverToDownloadedFile(uid: string, url: string): void;
	postPlayCover(t: Track, gen: number): void;
};
const inner = player as unknown as Internals;

let keys: Record<string, () => void>;
let session: { metadata: { artwork: { src: string }[] } | null; playbackState: string };
let el: { paused: boolean; ended: boolean; play: ReturnType<typeof vi.fn> };
let play: ReturnType<typeof vi.spyOn>;
let reresolve: ReturnType<typeof vi.spyOn>;
let redrive: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	keys = {};
	session = { metadata: null, playbackState: 'none' };
	vi.stubGlobal('navigator', {
		onLine: true,
		mediaSession: Object.assign(session, {
			setPositionState() {},
			setActionHandler: (name: string, fn: () => void) => void (keys[name] = fn)
		})
	});
	vi.stubGlobal('MediaMetadata', class {
		constructor(init: object) {
			Object.assign(this, init);
		}
	});
	el = Object.assign(
		{ paused: true, ended: false, currentTime: 0, duration: NaN, readyState: 0, src: '' },
		{ setAttribute() {}, addEventListener() {}, pause() {}, play: vi.fn(async () => {}) }
	);
	player.attach(el as unknown as HTMLAudioElement);
	play = vi.spyOn(player, 'play').mockResolvedValue(undefined as never);
	reresolve = vi.spyOn(inner, 'reresolveCurrent').mockResolvedValue(undefined);
	redrive = vi.spyOn(inner, 'redriveDownloadBlob').mockResolvedValue(undefined);
	player.current = song(1);
	player.playing = false;
	player.loading = false;
	inner.armedUid = 'netease:1';
	inner.lastSrcKind = 'url';
	inner.srcSetAt = Date.now() - PLAY_TRUTH_STALL_MS - 1;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('the play key', () => {
	it('resumes a paused song in place', () => {
		keys.play();
		expect(el.play).toHaveBeenCalledTimes(1);
		expect(play).not.toHaveBeenCalled();
	});

	it('loads the song first when the element holds nothing for it (after a restart)', () => {
		inner.armedUid = null;
		keys.play();
		expect(play).toHaveBeenCalledWith(player.current, { fresh: false });
		expect(el.play).not.toHaveBeenCalled();
	});

	it('does nothing to a song that plays or still loads', () => {
		el.paused = false;
		player.playing = true;
		keys.play();
		player.playing = false;
		inner.srcSetAt = Date.now();
		keys.play();
		for (const f of [el.play, play, reresolve, redrive]) expect(f).not.toHaveBeenCalled();
	});

	it.each([
		['a stream by a new address', () => {}, () => reresolve],
		['a download from its own bytes', () => (inner.lastSrcKind = 'download-blob'), () => redrive],
		['a song never loaded by a fresh play', () => (inner.armedUid = null), () => play]
	])('revives a stuck song: %s', (_n, setup, called) => {
		el.paused = false;
		setup();
		keys.play();
		expect([reresolve, redrive, play].filter((f) => f.mock.calls.length)).toEqual([called()]);
	});
});

describe('a song that starts with a Netease picture', () => {
	const NETEASE = 'https://api.qijieya.cn/meting/?server=netease&type=pic&id=1';
	const BETTER = 'https://is1.mzstatic.com/image/better.jpg';
	let toFile: ReturnType<typeof vi.spyOn>;
	const start = async (answer: string | null, during = () => {}) => {
		h.heal.mockReset().mockImplementation(async () => (during(), answer));
		player.resolvedCover = NETEASE;
		inner.adoptedCoverUid = null;
		inner.postPlayCover(player.current!, inner.playGen);
		await new Promise((r) => setTimeout(r, 0));
	};
	beforeEach(() => {
		toFile = vi.spyOn(inner, 'syncCoverToDownloadedFile').mockImplementation(() => {});
	});

	it('gets the better one on screen, on the lock screen and in the downloaded file', async () => {
		await start(BETTER);
		expect(player.resolvedCover).toBe(BETTER);
		expect(JSON.stringify(session.metadata!.artwork)).toContain('better.jpg');
		expect(toFile).toHaveBeenCalledWith('netease:1', BETTER);
	});

	it.each<[string, string | null, () => void]>([
		['nothing better exists', null, () => {}],
		['the answer is not https', 'http://x/y.jpg', () => {}],
		['another song started meanwhile', BETTER, () => void inner.playGen++],
		['a picked cover arrived meanwhile', BETTER, () => void (inner.adoptedCoverUid = 'netease:1')]
	])('keeps what it has when %s', async (_n, answer, during) => {
		await start(answer, during);
		expect(h.heal).toHaveBeenCalledTimes(1);
		expect(player.resolvedCover).toBe(NETEASE);
		expect(toFile).not.toHaveBeenCalled();
	});
});
