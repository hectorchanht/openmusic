// loadFeatures: the song's bytes in, Song Beat's chart data out. fetch, the decoder and the Worker
// are fakes; the fallbacks, the head-first delivery, the time budget and the cache are the real code.
// `it.fails` marks a KNOWN BUG: the body states the correct behaviour. Once fixed, make it a plain `it`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./songbeat-audio', () => ({
	ANALYSIS_RATE: 10,
	analyzeSamples: vi.fn((x: Float32Array) => ({ from: 'main', duration: x.length / 10, onsets: [{}] }))
}));

import { analyzeSamples } from './songbeat-audio';
import { ANALYSIS_TIMEOUT_MS, loadFeatures, MAX_ANALYSIS_SEC, PARTIAL_HEAD_SEC } from './songbeat-audio-source';

type Job = { id: number; samples: Float32Array };
type Reply = (w: FakeWorker, job: Job) => void;
const good: Reply = (w, { id, samples }) =>
	w.onmessage({ data: { id, features: { from: 'worker', duration: samples.length / 10, onsets: [{}] } } });
let reply: Reply;
let terminated: number;
class FakeWorker {
	onmessage: (e: { data: unknown }) => void = () => {};
	onerror: () => void = () => {};
	postMessage(job: Job) {
		queueMicrotask(() => reply(this, job));
	}
	terminate() {
		terminated++;
	}
}

let seconds: number;
const fetchMock = vi.fn();
const bytes = (n = 2048) => new Response(new Uint8Array(n));
let n = 0;
const key = () => `song-${++n}`; // the cache is per module, so every test uses its own song

beforeEach(() => {
	reply = good;
	terminated = 0;
	seconds = 20;
	vi.mocked(analyzeSamples).mockClear();
	fetchMock.mockReset().mockImplementation(async () => bytes());
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('Worker', FakeWorker);
	vi.stubGlobal('OfflineAudioContext', class {
		decodeAudioData = async () => ({
			duration: seconds,
			numberOfChannels: 1,
			getChannelData: () => new Float32Array(Math.min(seconds, 1000) * 10)
		});
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('loadFeatures: which bytes', () => {
	it('tries the next url after an error, a refusal and a stub body', async () => {
		fetchMock
			.mockRejectedValueOnce(new TypeError('cors'))
			.mockResolvedValueOnce(new Response(new Uint8Array(2048), { status: 403 })) // a long error page
			.mockResolvedValueOnce(bytes(10));
		expect(await loadFeatures(key(), ['a', 'b', 'c', 'd'])).toMatchObject({ from: 'worker', duration: 20 });
		expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c', 'd']);
	});

	it('no url, or none that answers, is null', async () => {
		expect(await loadFeatures(key(), [])).toBeNull();
		fetchMock.mockRejectedValue(new TypeError('offline'));
		expect(await loadFeatures(key(), ['a'])).toBeNull();
	});

	it('a song over the length limit is not analysed', async () => {
		seconds = MAX_ANALYSIS_SEC + 1;
		expect(await loadFeatures(key(), ['a'])).toBeNull();
		expect(terminated).toBe(0);
	});
});

describe('loadFeatures: the worker', () => {
	it('is stopped after its answer', async () => {
		await loadFeatures(key(), ['a']);
		expect(terminated).toBe(1);
	});

	it('that cannot start, or cannot load, leaves the work to the main thread', async () => {
		reply = (w) => w.onerror();
		expect(await loadFeatures(key(), ['a'])).toMatchObject({ from: 'main' });
		vi.stubGlobal('Worker', class {
			constructor() {
				throw new Error('blocked');
			}
		});
		expect(await loadFeatures(key(), ['a'])).toMatchObject({ from: 'main' });
	});

	it('that reports an error, or finds no beat, is null', async () => {
		reply = (w, { id }) => w.onmessage({ data: { id, error: 'bad' } });
		expect(await loadFeatures(key(), ['a'])).toBeNull();
		reply = (w, { id }) => w.onmessage({ data: { id, features: { onsets: [] } } });
		expect(await loadFeatures(key(), ['a'])).toBeNull();
	});
});

describe('loadFeatures: the head comes first', () => {
	it('hands over the head with the full duration, then resolves with the whole song', async () => {
		seconds = 200;
		const onPartial = vi.fn();
		const full = await loadFeatures(key(), ['a'], onPartial);
		expect(onPartial).toHaveBeenCalledTimes(1);
		expect(onPartial.mock.calls[0][0].duration).toBe(200);
		expect(full?.duration).toBe(200);
	});

	it('a song that fits in the head is analysed once', async () => {
		seconds = PARTIAL_HEAD_SEC;
		const onPartial = vi.fn();
		await loadFeatures(key(), ['a'], onPartial);
		expect(onPartial).not.toHaveBeenCalled();
		expect(terminated).toBe(1);
	});

	it('a failed head does not lose the song', async () => {
		seconds = 200;
		reply = (w, job) => (job.samples.length < 2000 ? w.onmessage({ data: { id: job.id, error: 'x' } }) : good(w, job));
		const onPartial = vi.fn();
		expect(await loadFeatures(key(), ['a'], onPartial)).toMatchObject({ duration: 200 });
		expect(onPartial).not.toHaveBeenCalled();
	});
});

describe('loadFeatures: the time budget', () => {
	const settled = async (onPartial?: () => void) => {
		vi.useFakeTimers();
		reply = () => {}; // a worker that never answers
		let result: unknown = 'pending';
		void loadFeatures(key(), ['a'], onPartial).then((f) => (result = f));
		await vi.advanceTimersByTimeAsync(ANALYSIS_TIMEOUT_MS + 1000);
		return result;
	};

	it('gives up on a worker that never answers, so the game can start on the lyric chart', async () => {
		expect(await settled()).toBeNull();
	});

	// KNOWN BUG: the head analysis is awaited outside the race with the timeout. A worker that hangs on
	// the head keeps the promise pending for ever, and the cache keeps that promise for the song.
	it.fails('KNOWN BUG: gives up when the worker hangs on the head', async () => {
		seconds = 200;
		expect(await settled(() => {})).toBeNull();
	});
});

describe('loadFeatures: the cache', () => {
	it('a second ask for the same song shares the first', async () => {
		const k = key();
		const [a, b] = await Promise.all([loadFeatures(k, ['a']), loadFeatures(k, ['a'])]);
		expect(a).toBe(b);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('a failure is tried again', async () => {
		const k = key();
		fetchMock.mockRejectedValueOnce(new TypeError('offline'));
		expect(await loadFeatures(k, ['a'])).toBeNull();
		expect(await loadFeatures(k, ['a'])).not.toBeNull();
	});

	it('keeps four songs, and drops the oldest', async () => {
		const ks = [key(), key(), key(), key(), key()];
		for (const k of ks) await loadFeatures(k, ['a']);
		fetchMock.mockClear();
		await loadFeatures(ks[4], ['a']);
		expect(fetchMock).not.toHaveBeenCalled();
		await loadFeatures(ks[0], ['a']);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
