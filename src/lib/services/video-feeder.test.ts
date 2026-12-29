// The Now Playing video is fed by hand: 1 MB ranges appended in order into one SourceBuffer. One byte
// out of place freezes the picture, so these tests check offsets, the stop, and what a bad answer does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoFeeder, type VideoStageError } from './video-stage';

const MB = 1024 * 1024;
const MIME = 'video/mp4; codecs="avc1.4d401f"';

let appended: number[] = [];
let appendThrows = 0;
let supported = true;
let ended = 0;
class FakeSourceBuffer extends EventTarget {
	appendBuffer(buf: ArrayBuffer) {
		if (appendThrows > 0) {
			appendThrows--;
			throw new DOMException('full', 'QuotaExceededError');
		}
		appended.push(buf.byteLength);
		queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
	}
}
class FakeMediaSource extends EventTarget {
	static isTypeSupported = () => supported;
	readyState = 'open';
	constructor() {
		super();
		setTimeout(() => this.dispatchEvent(new Event('sourceopen')), 0);
	}
	addSourceBuffer = () => new FakeSourceBuffer();
	endOfStream = () => void ended++;
}

let ranges: string[] = [];
let answer: (start: number, end: number, n: number) => Promise<Response> | Response;
const part = (start: number, end: number, total: number, h: Record<string, string> = {}) =>
	new Response(new Uint8Array(end - start + 1), {
		status: 206,
		headers: { 'content-range': `bytes ${start}-${end}/${total}`, 'x-ytmusic-video-mime': MIME, 'x-ytmusic-video-height': '720', ...h }
	});
const file = (total: number) => (s: number, e: number) => part(s, Math.min(e, total - 1), total);

let errors: VideoStageError[] = [];
let heights: number[] = [];
let feeder: VideoFeeder;
/** Seconds buffered per appended chunk; the element has no real decoder here. */
let secondsPerChunk = 10;
const video = {
	currentTime: 0,
	src: '',
	get buffered() {
		return { length: appended.length ? 1 : 0, end: () => appended.length * secondsPerChunk };
	}
};
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
	vi.useFakeTimers();
	appended = [];
	ranges = [];
	errors = [];
	heights = [];
	appendThrows = ended = 0;
	supported = true;
	secondsPerChunk = 10;
	video.currentTime = 0;
	video.src = '';
	vi.stubGlobal('MediaSource', FakeMediaSource);
	vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:feed');
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
	vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { headers: { Range: string } }) => {
		ranges.push(init.headers.Range);
		const [, s, e] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range)!;
		return answer(Number(s), Number(e), ranges.length);
	}));
	feeder = new VideoFeeder(video as unknown as HTMLVideoElement, 'vid', 720, {
		onMeta: (h) => heights.push(h),
		onError: (e) => errors.push(e)
	});
});
afterEach(() => {
	feeder.stop();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('VideoFeeder: start', () => {
	it.each([
		['404 = no picture', () => new Response('', { status: 404 }), { kind: 'none' }],
		['503 = gated, with the reason', () => new Response('', { status: 503, headers: { 'x-ytmusic-reason': 'LOGIN' } }), { kind: 'gated', reason: 'LOGIN' }],
		['500 = network', () => new Response('', { status: 500 }), { kind: 'network', reason: undefined }]
	])('%s', async (_n, res, want) => {
		answer = res;
		await feeder.start();
		expect(errors).toEqual([want]);
		expect(video.src).toBe('');
	});

	it('an unplayable codec is named, not attached', async () => {
		supported = false;
		answer = file(3 * MB);
		await feeder.start();
		expect(errors[0]).toMatchObject({ kind: 'unsupported', detail: expect.stringContaining(MIME) });
		expect(video.src).toBe('');
	});

	it('a device without MediaSource is told so and nothing is fetched', async () => {
		vi.stubGlobal('MediaSource', undefined);
		await feeder.start();
		expect(errors).toEqual([{ kind: 'unsupported', detail: 'mediasource:absent' }]);
		expect(ranges).toEqual([]);
	});
});

describe('VideoFeeder: the feed', () => {
	it('asks for back-to-back ranges and stops at the last byte', async () => {
		answer = file(2.5 * MB);
		void feeder.start();
		await run(5000);
		expect(heights).toEqual([720]);
		expect(ranges).toEqual([`bytes=0-${MB - 1}`, `bytes=${MB}-${2 * MB - 1}`, `bytes=${2 * MB}-${2.5 * MB - 1}`]);
		expect(appended).toEqual([MB, MB, MB / 2]);
		expect(errors).toEqual([]);
	});

	it('pauses 30 s ahead of the playhead and goes on when playback catches up', async () => {
		secondsPerChunk = 20;
		answer = file(50 * MB);
		void feeder.start();
		await run(5000);
		expect(ranges).toHaveLength(2);
		video.currentTime = 15;
		await run(1000);
		expect(ranges).toHaveLength(3);
	});

	it('an answer that ignores the range on the first call is the whole file', async () => {
		answer = () => new Response(new Uint8Array(4 * MB), { status: 200, headers: { 'x-ytmusic-video-mime': MIME } });
		void feeder.start();
		await run(5000);
		expect(appended).toEqual([4 * MB]);
		expect(ranges).toHaveLength(1);
	});

	it.each([
		['the whole file again', () => new Response(new Uint8Array(9), { status: 200 })],
		['a range at the wrong place', () => part(0, 9, 5 * MB)],
		['an error', () => new Response('', { status: 403 })]
	])('mid-feed, %s is refused and reported once', async (_n, bad) => {
		answer = (s, e, n) => (n === 1 ? part(s, e, 5 * MB) : bad());
		void feeder.start();
		await run(5000);
		expect(appended).toEqual([MB]);
		expect(errors).toEqual([{ kind: 'network' }]);
		expect(ranges).toHaveLength(2);
	});

	it('stop() ends the stream, frees the url and asks for nothing more', async () => {
		secondsPerChunk = 40;
		answer = file(50 * MB);
		void feeder.start();
		await run(100);
		feeder.stop();
		expect(vi.getTimerCount(), 'the 1 s pump is cleared').toBe(0);
		video.currentTime = 1000;
		await run(5000);
		expect(ranges).toHaveLength(1);
		expect(ended).toBe(1);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:feed');
	});
});

// KNOWN BUGS. Each body states the correct behaviour; `it.fails` turns red once fixed: make it a plain `it` then.
describe('VideoFeeder: known bugs', () => {
	// The catch leaves the retry to the 1 s pump, but the code after `finally` asks again at once.
	it.fails('a lost connection is retried about once a second, not in a tight loop', async () => {
		answer = (s, e, n) =>
			n === 1 ? part(s, e, 50 * MB) : new Promise((_, no) => setTimeout(() => no(new TypeError('offline')), 10));
		void feeder.start();
		await run(3000);
		expect(ranges.length).toBeLessThanOrEqual(6);
	});

	// append() swallows the error and the offset still moves on, which leaves a hole in the stream.
	it.fails('a chunk the buffer refused is asked for again or reported, never skipped', async () => {
		answer = (s, e) => {
			if (s === MB && !appended.includes(-1)) {
				appended.push(-1); // marks the refused chunk
				appendThrows = 1;
			}
			return part(s, Math.min(e, 5 * MB - 1), 5 * MB);
		};
		void feeder.start();
		await run(3000);
		const askedAgain = ranges.filter((r) => r.startsWith(`bytes=${MB}-`)).length > 1;
		expect(askedAgain || errors.length > 0).toBe(true);
	});
});
