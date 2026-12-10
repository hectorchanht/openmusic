import { describe, expect, it } from 'vitest';
import { createLedger, OPEN_BASE_MS, OPEN_MAX_MS } from './ledger';

function clock(start = 1_000_000) {
	let t = start;
	return { now: () => t, advance: (ms: number) => (t += ms) };
}

const fail = { ok: false };
const ok = (latencyMs = 100) => ({ ok: true, latencyMs });

describe('ledger bulkheads + playback reserve (addendum 6 #8)', () => {
	it('downloads get cap − 1 per provider; playback may use the whole cap', () => {
		const L = createLedger();
		expect(L.canAdmit('kuwo', 'download')).toBe(true);
		L.acquire('kuwo', 'download');
		// one download in flight on a cap-2 provider → the reserve slot is playback-only
		expect(L.canAdmit('kuwo', 'download')).toBe(false);
		expect(L.canAdmit('kuwo', 'playback')).toBe(true);
		L.acquire('kuwo', 'playback');
		expect(L.canAdmit('kuwo', 'playback')).toBe(false); // soft cap treated as full
	});

	it('an aged download (≥5 min) may take the reserve slot, but never preempts a play in flight', () => {
		const L = createLedger();
		L.acquire('qq', 'download');
		expect(L.canAdmit('qq', 'download', { aged: true })).toBe(true);
		L.acquire('qq', 'playback');
		expect(L.canAdmit('qq', 'download', { aged: true })).toBe(false);
	});

	it('release is idempotent and frees exactly one slot', () => {
		const L = createLedger();
		const s = L.acquire('kuwo', 'download');
		s.release(ok());
		s.release(ok());
		expect(L.activeOn('kuwo')).toBe(0);
	});
});

describe('dual EWMA (addendum 6 #1)', () => {
	it('errors never feed the latency average — a 1 ms failure does not look fast', () => {
		const L = createLedger();
		L.record('a', ok(800));
		L.record('a', { ok: false, latencyMs: 1 });
		const a = L.snapshot().find((p) => p.provider === 'a')!;
		expect(a.latEwma).toBe(800);
		expect(a.errEwma).toBeGreaterThan(0);
	});

	it('a slow call (> 2× own baseline) counts as a failure and leaves latency untouched', () => {
		const L = createLedger();
		L.record('a', ok(100));
		L.record('a', ok(500));
		const a = L.snapshot()[0];
		expect(a.latEwma).toBe(100);
		expect(a.errEwma).toBeGreaterThan(0);
	});

	it('notFound is content absence: no health change at all', () => {
		const L = createLedger();
		for (let i = 0; i < 5; i++) L.record('a', { ok: false, notFound: true });
		expect(L.snapshot()[0].errEwma).toBe(0);
		expect(L.isOpen('a')).toBe(false);
	});
});

describe('breaker (addendum 6 #4)', () => {
	it('trips on 3 consecutive failures; open wait ≈60 s (±20 % jitter)', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		L.record('kuwo', fail);
		L.record('kuwo', fail);
		expect(L.isOpen('kuwo')).toBe(false);
		L.record('kuwo', fail);
		expect(L.isOpen('kuwo')).toBe(true);
		expect(L.canAdmit('kuwo', 'playback')).toBe(false);
		c.advance(OPEN_BASE_MS - 1);
		expect(L.isOpen('kuwo')).toBe(true);
		c.advance(1);
		expect(L.isOpen('kuwo')).toBe(false); // half-open
	});

	it('trips on ≥50 % of the last 10 even without 3 in a row', () => {
		const L = createLedger({ random: () => 0.5 });
		for (const f of [true, false, true, false, true, false, true]) L.record('a', f ? fail : ok());
		expect(L.isOpen('a')).toBe(true);
	});

	it('half-open admits exactly ONE probe; its failure re-opens with a doubled wait', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 3; i++) L.record('a', fail);
		c.advance(OPEN_BASE_MS);
		expect(L.canAdmit('a', 'playback')).toBe(true);
		const probe = L.acquire('a', 'playback');
		expect(L.canAdmit('a', 'playback')).toBe(false); // one probe only
		probe.release(fail);
		expect(L.isOpen('a')).toBe(true);
		c.advance(OPEN_BASE_MS);
		expect(L.isOpen('a')).toBe(true); // doubled → 120 s
		c.advance(OPEN_BASE_MS);
		expect(L.isOpen('a')).toBe(false);
	});

	it('the open wait caps at 15 minutes', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 3; i++) L.record('a', fail);
		for (let k = 0; k < 10; k++) {
			c.advance(OPEN_MAX_MS);
			L.record('a', fail); // probe fails each time
		}
		const snap = L.snapshot()[0];
		expect(snap.openUntil - c.now()).toBeLessThanOrEqual(OPEN_MAX_MS * 1.2);
	});

	it('probe success → probation (cap 1) until 5 consecutive successes, then closed', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 3; i++) L.record('a', fail);
		c.advance(OPEN_BASE_MS);
		L.acquire('a', 'playback').release(ok());
		expect(L.snapshot()[0].breaker).toBe('probation');
		L.acquire('a', 'playback');
		expect(L.canAdmit('a', 'playback')).toBe(false); // cap 1
		L.__reset();
	});

	it('probation closes after 5 successes', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 3; i++) L.record('a', fail);
		c.advance(OPEN_BASE_MS);
		for (let i = 0; i < 5; i++) L.record('a', ok());
		expect(L.snapshot()[0].breaker).toBe('closed');
	});
});

