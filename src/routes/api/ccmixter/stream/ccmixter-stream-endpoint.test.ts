import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/ccmixter/stream (quick-261101-ccm) — coverage burn 2026-12-21. Numeric id in; only an
// https ccmixter.org/content/*.mp3 location is fetched, with the Referer the host enforces.
// Upstream is stubbed; the route memoizes per id, so each test uses its own.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const nextId = () => String(++n);
const MEDIA = 'https://ccmixter.org/content/u/a.mp3';

function call(id: string, headers: Record<string, string> = {}) {
	const url = new URL('https://openmusic.lol/api/ccmixter/stream');
	url.searchParams.set('id', id);
	const request = new Request(url, { headers: { origin: 'https://openmusic.lol', ...headers } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request } as any) as Promise<Response>;
}

function stub(media: Array<() => Response>, location: (lookup: number) => string = () => MEDIA) {
	const fetched: Array<{ url: string; headers: Headers }> = [];
	let lookups = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			if (u.startsWith('https://ccmixter.org/api/query?f=xspf&ids='))
				return new Response(`<track><location>${location(++lookups)}</location></track>`);
			fetched.push({ url: u, headers: new Headers(init?.headers) });
			const next = media.shift();
			if (!next) throw new Error('unexpected media fetch ' + u);
			return next();
		})
	);
	return { fetched, lookups: () => lookups };
}

describe('GET /api/ccmixter/stream', () => {
	it.each(['', 'abc', '12345678901', '1&ids=2'])('bad id %j → 400, no fetch', async (id) => {
		stub([]);
		expect((await call(id)).status).toBe(400);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['https://evil.example/content/a.mp3', 'http://ccmixter.org/content/a.mp3', 'https://ccmixter.org/admin'])(
		'location %s is refused → 503, never fetched',
		async (loc) => {
			const s = stub([], () => loc);
			expect((await call(nextId())).status).toBe(503);
			expect(s.fetched).toHaveLength(0);
		}
	);

	it('sends the ccmixter Referer + Range and relays the 206', async () => {
		const s = stub([
			() => new Response('ab', { status: 206, headers: { 'content-range': 'bytes 0-1/5', 'content-length': '2' } })
		]);
		const res = await call(nextId(), { range: 'bytes=0-1' });
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('ab');
		expect(res.headers.get('content-range')).toBe('bytes 0-1/5');
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(s.fetched[0].headers.get('referer')).toBe('https://ccmixter.org/');
		expect(s.fetched[0].headers.get('range')).toBe('bytes=0-1');
	});

	it('memoizes the lookup; a 403 forces exactly one fresh one', async () => {
		const s = stub(
			[() => new Response('a'), () => new Response('', { status: 403 }), () => new Response('b')],
			(l) => `https://ccmixter.org/content/u/${l}.mp3`
		);
		const id = nextId();
		await call(id);
		expect(s.lookups()).toBe(1);
		const res = await call(id);
		expect(await res.text()).toBe('b');
		expect(s.lookups()).toBe(2);
		expect(s.fetched.map((f) => f.url.at(-5))).toEqual(['1', '1', '2']);
	});

	it.each([404, 500])('media %i → 503 (never 502/504)', async (status) => {
		stub([() => new Response('', { status })]);
		expect((await call(nextId())).status).toBe(503);
	});
});
