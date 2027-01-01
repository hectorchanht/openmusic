// VOICE-DIRECT-GATE: the microphone stops by itself when the sentence is finished, and never before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTLE_MS, createEndpointer } from './voice-endpoint';
import { isCompleteCommand, saidTwice } from './voice-intent';

const end = vi.fn();
beforeEach(() => {
	vi.useFakeTimers();
	end.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('VOICE-DIRECT-GATE endpointing', () => {
	it('a complete sentence plus a short silence ends the listening, with exactly the words shown', () => {
		const ear = createEndpointer(end);
		ear.hear('播張學友');
		vi.advanceTimersByTime(SETTLE_MS - 1);
		expect(end).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(end.mock.calls).toEqual([['播張學友', 'settled']]);
	});

	it('every new word restarts the silence', () => {
		const ear = createEndpointer(end);
		ear.hear('播張學友');
		vi.advanceTimersByTime(SETTLE_MS - 100);
		ear.hear('播張學友嘅吻別');
		vi.advanceTimersByTime(SETTLE_MS - 1);
		expect(end).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(end.mock.calls).toEqual([['播張學友嘅吻別', 'settled']]);
	});

	it('the same words reported again do not postpone the end', () => {
		const ear = createEndpointer(end);
		ear.hear('next song');
		vi.advanceTimersByTime(SETTLE_MS - 100);
		ear.hear('next song');
		vi.advanceTimersByTime(100);
		expect(end).toHaveBeenCalledTimes(1);
	});

	it.each(['播', '我想聽', '播張', '播張學友嘅', 'play', 'play the', 'play hello by', 'I want to listen to'])(
		'half a sentence is not cut off: %s',
		(text) => {
			const ear = createEndpointer(end);
			ear.hear(text);
			vi.advanceTimersByTime(60_000);
			expect(end).not.toHaveBeenCalled();
		}
	);

	it('saying it twice ends at once and asks for it once', () => {
		const ear = createEndpointer(end);
		ear.hear('播張學友 播張學友');
		expect(end.mock.calls).toEqual([['播張學友', 'repeated']]);
	});

	it('cancel drops the pending end', () => {
		const ear = createEndpointer(end);
		ear.hear('下一首');
		ear.cancel();
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(end).not.toHaveBeenCalled();
	});
});

it.each(['下一首', '方大同', '播忘了我', '吻別', '帝女花', '播吻別', 'Hello', 'who sang this', '今日天氣點樣'])('complete: %s', (text) => {
	expect(isCompleteCommand(text)).toBe(true);
});

it.each([
	['下一首下一首', '下一首'],
	['方大同，方大同', '方大同'],
	['play hello play hello', 'play hello'],
	['New York New York', null],
	['Bye Bye', null],
	['對不起', null],
	['播帝女花', null]
])('said twice: %s → %s', (text, once) => {
	expect(saidTwice(text)).toBe(once);
});

describe('VOICE-DIRECT-GATE the start of a request is not a request', () => {
	it.each(['我想', '我要', '幫我', '可唔可以', '可唔可以幫我', 'can you', 'I want to', 'I want to hear'])('%s', (text) => {
		vi.useFakeTimers();
		const ended = vi.fn();
		createEndpointer(ended).hear(text);
		vi.advanceTimersByTime(10_000);
		expect(ended).not.toHaveBeenCalled();
		vi.useRealTimers();
	});
});