describe('AIMD soft cap (addendum 6 #7)', () => {
	it('halves on degradation (floor 1) and restores +1 after 10 consecutive successes', () => {
		const L = createLedger({ random: () => 0.5 });
		L.record('a', fail);
		L.record('a', fail); // errEwma 0.36 > 0.25 → halve
		expect(L.snapshot()[0].softCap).toBe(1);
		for (let i = 0; i < 10; i++) L.record('a', ok());
		expect(L.snapshot()[0].softCap).toBe(2);
	});
});

describe('rank: health, load, anti-herd, panic (addendum 6 #2 #3)', () => {
	it('puts a breaker-open provider last and a degraded one behind a healthy one', () => {
		const L = createLedger({ random: () => 0 });
		for (let i = 0; i < 3; i++) L.record('dead', fail);
		L.record('meh', fail);
		const order = L.rank(['dead', 'meh', 'good'], 'download');
		expect(order[0]).toBe('good');
		expect(order[order.length - 1]).toBe('dead');
	});

	it('anti-herd: equally-good candidates are picked at random, not always the first', () => {
		const L1 = createLedger({ random: () => 0.0 });
		const L2 = createLedger({ random: () => 0.99 });
		const a = L1.rank(['x', 'y', 'z'], 'download')[0];
		const b = L2.rank(['x', 'y', 'z'], 'download')[0];
		expect(a).not.toBe(b);
	});

	it('panic: when ALL candidates are open, they are still returned (least-bad first) and admit one call', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 3; i++) L.record('a', fail);
		c.advance(10_000);
		for (let i = 0; i < 3; i++) L.record('b', fail);
		expect(L.rank(['b', 'a'], 'download')).toEqual(['a', 'b']);
		expect(L.canAdmit('a', 'download')).toBe(false);
		expect(L.canAdmit('a', 'download', { panic: true })).toBe(true);
	});

	it('load spreads: a provider already busy ranks behind an idle one', () => {
		const L = createLedger({ random: () => 0 });
		L.acquire('busy', 'download');
		expect(L.rank(['busy', 'idle'], 'download')[0]).toBe('idle');
	});
});

describe('ledger: review 2026-12-10 regressions', () => {
	it('a long DOWNLOAD (big file) is not a slow call: download slots never feed latency', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		for (let i = 0; i < 5; i++) {
			const s = L.acquire('qq', 'playback');
			c.advance(100);
			s.release({ ok: true });
		}
		for (let i = 0; i < 4; i++) {
			const s = L.acquire('qq', 'download');
			c.advance(60_000); // a whole transfer
			s.release({ ok: true });
		}
		expect(L.isOpen('qq')).toBe(false);
	});

	it('a call in flight across a trip neither probes the half-open breaker nor moves it to probation', () => {
		const c = clock();
		const L = createLedger({ now: c.now, random: () => 0.5 });
		const stale = L.acquire('kuwo', 'playback');
		for (let i = 0; i < 3; i++) L.record('kuwo', fail);
		expect(L.isOpen('kuwo')).toBe(true);
		c.advance(OPEN_MAX_MS);
		stale.release({ ok: true });
		expect(L.snapshot().find((x) => x.provider === 'kuwo')?.breaker).toBe('half-open');
	});
});
