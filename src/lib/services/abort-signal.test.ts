import { describe, it, expect, afterEach } from 'vitest';
import { combinedSignal } from './abort-signal';

// coverage-burn-261207 — combinedSignal is a shared primitive (CLAUDE.md "Shared Primitives") that
// every enrichment fetch threads through; its `AbortSignal.any` fallback is the load-bearing part
// (an un-deadlined fetch strands the resolve path). It had no direct test.

const waitAbort = (s: AbortSignal, ms: number) =>
	new Promise<boolean>((resolve) => {
		if (s.aborted) return resolve(true);
		const t = setTimeout(() => resolve(false), ms);
		s.addEventListener('abort', () => {
			clearTimeout(t);
			resolve(true);
		});
	});

const realAny = (AbortSignal as { any?: unknown }).any;
afterEach(() => {
	(AbortSignal as { any?: unknown }).any = realAny;
});

describe('combinedSignal', () => {
	it('with no caller signal, aborts on the timeout alone', async () => {
		const s = combinedSignal(20);
		expect(s.aborted).toBe(false);
		expect(await waitAbort(s, 1000)).toBe(true);
	});

	it('aborts as soon as the CALLER aborts, well before the timeout', async () => {
		const ac = new AbortController();
		const s = combinedSignal(60_000, ac.signal);
		expect(s.aborted).toBe(false);
		ac.abort();
		expect(await waitAbort(s, 100)).toBe(true);
	});

	it('still honours the timeout when a caller signal is given but never aborts', async () => {
		const ac = new AbortController();
		const s = combinedSignal(20, ac.signal);
		expect(await waitAbort(s, 1000)).toBe(true);
		expect(ac.signal.aborted).toBe(false); // never aborts the caller's own signal
	});

	it('an already-aborted caller yields an already-aborted signal', () => {
		const ac = new AbortController();
		ac.abort();
		expect(combinedSignal(60_000, ac.signal).aborted).toBe(true);
	});

	it('without AbortSignal.any, falls back to the TIMEOUT (keeps a deadline over cancellability)', async () => {
		(AbortSignal as { any?: unknown }).any = undefined;
		const ac = new AbortController();
		const s = combinedSignal(20, ac.signal);
		ac.abort();
		// The caller's abort is NOT propagated in the fallback…
		expect(s.aborted).toBe(false);
		// …but the deadline still fires.
		expect(await waitAbort(s, 1000)).toBe(true);
	});
});
