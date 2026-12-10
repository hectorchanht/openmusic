import { describe, expect, it } from 'vitest';
import { createLedger } from './ledger';
import {
	backoffMs,
	createConductor,
	monitorVisible,
	type AttemptResult,
	type Executor,
	type Rung,
	type Timers
} from './conductor';

// ---- harness ---------------------------------------------------------------------------------
type Req = { id: string; own: string; donors?: string[] };

function deferred<T>() {
	let resolve!: (v: T) => void;
	const p = new Promise<T>((r) => (resolve = r));
	return { p, resolve };
}

/** Manual timers so backoff is driven explicitly. */
function manualTimers() {
	const pending = new Map<number, () => void>();
	let n = 0;
	const t: Timers & { flush(): void; count(): number } = {
		set(fn) {
			pending.set(++n, fn);
			return n;
		},
		clear(h) {
			pending.delete(h as number);
		},
		flush() {
			const fns = [...pending.values()];
			pending.clear();
			fns.forEach((f) => f());
		},
		count: () => pending.size
	};
	return t;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function harness(opts: { script?: (req: Req, rung: Rung) => AttemptResult | Promise<AttemptResult>; manual?: boolean } = {}) {
	const ledger = createLedger({ random: () => 0 });
	const calls: { id: string; provider: string; signal: AbortSignal; progress: (f: number) => void; done: (r: AttemptResult) => void }[] = [];
	const executor: Executor<Req, null> = {
		ownRung: (req) => ({ provider: req.own, version: '320k', ref: null }),
		expand: async (req) => (req.donors ?? []).map((p) => ({ provider: p, version: '320k', ref: null })),
		attempt: (req, rung, ctx) => {
			if (opts.script) return Promise.resolve(opts.script(req, rung));
			const d = deferred<AttemptResult>();
			calls.push({ id: req.id, provider: rung.provider, signal: ctx.signal, progress: ctx.onProgress, done: d.resolve });
			ctx.signal.addEventListener('abort', () => d.resolve('failed'));
			return d.p;
		}
	};
	const timers = manualTimers();
	let changes = 0;
	const c = createConductor<Req, null>({ ledger, executor, random: () => 0, timers, onChange: () => changes++ });
	return { c, ledger, calls, timers, changes: () => changes };
}

// ---- tests -------------------------------------------------------------------------------------

describe('conductor: set tempo + spreading (addendum 1)', () => {
	it('a burst of 10 taps on one source runs ≤3 at once and spreads across ≥2 sources', async () => {
		const { c, calls } = harness();
		for (let i = 0; i < 10; i++) c.enqueue(`s${i}`, { id: `s${i}`, own: 'qq', donors: ['kuwo', 'netease'] }, { title: `t${i}`, artist: 'Billy Choi' });
		await tick();
		await tick();
		expect(calls.length).toBeLessThanOrEqual(3);
		expect(c.__activeCount()).toBe(calls.length);
		expect(new Set(calls.map((x) => x.provider)).size).toBeGreaterThanOrEqual(2);
		// per-provider download allowance is cap − reserve = 1
		const per = new Map<string, number>();
		for (const x of calls) per.set(x.provider, (per.get(x.provider) ?? 0) + 1);
		for (const n of per.values()) expect(n).toBeLessThanOrEqual(1);
	});

	it('records the assigned provider + version on the job', async () => {
		const { c } = harness();
		const { job } = c.enqueue('a', { id: 'a', own: 'kuwo' }, { title: 'x', artist: 'y' });
		expect(c.byKey('a')!.provider).toBe('kuwo');
		expect(c.byKey('a')!.version).toBe('320k');
		expect(c.byKey('a')!.state).toBe('downloading');
		expect(job.id).toBe(1);
	});

	it('user taps run before bulk jobs', async () => {
		const { c, calls } = harness();
		for (let i = 0; i < 3; i++) c.enqueue(`b${i}`, { id: `b${i}`, own: `p${i}` }, { title: '', artist: '', priority: 'bulk' });
		c.enqueue('bulk-late', { id: 'bulk-late', own: 'q1' }, { title: '', artist: '', priority: 'bulk' });
		c.enqueue('tap', { id: 'tap', own: 'q2' }, { title: '', artist: '' });
		calls[0].done('saved');
		await tick();
		await tick();
		expect(calls[3].id).toBe('tap');
	});
});

describe('conductor: no duplicate work', () => {
	it('a second enqueue of the same song returns the same job and promise', () => {
		const { c, calls } = harness();
		const a = c.enqueue('k', { id: 'k', own: 'kuwo' }, { title: '', artist: '' });
		const b = c.enqueue('k', { id: 'k', own: 'kuwo' }, { title: '', artist: '' });
		expect(b.job.id).toBe(a.job.id);
		expect(b.promise).toBe(a.promise);
		expect(calls.length).toBe(1);
		expect(c.jobs().length).toBe(1);
	});
});

describe('conductor: failover ladder (addendum 1 + 6 #5 #6)', () => {
	it('a failed rung retries on the next source after jittered backoff; done once a donor saves', async () => {
		const { c, timers } = harness({ script: (_r, rung) => (rung.provider === 'qq' ? 'failed' : 'saved'), manual: true });
		const { promise } = c.enqueue('s', { id: 's', own: 'qq', donors: ['kuwo'] }, { title: '', artist: '' });
		await tick();
		await tick();
		expect(c.byKey('s')!.state).toBe('retrying');
		timers.flush();
		await tick();
		await tick();
		expect(await promise).toBe('saved');
		const j = c.byKey('s')!;
		expect(j.state).toBe('done');
		expect(j.provider).toBe('kuwo');
		expect(j.attempts).toBe(2);
	});

	it('NO row ends failed while an untried candidate remains — failed only after every rung', async () => {
		const tried: string[] = [];
		const { c, timers } = harness({
			script: (_r, rung) => {
				tried.push(rung.provider);
				return 'failed';
			}
		});
		const { promise } = c.enqueue('s', { id: 's', own: 'qq', donors: ['kuwo', 'netease', 'joox'] }, { title: '', artist: '' });
		for (let i = 0; i < 8; i++) {
			await tick();
			timers.flush();
		}
		expect(await promise).toBe('failed');
		expect(new Set(tried)).toEqual(new Set(['qq', 'kuwo', 'netease', 'joox']));
	});

	it("'no-audio' everywhere ends with reason no-audio", async () => {
		const { c, timers } = harness({ script: () => 'no-audio' });
		const { promise } = c.enqueue('s', { id: 's', own: 'qq', donors: ['kuwo'] }, { title: '', artist: '' });
		for (let i = 0; i < 6; i++) {
			await tick();
			timers.flush();
		}
		expect(await promise).toBe('no-audio');
	});

	it('backoff is full jitter, capped at 30 s', () => {
		expect(backoffMs(1, () => 0.999)).toBeLessThan(2000);
		expect(backoffMs(10, () => 0.999)).toBeLessThan(30_000);
		expect(backoffMs(10, () => 0)).toBe(0);
	});

	it('a breaker-open provider is skipped while a healthy candidate exists', async () => {
		const { c, ledger, calls } = harness();
		for (let i = 0; i < 3; i++) ledger.record('qq', { ok: false });
		c.enqueue('s', { id: 's', own: 'qq', donors: ['kuwo'] }, { title: '', artist: '' });
		await tick();
		await tick();
		expect(calls.map((x) => x.provider)).toEqual(['kuwo']);
	});
});

describe('conductor: cancel', () => {
	it('cancelling mid-way aborts the attempt, shows cancelled, frees the slot', async () => {
		const { c, calls, ledger } = harness();
		const { job, promise } = c.enqueue('s', { id: 's', own: 'kuwo' }, { title: '', artist: '' });
		calls[0].progress(0.4);
		expect(c.byKey('s')!.progress).toBe(0.4);
		c.cancel(job.id);
		expect(calls[0].signal.aborted).toBe(true);
		expect(await promise).toBe('cancelled');
		await tick();
		expect(c.byKey('s')!.state).toBe('cancelled');
		expect(ledger.activeOn('kuwo')).toBe(0);
		expect(c.__activeCount()).toBe(0);
	});

	it('a cancel does not count against the provider health', async () => {
		const { c, ledger } = harness();
		for (let i = 0; i < 3; i++) {
			const { job, promise } = c.enqueue(`s${i}`, { id: `s${i}`, own: 'kuwo' }, { title: '', artist: '' });
			c.cancel(job.id);
			await promise;
			await tick();
		}
		expect(ledger.isOpen('kuwo')).toBe(false);
	});
});

describe('conductor: progress is coalesced (2026-11-23: UI must not be dragged by downloads)', () => {
	it('emits at most one change per whole percent, however many chunks arrive', () => {
		const { c, calls, changes } = harness();
		c.enqueue('s', { id: 's', own: 'kuwo' }, { title: '', artist: '' });
		const before = changes();
		for (let i = 0; i < 1000; i++) calls[0].progress(i / 100_000); // 1000 chunks inside 1 %
		expect(changes() - before).toBeLessThanOrEqual(1);
	});
});

describe('clearFinished + monitor visibility rule (item step 2)', () => {
	it('idle = hidden; active = visible; a listed failure keeps it visible until cleared', async () => {
		expect(monitorVisible([])).toBe(false);
		expect(monitorVisible([{ state: 'done' }, { state: 'cancelled' }])).toBe(false);
		expect(monitorVisible([{ state: 'queued' }])).toBe(true);
		expect(monitorVisible([{ state: 'retrying' }])).toBe(true);
		expect(monitorVisible([{ state: 'done' }, { state: 'failed' }])).toBe(true);

		const { c, timers } = harness({ script: () => 'failed' });
		const { promise } = c.enqueue('s', { id: 's', own: 'qq' }, { title: '', artist: '' });
		for (let i = 0; i < 4; i++) {
			await tick();
			timers.flush();
		}
		await promise;
		expect(monitorVisible(c.jobs())).toBe(true);
		c.clearFinished();
		expect(c.jobs()).toEqual([]);
		expect(monitorVisible(c.jobs())).toBe(false);
	});

	it('a new tap on a failed song starts a fresh job', async () => {
		const { c, timers } = harness({ script: () => 'failed' });
		const a = c.enqueue('s', { id: 's', own: 'qq' }, { title: '', artist: '' });
		for (let i = 0; i < 4; i++) {
			await tick();
			timers.flush();
		}
		await a.promise;
		const b = c.enqueue('s', { id: 's', own: 'qq' }, { title: '', artist: '' });
		expect(b.job.id).not.toBe(a.job.id);
	});
});

describe('conductor: every terminal transition notifies (regression: pump-path failure was silent)', () => {
	it('the last onChange a listener sees after a ladder-exhaust failure already shows failed', async () => {
		const ledger = createLedger({ random: () => 0 });
		const seen: string[] = [];
		const timers = manualTimers();
		const c = createConductor<Req, null>({
			ledger,
			timers,
			random: () => 0,
			executor: {
				ownRung: (req) => ({ provider: req.own, version: null, ref: null }),
				expand: async () => [],
				attempt: async () => 'failed'
			},
			onChange: () => seen.push(c.byKey('s')?.state ?? 'none')
		});
		const { promise } = c.enqueue('s', { id: 's', own: 'qq' }, { title: '', artist: '' });
		for (let i = 0; i < 4; i++) {
			await tick();
			timers.flush();
		}
		expect(await promise).toBe('failed');
		expect(seen[seen.length - 1]).toBe('failed');
	});
});

describe('conductor: review 2026-12-10 regressions', () => {
	it('a DONE job never shadows a new request for the same song (file may be gone since)', async () => {
		const { c } = harness({ script: () => 'saved' });
		const first = c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' });
		expect(await first.promise).toBe('saved');
		const again = c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' });
		expect(again.job.id).not.toBe(first.job.id);
		expect(await again.promise).toBe('saved');
	});

	it('force replaces an in-flight job (explicit "Download from…" pick); no force joins it', async () => {
		const { c, calls } = harness();
		const a = c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' });
		await tick();
		expect(c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' }).job.id).toBe(a.job.id);
		const b = c.enqueue('k', { id: 'k', own: 'kuwo' }, { title: 't', artist: 'a', force: true });
		expect(b.job.id).not.toBe(a.job.id);
		expect(await a.promise).toBe('cancelled');
		expect(calls[0].signal.aborted).toBe(true);
		await tick();
		expect(calls.some((x) => x.provider === 'kuwo')).toBe(true);
	});

	it('a job blocked by a PLAY slot is dispatched by the wake tick once the play ends (no event needed)', async () => {
		const { c, ledger, calls, timers } = harness();
		const play = ledger.acquire('qq', 'playback');
		c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' });
		await tick();
		await tick();
		expect(calls.length).toBe(0); // the reserve is held by the play
		play.release({ ok: true });
		timers.flush(); // the wake tick (and the expansion cut-off) fire
		await tick();
		expect(calls.map((x) => x.provider)).toContain('qq');
	});

	it('a hung variant lookup is cut off and does not hold an expansion seat forever', async () => {
		const ledger = createLedger({ random: () => 0 });
		const timers = manualTimers();
		const executor: Executor<Req, null> = {
			ownRung: (req) => ({ provider: req.own, version: null, ref: null }),
			expand: () => new Promise<Rung<null>[]>(() => {}), // never answers
			attempt: async () => 'failed'
		};
		const c = createConductor<Req, null>({ ledger, executor, random: () => 0, timers });
		const { promise } = c.enqueue('k', { id: 'k', own: 'qq' }, { title: 't', artist: 'a' });
		for (let i = 0; i < 6; i++) {
			await tick();
			timers.flush();
		}
		expect(await promise).toBe('failed'); // settles instead of retrying forever
	});
});
