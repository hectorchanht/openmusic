import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/bilibili/stream (quick-261020-bili) — coverage burn 2026-12-21. Guards: bvid-only input,
// CDN host allow-list, injected Referer, Range passthrough, memo, ONE re-resolve on a CDN 403.
// Upstream is stubbed; no live network. The route memoizes per bvid, so each test uses its own.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const nextBvid = () => `BV${String(++n).padStart(10, '0')}`;

function call(bvid: string, headers: Record<string, string> = {}) {
	const url = new URL('https://openmusic.lol/api/bilibili/stream');
	url.searchParams.set('bvid', bvid);
	const request = new Request(url, { headers: { origin: 'https://openmusic.lol', ...headers } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request } as any) as Promise<Response>;
}

const CDN = 'https://upos-sz-mirror.bilivideo.com/a.m4s';

/** `cdn` answers each media fetch in turn; `cdnUrl` is what the resolver hands out. */
function stub(cdn: Array<() => Response>, cdnUrl: (resolveNo: number) => string = () => CDN) {
	const media: Array<{ url: string; headers: Headers }> = [];
	let resolves = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			if (u.includes('/x/player/pagelist')) return Response.json({ code: 0, data: [{ cid: 7 }] });
			if (u.includes('/x/player/playurl')) {
				const url = cdnUrl(++resolves);
				return Response.json({ code: 0, data: { dash: { audio: [{ id: 1, baseUrl: url, bandwidth: 9 }] } } });
			}
			media.push({ url: u, headers: new Headers(init?.headers) });
			const next = cdn.shift();
			if (!next) throw new Error('unexpected media fetch ' + u);
			return next();
		})
	);
	return { media, resolves: () => resolves };
}

describe('GET /api/bilibili/stream', () => {
	it.each(['', 'BV123', 'https://evil.example/a', 'BV00000000001'])('bad bvid %j → 400, no fetch', async (b) => {
		stub([]);
		expect((await call(b)).status).toBe(400);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['https://evil.example/a.m4s', 'https://bilivideo.com.evil.example/a', 'https://evilbilivideo.com/a'])(
		'a resolved host off the allow-list (%s) is never fetched',
		async (u) => {
			const s = stub([], () => u);
			const res = await call(nextBvid());
			expect(res.ok).toBe(false);
			expect(s.media).toHaveLength(0);
		}
	);

	it('sends the bilibili Referer + caller Range and relays a 206 with its range headers', async () => {
		const s = stub([
			() =>
				new Response('abc', {
					status: 206,
					headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-2/9', 'set-cookie': 'x=1' }
				})
		]);
		const res = await call(nextBvid(), { range: 'bytes=0-2' });
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('abc');
		expect(res.headers.get('content-range')).toBe('bytes 0-2/9');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('set-cookie')).toBeNull();
		expect(res.headers.get('access-control-allow-origin')).toBe('https://openmusic.lol');
		expect(s.media[0].headers.get('referer')).toBe('https://www.bilibili.com/');
		expect(s.media[0].headers.get('range')).toBe('bytes=0-2');
	});

	it('a seek reuses the memoized resolve', async () => {
		const s = stub([() => new Response('a'), () => new Response('b')]);
		const b = nextBvid();
		await call(b);
		await call(b);
		expect(s.resolves()).toBe(1);
		expect(s.media).toHaveLength(2);
	});

	it('CDN 403 → one fresh resolve, then plays the new URL', async () => {
		const s = stub([() => new Response('', { status: 403 }), () => new Response('ok')], (i) => `${CDN}?sig=${i}`);
		const res = await call(nextBvid());
		expect(res.status).toBe(200);
		expect(s.media.map((m) => m.url)).toEqual([`${CDN}?sig=1`, `${CDN}?sig=2`]);
	});

	it('a second 403 gives up instead of looping', async () => {
		const s = stub([() => new Response('', { status: 403 }), () => new Response('', { status: 403 })]);
		expect((await call(nextBvid())).ok).toBe(false);
		expect(s.media).toHaveLength(2);
	});

	// KNOWN BUG (reported by coverage burn 2026-12-21, not fixed here): this route answers 502, but
	// Cloudflare's edge replaces 502/504 bodies AND headers (CORS included) — every sibling stream
	// route answers 503 for that reason. When the route is fixed, this flips: change to plain `it`.
	it.fails('failures use 503, never 502', async () => {
		stub([() => new Response('', { status: 404 })]);
		expect((await call(nextBvid())).status).toBe(503);
	});
});
