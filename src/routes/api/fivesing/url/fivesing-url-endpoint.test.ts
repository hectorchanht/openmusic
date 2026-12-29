import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/fivesing/url (quick-260607-hvu) — coverage burn 2026-12-21. songtype is identity-critical
// (fc/bz/yc are separate id namespaces), and the answer is expiring so it must not be cached.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const EMPTY = { code: 0, data: {} };
function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/fivesing/url');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url) } as any) as Promise<Response>;
}

describe('GET /api/fivesing/url', () => {
	it.each([
		[{ songid: '1', songtype: 'zz' }],
		[{ songid: '1', songtype: 'FC' }],
		[{ songid: ' ', songtype: 'fc' }]
	])('refuses %j without an upstream call', async (p) => {
		const f = vi.fn();
		vi.stubGlobal('fetch', f);
		expect(await (await call(p)).json()).toEqual(EMPTY);
		expect(f).not.toHaveBeenCalled();
	});

	it.each(['fc', 'bz', 'yc'])('%s passes id + type through and relays the body uncached', async (songtype) => {
		const body = { code: 200, data: { squrl: 'http://x/a.mp3' } };
		const f = vi.fn(async (_u: RequestInfo | URL) => Response.json(body));
		vi.stubGlobal('fetch', f);
		const res = await call({ songid: '1&songtype=zz', songtype });
		const u = new URL(String(f.mock.calls[0][0]));
		expect(u.searchParams.getAll('songtype')).toEqual([songtype]);
		expect(u.searchParams.get('songid')).toBe('1&songtype=zz');
		expect(await res.json()).toEqual(body);
		expect(res.headers.get('cache-control')).toBeNull();
	});

	it('an HTML block page → the empty envelope, not a 500', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>')));
		const res = await call({ songid: '1', songtype: 'fc' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(EMPTY);
	});
});
