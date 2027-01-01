// The microphone half of the voice button. voice.svelte.test.ts stubs this module; here the two real
// paths run against fake browser APIs: the built-in recogniser, and record-then-transcribe.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/services/api-base', () => ({ apiFetch: m.apiFetch }));

import { captureMode, clipRequest, speak, startCapture, stopSpeaking, type CaptureHandle } from './voice-capture';

class FakeRecogniser {
	static last: FakeRecogniser;
	static startThrows = false;
	lang = '';
	onresult: ((e: unknown) => void) | null = null;
	onerror: ((e: { error: string }) => void) | null = null;
	onend: (() => void) | null = null;
	stop = vi.fn();
	abort = vi.fn();
	constructor() {
		FakeRecogniser.last = this;
	}
	start() {
		if (FakeRecogniser.startThrows) throw new Error('busy');
	}
	say(text: string, isFinal: boolean) {
		this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
	}
}
class FakeRecorder {
	static last: FakeRecorder;
	static isTypeSupported = (t: string) => t === 'audio/mp4';
	state = 'inactive';
	mimeType: string;
	ondataavailable: ((e: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor(_s: unknown, o?: { mimeType: string }) {
		this.mimeType = o?.mimeType ?? '';
		FakeRecorder.last = this;
	}
	start() {
		this.state = 'recording';
	}
	stop() {
		this.state = 'inactive';
		this.ondataavailable?.({ data: new Blob(['clip'], { type: this.mimeType }) });
		this.onstop?.();
	}
}

const micTrack = { stop: vi.fn() };
const getUserMedia = vi.fn();
let level = 0;
class FakeAudioContext {
	createMediaStreamSource = () => ({ connect() {} });
	createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) });
	close = async () => {};
}
const cb = { onInterim: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onUploading: vi.fn() };
const outcome = () => ({ final: cb.onFinal.mock.calls.map((c) => c[0]), error: cb.onError.mock.calls.flat() });
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let handle: CaptureHandle | null = null;

function browser(o: { speech?: boolean; mic?: boolean; meter?: boolean }) {
	vi.stubGlobal('window', {
		...(o.speech ? { webkitSpeechRecognition: FakeRecogniser } : {}),
		...(o.meter === false ? {} : { AudioContext: FakeAudioContext })
	});
	vi.stubGlobal('navigator', o.mic ? { mediaDevices: { getUserMedia } } : {});
	vi.stubGlobal('MediaRecorder', o.mic ? FakeRecorder : undefined);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	FakeRecogniser.startThrows = false;
	level = 0;
	getUserMedia.mockResolvedValue({ getTracks: () => [micTrack] });
	m.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ text: ' play Adele ' })));
	vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 16));
	vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});
