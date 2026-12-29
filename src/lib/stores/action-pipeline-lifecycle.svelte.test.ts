// The action pipeline across app restarts, lost connections, cancels and retries: the paths where a
// tap can be lost without a sign. The lane basics are in action-pipeline.svelte.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false }));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: () => {} }));

import { ActionPipeline, type PipelineJob } from './action-pipeline.svelte';

const STORE_KEY = 'openmusic:action-pipeline:v1';
let nav: { onLine: boolean };
let bus: EventTarget;
let mem: Map<string, string>;

const stored = (): PipelineJob[] => JSON.parse(mem.get(STORE_KEY) ?? '[]');
/** A fresh app start over the same storage. */
function boot() {
	const pipe = new ActionPipeline();
	pipe.init();
	return pipe;
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
	vi.useFakeTimers();
	nav = { onLine: true };
	bus = new EventTarget();
	const s = memStorage();
	mem = s.mem;
	vi.stubGlobal('navigator', nav);
	vi.stubGlobal('localStorage', s.storage);
	vi.stubGlobal('addEventListener', bus.addEventListener.bind(bus));
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('offline actions across an app restart', () => {
	it('a like made offline is stored with its final state and replayed once after a restart', async () => {
		nav.onLine = false;
		const before = boot();
		const track = { track: { uid: 'u1' } };
		before.scheduleLike('u1', 'T', 'A', true, vi.fn(), track);
		before.scheduleLike('u1', 'T', 'A', false, vi.fn(), track);
		expect(stored()).toHaveLength(1);
		expect(stored()[0].payload).toEqual({ track: { uid: 'u1' }, liked: false });

		nav.onLine = true;
		const after = boot();
		const replay = vi.fn(async (_job: PipelineJob) => {});
		after.registerReplay('like', replay);
		await settle();
		expect(replay).toHaveBeenCalledTimes(1);
		expect(replay.mock.calls[0][0].payload?.liked).toBe(false);
		expect(stored()).toEqual([]);
	});

	it('a restored job waits for its owner to register, then runs', async () => {
		nav.onLine = false;
		void boot().enqueue('add', 'k', 'T', vi.fn(), { payload: { n: 1 } });
		nav.onLine = true;
		const after = boot();
		await settle();
		expect(after.jobs[0].state).toBe('offline-queued');
		expect(stored()).toHaveLength(1);
		const replay = vi.fn(async () => {});
		after.registerReplay('add', replay);
		await settle();
		expect(replay).toHaveBeenCalledTimes(1);
		expect(after.jobs[0].state).toBe('done');
	});

	it('new jobs never reuse the id of a restored one', () => {
		nav.onLine = false;
		const before = boot();
		void before.enqueue('add', 'k1', 'T', vi.fn(), { payload: {} });
		void before.enqueue('add', 'k2', 'T', vi.fn(), { payload: {} });
		const after = boot();
		after.beginPlay('k3', 'T');
		expect(new Set(after.jobs.map((j) => j.id)).size).toBe(3);
	});

	it.each([['not JSON', '{oops'], ['not a list', '{"a":1}'], ['junk rows', '[null,{"id":4}]']])(
		'a damaged store (%s) starts empty instead of blocking the app',
		(_name, raw) => {
			mem.set(STORE_KEY, raw);
			expect(boot().jobs).toEqual([]);
		}
	);

	it('a full storage keeps the action in memory for this session', async () => {
		nav.onLine = false;
		const pipe = boot();
		vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
			throw new Error('quota');
		});
		const write = vi.fn();
		pipe.scheduleLike('u1', 'T', 'A', true, write, {});
		bus.dispatchEvent(new Event('online'));
		await settle();
		expect(write).toHaveBeenCalledTimes(1);
	});
});

