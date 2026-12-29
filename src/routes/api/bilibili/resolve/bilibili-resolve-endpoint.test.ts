import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/bilibili/resolve (quick-261020-bili) — coverage burn 2026-12-21. Best-bandwidth pick, and
// a miss must never be edge-cached (it would hide a playable song for 10 minutes).

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const BVID = 'BV1xx411c7mD';
function call(bvid: string) {
	const url = new URL('https://openmusic.lol/api/bilibili/resolve');
	url.searchParams.set('bvid', bvid);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url) } as any) as Promise<Response>;
}
function stubCache() {
	const store = new Map<string, Response>();
	const cache = {
		match: vi.fn(async (r: Request) => store.get(r.url)?.clone()),
		put: vi.fn(async (r: Request, res: Response) => void store.set(r.url, res))
	};
	vi.stubGlobal('caches', { default: cache });
	return cache;
}
function stubUpstream(audio: unknown[]) {
	const fn = vi.fn(async (input: RequestInfo | URL) =>
		String(input).includes('/pagelist')
			? Response.json({ code: 0, data: [{ cid: 7 }] })
			: Response.json({ code: 0, data: { dash: { audio } } })
	);
	vi.stubGlobal('fetch', fn);
	return fn;
}

describe('GET /api/bilibili/resolve', () => {
	it('malformed bvid → { url: null }, no upstream call', async () => {
		const f = stubUpstream([]);
		expect(await (await call('BV1')).json()).toEqual({ url: null });
		expect(f).not.toHaveBeenCalled();
	});

	it('picks the highest bandwidth, then serves the repeat from the edge cache', async () => {
		stubCache();
		const f = stubUpstream([
			{ baseUrl: 'https://a.bilivideo.com/lo', bandwidth: 64 },
			{ base_url: 'https://a.bilivideo.com/hi', bandwidth: 192 },
			{ bandwidth: 999 }
		]);
		const want = { cid: 7, url: 'https://a.bilivideo.com/hi', bandwidth: 192 };
		const first = await call(BVID);
		expect(await first.json()).toEqual(want);
		expect(first.headers.get('cache-control')).toBe('public, max-age=600');
		const calls = f.mock.calls.length;
		expect(await (await call(BVID)).json()).toEqual(want);
		expect(f).toHaveBeenCalledTimes(calls);
	});

	it('no audio track, or a network failure → { url: null }, never cached', async () => {
		const cache = stubCache();
		stubUpstream([]);
		const miss = await call(BVID);
		expect(await miss.json()).toEqual({ url: null });
		expect(miss.headers.get('cache-control')).toBeNull();
		vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))));
		expect(await (await call(BVID)).json()).toEqual({ url: null });
		expect(cache.put).not.toHaveBeenCalled();
	});
});
