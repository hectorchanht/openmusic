import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Microphone capture (6% covered before the 2026-12-28 burn). Fake recogniser / recorder: what is
// tested is which ONE of final / error reaches the sheet, and that the mic is always released.

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/services/api-base', () => ({ apiFetch }));

import { captureMode, clipRequest, startCapture, type CaptureCallbacks } from './voice-capture';

class FakeSpeech {
	static last: FakeSpeech;
	lang = '';
	onresult: ((e: unknown) => void) | null = null;
	onerror: ((e: { error: string }) => void) | null = null;
	onend: (() => void) | null = null;
	start = vi.fn();
	stop = vi.fn(() => this.onend?.());
	abort = vi.fn(() => this.onend?.());
	constructor() {
		FakeSpeech.last = this;
	}
	say(text: string, isFinal = false) {
		this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
	}
}

class FakeRecorder {
	static last: FakeRecorder | undefined;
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
		this.onstop?.();
	}
	hear(bytes = 'abc') {
		this.ondataavailable?.({ data: new Blob([bytes]) });
	}
}

const track = { stop: vi.fn() };
const getUserMedia = vi.fn();

function callbacks() {
	return { onInterim: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onUploading: vi.fn() } satisfies CaptureCallbacks;
}
function withSpeech() {
	vi.stubGlobal('window', { SpeechRecognition: FakeSpeech });
}
function withRecorder() {
	vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
	vi.stubGlobal('MediaRecorder', FakeRecorder);
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	FakeRecorder.last = undefined;
	getUserMedia.mockResolvedValue({ getTracks: () => [track] });
	vi.stubGlobal('window', {});
	vi.stubGlobal('navigator', {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('captureMode', () => {
	it('prefers the recogniser, then the recorder, then nothing', async () => {
		expect(captureMode()).toBe('none');
		const cb = callbacks();
		startCapture('en', 'en', cb);
		await settle();
		expect(cb.onError).toHaveBeenCalledWith('unsupported');
		withRecorder();
		expect(captureMode()).toBe('record');
		withSpeech();
		expect(captureMode()).toBe('speech');
	});
});

describe('speech mode', () => {
	beforeEach(withSpeech);

	it('streams interim words and delivers the final text once', () => {
		const cb = callbacks();
		startCapture('en', 'en', cb);
		FakeSpeech.last.say('play');
		FakeSpeech.last.say('play jay ', true);
		FakeSpeech.last.onend?.();
		expect(cb.onInterim).toHaveBeenCalledWith('play');
		expect(cb.onFinal.mock.calls).toEqual([['play jay']]);
		expect(cb.onError).not.toHaveBeenCalled();
	});

	it('Done delivers the words heard so far', () => {
		const cb = callbacks();
		const cap = startCapture('en', 'en', cb);
		FakeSpeech.last.say('play jay');
		cap.stop();
		expect(cb.onFinal).toHaveBeenCalledWith('play jay');
	});

	it.each([
		['not-allowed', 'denied'],
		['no-speech', 'no-speech'],
		['network', 'network']
	])('%s → %s, once', (error, code) => {
		const cb = callbacks();
		startCapture('en', 'en', cb);
		FakeSpeech.last.onerror?.({ error });
		FakeSpeech.last.onend?.();
		expect(cb.onError.mock.calls).toEqual([[code]]);
	});

	it('abort is silent, even though the recogniser still fires onend', () => {
		const cb = callbacks();
		startCapture('en', 'en', cb).abort();
		expect(FakeSpeech.last.abort).toHaveBeenCalled();
		expect(cb.onError).not.toHaveBeenCalled();
		expect(cb.onFinal).not.toHaveBeenCalled();
	});

	it('a recogniser with no network hands over to the recorder', async () => {
		withRecorder();
		const cb = callbacks();
		const cap = startCapture('en', 'en', cb);
		FakeSpeech.last.onerror?.({ error: 'service-not-allowed' });
		FakeSpeech.last.onend?.();
		await settle();
		expect(cb.onError).not.toHaveBeenCalled();
		expect(FakeRecorder.last?.state).toBe('recording');
		cap.abort();
		expect(track.stop).toHaveBeenCalled();
	});
});

describe('record mode', () => {
	beforeEach(withRecorder);

	it('Done uploads the clip, delivers the text and releases the mic', async () => {
		apiFetch.mockResolvedValue(new Response(JSON.stringify({ text: ' 帝女花 ' })));
		const cb = callbacks();
		const cap = startCapture('yue', 'zh-Hant', cb);
		await settle();
		FakeRecorder.last!.hear();
		cap.stop();
		await settle();
		expect(cb.onUploading).toHaveBeenCalledTimes(1);
		expect(cb.onFinal).toHaveBeenCalledWith('帝女花');
		expect(track.stop).toHaveBeenCalled();
		const [url, init] = apiFetch.mock.calls[0];
		expect(url).toBe('/api/voice/transcribe?lang=yue');
		expect(init.headers).toEqual({ 'content-type': 'audio/mp4' });
	});

	it('stops by itself at the 12 s cap', async () => {
		apiFetch.mockResolvedValue(new Response(JSON.stringify({ text: 'x' })));
		const cb = callbacks();
		startCapture('en', 'en', cb);
		await settle();
		FakeRecorder.last!.hear();
		await vi.advanceTimersByTimeAsync(11_999);
		expect(apiFetch).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(cb.onFinal).toHaveBeenCalledWith('x');
	});

	it.each([
		['an empty transcript', () => apiFetch.mockResolvedValue(new Response('{"text":"  "}')), 'no-speech'],
		['a failed upload', () => apiFetch.mockRejectedValue(new TypeError('offline')), 'network']
	])('%s → %s', async (_name, arrange, code) => {
		arrange();
		const cb = callbacks();
		const cap = startCapture('en', 'en', cb);
		await settle();
		FakeRecorder.last!.hear();
		cap.stop();
		await settle();
		expect(cb.onError.mock.calls).toEqual([[code]]);
		expect(cb.onFinal).not.toHaveBeenCalled();
	});

	it.each([
		['NotAllowedError', 'denied'],
		['NotFoundError', 'unsupported']
	])('getUserMedia %s → %s', async (name, code) => {
		getUserMedia.mockRejectedValue(Object.assign(new Error(name), { name }));
		const cb = callbacks();
		startCapture('en', 'en', cb);
		await settle();
		expect(cb.onError).toHaveBeenCalledWith(code);
	});

	it('abort during the upload delivers nothing', async () => {
		let answer!: (r: Response) => void;
		apiFetch.mockReturnValue(new Promise<Response>((r) => (answer = r)));
		const cb = callbacks();
		const cap = startCapture('en', 'en', cb);
		await settle();
		FakeRecorder.last!.hear();
		cap.stop();
		await settle();
		cap.abort();
		answer(new Response('{"text":"late"}'));
		await settle();
		expect(cb.onFinal).not.toHaveBeenCalled();
		expect(cb.onError).not.toHaveBeenCalled();
	});

	it('closing while the permission prompt is open releases the mic when it is granted', async () => {
		let grant!: (s: unknown) => void;
		getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
		const cb = callbacks();
		startCapture('en', 'en', cb).abort();
		grant({ getTracks: () => [track] });
		await settle();
		expect(track.stop).toHaveBeenCalled();
		expect(FakeRecorder.last).toBeUndefined();
	});

	// BUG (reported, not fixed): Done pressed while the permission prompt is still open. The stop is
	// remembered, but no final and no error is ever sent, so the sheet stays on "listening" with a
	// dead mic. `it.fails` turns red once fixed: change it to a plain `it` then.
	it.fails('Done before the mic is granted still ends the session', async () => {
		let grant!: (s: unknown) => void;
		getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
		const cb = callbacks();
		startCapture('en', 'en', cb).stop();
		grant({ getTracks: () => [track] });
		await vi.advanceTimersByTimeAsync(20_000);
		expect(cb.onError.mock.calls.length + cb.onFinal.mock.calls.length).toBe(1);
	});
});

describe('clipRequest', () => {
	it('keeps a picked engine and its key in the body, with the audio intact', async () => {
		const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256);
		const req = await clipRequest(new Blob([bytes], { type: 'audio/webm;codecs=opus' }), {
			engine: 'openai',
			apiKey: 'test-key'
		});
		expect(JSON.stringify(req.headers)).not.toContain('test-key');
		const body = JSON.parse(String(req.body));
		expect(body).toMatchObject({ engine: 'openai', apiKey: 'test-key', mime: 'audio/webm' });
		expect(Uint8Array.from(atob(body.audio), (c) => c.charCodeAt(0))).toEqual(bytes);
	});
});
