import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

// Restore, retry and cancel: the pipeline paths action-pipeline.svelte.test.ts never reached.

vi.mock('$app/environment', () => ({ browser: true }));
import { ActionPipeline } from './action-pipeline.svelte';

const KEY = 'openmusic:action-pipeline:v1';
const { mem, storage } = memStorage();
const nav = { onLine: true };
let pipe: ActionPipeline;

beforeEach(() => {
	mem.clear();
	nav.onLine = true;
	vi.stubGlobal('localStorage', storage);
	vi.stubGlobal('navigator', nav);
	vi.stubGlobal('addEventListener', vi.fn());
	pipe = new ActionPipeline();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('restore', () => {
	it('an offline like survives a restart and replays exactly once', async () => {
		pipe.setOnline(false);
		pipe.scheduleLike('u1', 'T', 'A', true, vi.fn(), { track: { uid: 'u1' } });

		const next = new ActionPipeline();
		const replay = vi.fn(async () => {});
		next.init();
		next.registerReplay('like', replay);
		await vi.waitFor(() => expect(next.jobs[0].state).toBe('done'));
		expect(replay).toHaveBeenCalledTimes(1);
		expect(replay).toHaveBeenCalledWith(expect.objectContaining({ key: 'u1', payload: { track: { uid: 'u1' }, liked: true } }));
		expect(JSON.parse(mem.get(KEY)!)).toEqual([]);
	});

	it.each(['{broken', '{"not":"a list"}', '[null,{"key":5}]'])('a corrupt store (%s) starts empty', (raw) => {
		mem.set(KEY, raw);
		expect(() => pipe.init()).not.toThrow();
		expect(pipe.jobs).toEqual([]);
	});

	it('a restored job never shares an id with a new one', () => {
		mem.set(KEY, JSON.stringify([{ id: 7, lane: 'like', kind: 'like', key: 'u', payload: {} }]));
		pipe.init();
		expect(pipe.beginPlay('p', 'P').jobId).toBe(8);
	});
});

describe('retry and cancel', () => {
	it('a replay that fails is shown as failed, and retry runs it again', async () => {
		const replay = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValue(undefined);
		pipe.registerReplay('like', replay);
		pipe.setOnline(false);
		pipe.scheduleLike('u1', 'T', 'A', true, async () => replay(), { track: { uid: 'u1' } });
		pipe.setOnline(true);
		await vi.waitFor(() => expect(pipe.failedCount).toBe(1));
		pipe.retry(pipe.jobs[0].id);
		await vi.waitFor(() => expect(pipe.jobs[0].state).toBe('done'));
		expect(replay).toHaveBeenCalledTimes(2);
	});

	it('cancelling a play aborts it and clears the pending row', () => {
		const { signal, jobId } = pipe.beginPlay('p', 'P');
		pipe.cancel(jobId);
		expect(signal.aborted).toBe(true);
		expect(pipe.playPendingKey).toBeNull();
		expect(pipe.jobs[0].state).toBe('cancelled');
	});

	it('cancelling an offline like drops it from the saved queue', () => {
		pipe.setOnline(false);
		pipe.scheduleLike('u1', 'T', 'A', true, vi.fn(), { track: { uid: 'u1' } });
		expect(JSON.parse(mem.get(KEY)!)).toHaveLength(1);
		pipe.cancel(pipe.jobs[0].id);
		expect(JSON.parse(mem.get(KEY)!)).toEqual([]);
	});

	it('losing the connection aborts a play that is still resolving', () => {
		const { signal } = pipe.beginPlay('p', 'P');
		pipe.setOnline(false);
		expect(signal.aborted).toBe(true);
	});

	it('clear-finished keeps what is still waiting', () => {
		pipe.finishPlay(pipe.beginPlay('a', 'A').jobId, false);
		pipe.beginPlay('b', 'B');
		pipe.clearFinished();
		expect(pipe.jobs.map((j) => j.key)).toEqual(['b']);
	});

	it('a finished job leaves the list after a few seconds', () => {
		vi.useFakeTimers();
		pipe.finishPlay(pipe.beginPlay('a', 'A').jobId, true);
		expect(pipe.visible).toBe(true);
		vi.advanceTimersByTime(4000);
		expect(pipe.jobs).toEqual([]);
	});
});
