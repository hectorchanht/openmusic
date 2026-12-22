import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ActionPipeline } from './action-pipeline.svelte';
// quick-261214-pipe/offline/seamless invariants.
describe('PIPELINE-GATE action pipeline', () => {
	let pipe: ActionPipeline;
	beforeEach(() => { pipe = new ActionPipeline(); });
	it('rapid A→B→C play taps abort A and B, only C active, no failure', () => {
		const a = pipe.beginPlay('a', 'A');
		const b = pipe.beginPlay('b', 'B');
		const c = pipe.beginPlay('c', 'C');
		expect(a.signal.aborted).toBe(true);
		expect(b.signal.aborted).toBe(true);
		expect(c.signal.aborted).toBe(false);
		expect(pipe.jobs.filter((j) => j.state === 'cancelled')).toHaveLength(2);
		expect(pipe.jobs.filter((j) => j.state === 'failed')).toHaveLength(0);
		expect(pipe.playPendingKey).toBe('c');
	});
	it('like toggle-spam coalesces to one final write', async () => {
		vi.useFakeTimers();
		const write = vi.fn();
		pipe.scheduleLike('u1', 'T', 'A', true, write);
		pipe.scheduleLike('u1', 'T', 'A', false, write);
		pipe.scheduleLike('u1', 'T', 'A', true, write);
		await vi.advanceTimersByTimeAsync(400);
		expect(write).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});
	it('offline like persists as offline-queued and replays once on reconnect', async () => {
		pipe.setOnline(false);
		const write = vi.fn();
		pipe.scheduleLike('u2', 'T', 'A', true, write, { track: { uid: 'u2' } });
		expect(pipe.jobs[0].state).toBe('offline-queued');
		expect(write).not.toHaveBeenCalled();
		pipe.setOnline(true);
		await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
	});
	it('download mirror dedupes same track', () => {
		pipe.mirrorDownload('u3', 'T', 'A');
		pipe.mirrorDownload('u3', 'T', 'A');
		expect(pipe.jobs.filter((j) => j.lane === 'download')).toHaveLength(1);
	});
	it('etc lane is serial FIFO', async () => {
		const order: string[] = [];
		const slow = pipe.enqueue('playlist', 'k1', 'one', async () => { await new Promise((r) => setTimeout(r, 20)); order.push('one'); });
		const fast = pipe.enqueue('playlist', 'k2', 'two', async () => { order.push('two'); });
		await Promise.all([slow, fast]);
		expect(order).toEqual(['one', 'two']);
	});
	it('pipeline state is store-level (survives route change by construction)', () => {
		pipe.beginPlay('x', 'X');
		expect(pipe.visible).toBe(true);
		expect(pipe.headline?.title).toBe('X');
	});
});