afterEach(() => {
	handle?.abort();
	handle = null;
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('captureMode', () => {
	it.each([
		['speech', { speech: true, mic: true }],
		['record', { mic: true }],
		['none', {}]
	])('%s', (want, o) => {
		browser(o);
		expect(captureMode()).toBe(want);
	});

	it('a browser with neither says so', async () => {
		browser({});
		startCapture('en', 'en', cb);
		await run(0);
		expect(outcome()).toEqual({ final: [], error: ['unsupported'] });
	});
});

describe('built-in recogniser', () => {
	const start = () => {
		browser({ speech: true, mic: true });
		handle = startCapture('yue', 'zh-Hant', cb);
		return FakeRecogniser.last;
	};

	it('shows words as they come and delivers the final text once', () => {
		const rec = start();
		rec.say('play', false);
		rec.say('play Adele', true);
		rec.onend?.();
		expect(cb.onInterim).toHaveBeenCalledWith('play', undefined);
		expect(outcome()).toEqual({ final: ['play Adele'], error: [] });
		expect(rec.lang.toLowerCase()).toContain('yue');
	});

	it('an end without a final result still delivers what was heard', () => {
		const rec = start();
		rec.say('play Adele', false);
		rec.onend?.();
		expect(outcome()).toEqual({ final: ['play Adele'], error: [] });
	});

	it.each([
		['not-allowed', 'denied'],
		['no-speech', 'no-speech'],
		['aborted', 'no-speech']
	])('%s is reported as %s, once', (error, want) => {
		const rec = start();
		rec.onerror?.({ error });
		rec.onend?.();
		expect(outcome()).toEqual({ final: [], error: [want] });
		expect(getUserMedia).not.toHaveBeenCalled();
	});

	it('a network failure goes on by recording, and the handle follows', async () => {
		const rec = start();
		rec.onerror?.({ error: 'network' });
		rec.onend?.();
		await run(10);
		expect(outcome()).toEqual({ final: [], error: [] });
		handle!.stop();
		await run(10);
		expect(rec.stop).not.toHaveBeenCalled();
		expect(outcome()).toEqual({ final: ['play Adele'], error: [] });
	});

	it('a recogniser that cannot start is reported', async () => {
		FakeRecogniser.startThrows = true;
		start();
		await run(0);
		expect(outcome().error).toEqual(['unsupported']);
	});

	it('nothing is delivered after abort', () => {
		const rec = start();
		rec.say('play', false);
		handle!.abort();
		rec.say('play Adele', true);
		rec.onend?.();
		expect(rec.abort).toHaveBeenCalled();
		expect(outcome()).toEqual({ final: [], error: [] });
	});
});

describe('record and transcribe', () => {
	const start = async (meter = true) => {
		browser({ mic: true, meter });
		handle = startCapture('yue', 'zh-Hant', cb);
		await run(1);
	};

	it('stops by itself after a silence, uploads the clip and frees the microphone', async () => {
		level = 0.5;
		await start();
		await run(1000);
		level = 0;
		await run(1300);
		expect(m.apiFetch, 'still inside the pause').not.toHaveBeenCalled();
		await run(200);
		expect(m.apiFetch).toHaveBeenCalledTimes(1);
		const [url, init] = m.apiFetch.mock.calls[0];
		expect(url).toBe('/api/voice/transcribe?lang=yue');
		expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'audio/mp4' } });
		expect(cb.onUploading).toHaveBeenCalledTimes(1);
		expect(outcome()).toEqual({ final: ['play Adele'], error: [] });
		expect(micTrack.stop).toHaveBeenCalled();
	});

	it('silence from the start ends after 6 s with no upload', async () => {
		await start();
		await run(6100);
		expect(m.apiFetch).not.toHaveBeenCalled();
		expect(outcome()).toEqual({ final: [], error: ['no-speech'] });
		expect(micTrack.stop).toHaveBeenCalled();
	});

	it('endless noise is cut at 12 s', async () => {
		level = 0.5;
		await start();
		await run(11_900);
		expect(m.apiFetch).not.toHaveBeenCalled();
		await run(200);
		expect(m.apiFetch).toHaveBeenCalledTimes(1);
	});

	it('without a level meter the Done button still works', async () => {
		await start(false);
		await run(7000);
		expect(outcome().error).toEqual([]);
		handle!.stop();
		await run(1);
		expect(outcome().final).toEqual(['play Adele']);
	});

	it.each([
		['NotAllowedError', 'denied'],
		['NotFoundError', 'unsupported']
	])('getUserMedia %s is reported as %s', async (name, want) => {
		getUserMedia.mockRejectedValue(Object.assign(new Error(name), { name }));
		await start();
		expect(outcome().error).toEqual([want]);
	});

	it.each([
		['a failed upload', () => m.apiFetch.mockRejectedValue(new TypeError('offline')), 'network'],
		['an empty transcript', () => m.apiFetch.mockResolvedValue(new Response('{"text":" "}')), 'no-speech']
	])('%s is reported', async (_n, arrange, want) => {
		arrange();
		await start();
		handle!.stop();
		await run(1);
		expect(outcome()).toEqual({ final: [], error: [want] });
	});

	it('abort frees the microphone and uploads nothing', async () => {
		level = 0.5;
		await start();
		handle!.abort();
		await run(13_000);
		expect(micTrack.stop).toHaveBeenCalled();
		expect(m.apiFetch).not.toHaveBeenCalled();
		expect(outcome()).toEqual({ final: [], error: [] });
	});

	it('abort while the permission question is open frees the microphone once it is granted', async () => {
		let grant!: (s: unknown) => void;
		getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
		await start();
		handle!.abort();
		grant({ getTracks: () => [micTrack] });
		await run(1);
		expect(micTrack.stop).toHaveBeenCalled();
		expect(outcome()).toEqual({ final: [], error: [] });
	});

	// KNOWN BUG: stop() before the microphone opens cleans up without any callback, so the voice sheet
	// stays on "listening". `it.fails` turns red once fixed: make it a plain `it` then.
	it.fails('Done while the permission question is open still ends the session', async () => {
		let grant!: (s: unknown) => void;
		getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
		await start();
		handle!.stop();
		grant({ getTracks: () => [micTrack] });
		await run(13_000);
		expect(cb.onError.mock.calls.length + cb.onFinal.mock.calls.length).toBe(1);
	});
});

describe('clipRequest', () => {
	it('a picked engine sends the exact audio inside JSON', async () => {
		const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
		const init = await clipRequest(new Blob([bytes], { type: 'audio/webm;codecs=opus' }), { engine: 'openai', key: 'k' } as never);
		const body = JSON.parse(init.body as string);
		expect(body.mime).toBe('audio/webm');
		expect(Uint8Array.from(atob(body.audio), (c) => c.charCodeAt(0))).toEqual(bytes);
	});
});

describe('read aloud', () => {
	it('stops the previous sentence and uses the matching voice', () => {
		const synth = { cancel: vi.fn(), speak: vi.fn(), getVoices: () => [{ lang: 'en-US' }, { lang: 'zh_HK' }] };
		vi.stubGlobal('window', { speechSynthesis: synth });
		vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
		speak('你好', 'zh-HK');
		expect(synth.cancel).toHaveBeenCalledTimes(1);
		expect(synth.speak.mock.calls[0][0]).toMatchObject({ text: '你好', lang: 'zh-HK', voice: { lang: 'zh_HK' } });
		stopSpeaking();
		expect(synth.cancel).toHaveBeenCalledTimes(2);
	});

	it('does nothing where there is no speech', () => {
		vi.stubGlobal('window', {});
		expect(() => (speak('hi', 'en'), stopSpeaking())).not.toThrow();
	});
});