describe('losing the connection', () => {
	it('aborts the play that is still resolving', () => {
		const pipe = boot();
		const { signal } = pipe.beginPlay('a', 'A');
		bus.dispatchEvent(new Event('offline'));
		expect(signal.aborted).toBe(true);
		expect(pipe.isOnline()).toBe(false);
	});

	it('one failing replay is shown as failed and does not stop the others; retry runs it again', async () => {
		nav.onLine = false;
		const pipe = boot();
		void pipe.enqueue('add', 'bad', 'T', vi.fn(), { payload: {} });
		void pipe.enqueue('add', 'good', 'T', vi.fn(), { payload: {} });
		let broken = true;
		pipe.registerReplay('add', async (j) => {
			if (j.key === 'bad' && broken) throw new Error('503');
		});
		bus.dispatchEvent(new Event('online'));
		await settle();
		const state = (k: string) => pipe.jobs.find((j) => j.key === k)?.state;
		expect([state('bad'), state('good')]).toEqual(['failed', 'done']);
		expect(pipe.failedCount).toBe(1);

		broken = false;
		pipe.retry(pipe.jobs.find((j) => j.key === 'bad')!.id);
		await settle();
		expect(state('bad')).toBe('done');
	});
});

describe('cancel, finish and clean-up', () => {
	it('cancelling the current play aborts it and clears the pending row', () => {
		const pipe = boot();
		const { signal, jobId } = pipe.beginPlay('a', 'A');
		pipe.cancel(jobId);
		expect(signal.aborted).toBe(true);
		expect(pipe.playPendingKey).toBeNull();
		pipe.finishPlay(jobId, true);
		expect(pipe.jobs[0].state).toBe('cancelled');
	});

	it('a superseded play that answers late does not clear the newer one', () => {
		const pipe = boot();
		const a = pipe.beginPlay('a', 'A');
		const b = pipe.beginPlay('b', 'B');
		pipe.finishPlay(a.jobId, false);
		expect(pipe.playPendingKey).toBe('b');
		expect(pipe.failedCount).toBe(0);
		pipe.finishPlay(b.jobId, true);
		expect(pipe.playPendingKey).toBeNull();
	});

	it('cancelling a like before it is sent stops the write', async () => {
		const pipe = boot();
		const write = vi.fn();
		pipe.scheduleLike('u1', 'T', 'A', true, write);
		pipe.cancel(pipe.jobs[0].id);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(write).not.toHaveBeenCalled();
	});

	it('a failed step does not block the next one in the serial lane', async () => {
		const pipe = boot();
		const ran: string[] = [];
		const a = pipe.enqueue('add', 'a', 'A', async () => {
			throw new Error('nope');
		});
		const b = pipe.enqueue('add', 'b', 'B', async () => void ran.push('b'));
		await Promise.all([a, b]);
		expect(ran).toEqual(['b']);
		expect(pipe.jobs.map((j) => [j.key, j.state])).toEqual([['b', 'done'], ['a', 'failed']]);
	});

	it('a done job leaves by itself; a failed one stays until cleared', async () => {
		const pipe = boot();
		pipe.finishPlay(pipe.beginPlay('a', 'A').jobId, true);
		pipe.finishPlay(pipe.beginPlay('b', 'B').jobId, false);
		await vi.advanceTimersByTimeAsync(4_000);
		expect(pipe.jobs.map((j) => j.key)).toEqual(['b']);
		expect(pipe.visible).toBe(true);
		pipe.clearFinished();
		expect(pipe.visible).toBe(false);
	});
});

describe('known bugs', () => {
	// Each body states the correct behaviour. `it.fails` turns red once the bug is fixed: change it
	// to a plain `it` then.

	// persist() keeps only 'offline-queued' rows, and a replay marks its row 'active' first, so an app
	// killed while the request is in flight forgets the action.
	it.fails('an app killed during a replay still has the action on the next start', async () => {
		nav.onLine = false;
		const pipe = boot();
		void pipe.enqueue('add', 'k', 'T', vi.fn(), { payload: { n: 1 } });
		pipe.registerReplay('add', () => new Promise(() => {}));
		bus.dispatchEvent(new Event('online'));
		await settle();
		expect(pipe.jobs[0].state).toBe('active');
		expect(boot().jobs.map((j) => j.key)).toEqual(['k']);
	});

	// retry() re-queues the row as an offline action, but a play has no replay handler, so the row
	// never runs again and the pill stays up.
	it.fails('retrying a failed play does not leave a row waiting for ever', async () => {
		const pipe = boot();
		const { jobId } = pipe.beginPlay('a', 'A');
		pipe.finishPlay(jobId, false);
		pipe.retry(jobId);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(pipe.jobs.some((j) => j.state === 'offline-queued')).toBe(false);
	});
});
