import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { GET as RESOLVE } from '../resolve/+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/bandcamp/stream + /resolve (43) — coverage burn 2026-12-21. The stream pipe is the
// SSRF-sensitive seam: numeric id in, only an https *.bcbits.com redirect target is ever fetched.
// Upstream is stubbed; the route memoizes per id, so each test uses its own.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const nextId = () => `55-${++n}`;
const REDIRECT = 'https://bandcamp.com/stream_redirect?x=1';
const MEDIA = 'https://t4.bcbits.com/stream/a';

function call(handler: typeof GET | typeof RESOLVE, id: string, headers: Record<string, string> = {}) {
	const url = new URL('https://openmusic.lol/api/bandcamp/x');
	url.searchParams.set('id', id);
	const request = new Request(url, { headers: { origin: 'https://openmusic.lol', ...headers } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return (handler as any)({ url, request }) as Promise<Response>;
}

function stub(media: Array<() => Response>, location: (hop: number) => string = () => MEDIA) {
	const fetched: Array<{ url: string; headers: Headers }> = [];
	let hops = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			if (u.startsWith('https://bandcamp.com/api/mobile/24/tralbum_details'))
				return Response.json({ tracks: [{ duration: 12.5, streaming_url: { 'mp3-128': REDIRECT } }] });
			if (u === REDIRECT) {
				expect(init?.redirect).toBe('manual');
				return new Response(null, { status: 302, headers: { location: location(++hops) } });
			}
			fetched.push({ url: u, headers: new Headers(init?.headers) });
			const next = media.shift();
			if (!next) throw new Error('unexpected media fetch ' + u);
			return next();
		})
	);
	return { fetched, hops: () => hops };
}

describe('GET /api/bandcamp/stream', () => {
	it.each(['', '55', '55-abc', 'https://evil.example/', '55-1-2'])('bad id %j → 400, no fetch', async (id) => {
		stub([]);
		expect((await call(GET, id)).status).toBe(400);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['https://evil.example/a', 'http://t4.bcbits.com/a', 'https://bcbits.com.evil.example/a'])(
		'redirect target %s is refused → 503, never fetched',
		async (loc) => {
			const s = stub([], () => loc);
			expect((await call(GET, nextId())).status).toBe(503);
			expect(s.fetched).toHaveLength(0);
		}
	);

	it('relays Range → 206 with only media headers', async () => {
		const s = stub([
			() =>
				new Response('ab', {
					status: 206,
					headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-1/5', 'x-leak': '1' }
				})
		]);
		const res = await call(GET, nextId(), { range: 'bytes=0-1' });
		expect(res.status).toBe(206);
		expect(await res.text()).toBe('ab');
		expect(res.headers.get('content-range')).toBe('bytes 0-1/5');
		expect(res.headers.get('x-leak')).toBeNull();
		expect(s.fetched[0].headers.get('range')).toBe('bytes=0-1');
	});

	it.each([403, 410])('media %i → drops the memo and re-resolves exactly once', async (status) => {
		const s = stub([() => new Response('', { status }), () => new Response('ok')], (h) => `${MEDIA}${h}`);
		const res = await call(GET, nextId());
		expect(res.status).toBe(200);
		expect(s.fetched.map((f) => f.url)).toEqual([`${MEDIA}1`, `${MEDIA}2`]);
	});

	it('still refused after the re-resolve → 503, no third attempt', async () => {
		const s = stub([() => new Response('', { status: 403 }), () => new Response('', { status: 403 })]);
		expect((await call(GET, nextId())).status).toBe(503);
		expect(s.fetched).toHaveLength(2);
	});

	it('a second call within the hour reuses the resolved URL', async () => {
		const s = stub([() => new Response('a'), () => new Response('b')]);
		const id = nextId();
		await call(GET, id);
		await call(GET, id);
		expect(s.hops()).toBe(1);
	});
});

describe('GET /api/bandcamp/resolve', () => {
	it('good id → { url, duration }, no-store (the URL is signed)', async () => {
		stub([]);
		const res = await call(RESOLVE, nextId());
		expect(await res.json()).toEqual({ url: MEDIA, duration: 12.5 });
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it('bad id → 400; off-host redirect → 503 without leaking the target', async () => {
		stub([], () => 'https://evil.example/a');
		expect((await call(RESOLVE, 'nope')).status).toBe(400);
		const res = await call(RESOLVE, nextId());
		expect(res.status).toBe(503);
		expect(await res.text()).not.toContain('evil.example');
	});
});
