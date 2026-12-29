import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './[id]/+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/audius/stream/[id] (quick-260616-0zn) — coverage burn 2026-12-21. The route must pipe the
// audio body (never hand out the signed redirect target), keep Range/206 intact for seeking, and
// keep the id inside its fixed template. Upstream is stubbed; no live network.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

function call(id: string, headers: Record<string, string> = {}) {
	const request = new Request('https://openmusic.lol/api/audius/stream/x', {
		headers: { origin: 'https://openmusic.lol', ...headers }
	});
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ params: { id }, request } as any) as Promise<Response>;
}
function stub(answer: () => Response) {
	const fn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer());
	vi.stubGlobal('fetch', fn);
	return fn;
}

describe('GET /api/audius/stream/[id]', () => {
	it('blank id → 400, no fetch', async () => {
		const f = stub(() => new Response('x'));
		expect((await call('  ')).status).toBe(400);
		expect(f).not.toHaveBeenCalled();
	});

	it('a hostile id stays encoded inside the api.audius.co template', async () => {
		const f = stub(() => new Response('x'));
		await call('../../evil?u=http://evil.example#');
		const u = new URL(String(f.mock.calls[0][0]));
		expect(u.host).toBe('api.audius.co');
		expect(u.pathname).toBe(`/v1/tracks/${encodeURIComponent('../../evil?u=http://evil.example#')}/stream`);
		expect([...u.searchParams.keys()]).toEqual(['app_name']);
	});

	it('follows the redirect, forwards Range and relays the 206 body + range headers', async () => {
		const f = stub(
			() =>
				new Response('ab', {
					status: 206,
					headers: { 'content-range': 'bytes 0-1/5', 'accept-ranges': 'bytes', 'content-length': '2', 'x-goog-hash': 'h' }
				})
		);
		const res = await call('D7KyD', { range: 'bytes=0-1' });
		expect(f.mock.calls[0][1]?.redirect).toBe('follow');
		expect(new Headers(f.mock.calls[0][1]?.headers).get('range')).toBe('bytes=0-1');
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('ab');
		expect(res.headers.get('content-range')).toBe('bytes 0-1/5');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('content-length')).toBe('2');
		expect(res.headers.get('x-goog-hash')).toBeNull();
	});

	it('no client Range → none invented upstream', async () => {
		const f = stub(() => new Response('x'));
		await call('D7KyD');
		expect(new Headers(f.mock.calls[0][1]?.headers).has('range')).toBe(false);
	});

	it('network failure → 503 with CORS after one retry', async () => {
		const f = stub(() => {
			throw new Error('down');
		});
		const res = await call('D7KyD');
		expect(res.status).toBe(503);
		expect(res.headers.get('access-control-allow-origin')).toBe('https://openmusic.lol');
		expect(f).toHaveBeenCalledTimes(2);
	});

	// KNOWN BUG (reported by coverage burn 2026-12-21, not fixed here): the route's own comment says
	// 502/504 must never leave it (Cloudflare's edge replaces body + headers), but only the throw path
	// maps to 503 — a persistent upstream 502/504 is relayed verbatim. When fixed: plain `it.each`.
	it.fails.each([502, 504])('persistent upstream %i is answered as 503', async (status) => {
		stub(() => new Response('bad', { status }));
		expect((await call('D7KyD')).status).toBe(503);
	});
});
