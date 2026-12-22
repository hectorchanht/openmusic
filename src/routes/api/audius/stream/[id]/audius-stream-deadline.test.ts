// coverage-261221 — /api/audius/stream must keep piping after its header deadline has passed.
// (The rest of the relay contract is pinned by stream-relays.test.ts, coverage-burn-1221.)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

afterEach(() => vi.unstubAllGlobals());

describe('/api/audius/stream/[id] — body deadline', () => {
	// KNOWN BUG (coverage-261221, reported not fixed). The route passes AbortSignal.timeout(15000)
	// to a STREAMED media fetch. That signal cannot be disarmed once headers arrive, so it also cuts
	// the body at 15 s — the defect http.ts fetchWithHeadDeadline was written to remove for netease
	// (quick-260930-x3q). `it.fails` turns red once fixed: change it to a plain `it` then.
	it.fails('the header deadline must not cut a body that is still streaming', async () => {
		vi.useFakeTimers();
		// AbortSignal.timeout is native (not faked by vi) — same semantics over a fakeable timer.
		const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
			const c = new AbortController();
			setTimeout(() => c.abort(new DOMException('timeout', 'TimeoutError')), ms);
			return c.signal;
		});
		try {
			vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => {
				const body = new ReadableStream({
					start(ctl) {
						// Real fetch errors the response body when its signal aborts.
						init.signal?.addEventListener('abort', () => ctl.error(init.signal?.reason));
						setTimeout(() => {
							if (init.signal?.aborted) return;
							ctl.enqueue(new TextEncoder().encode('TAIL'));
							ctl.close();
						}, 20_000);
					}
				});
				return new Response(body, { status: 200 });
			}));
			const url = new URL('https://openmusic.lol/api/audius/stream/D7KyD');
			const res = await GET({ url, params: { id: 'D7KyD' }, request: new Request(url) } as never);
			const text = res.text().catch(() => 'CUT');
			await vi.advanceTimersByTimeAsync(20_000);
			expect(await text).toBe('TAIL');
		} finally {
			spy.mockRestore();
			vi.useRealTimers();
		}
	});
});
