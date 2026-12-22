// quick-261020-gdnt: unit tests for the GD音乐台 proxy adapter.
import { describe, it, expect } from 'vitest';
import { gdneteaseProxy } from './gdnetease';

function params(init: Record<string, string>): URLSearchParams {
	return new URLSearchParams(init);
}

describe('gdneteaseProxy.buildUrl', () => {
	it('maps search → gdstudio search with name/count/page', () => {
		const url = gdneteaseProxy.buildUrl('search', params({ id: '周杰伦', limit: '20' }), undefined);
		expect(url).toBe(
			`https://music-api.gdstudio.xyz/api.php?source=netease&types=search&name=${encodeURIComponent('周杰伦')}&count=20&page=1`
		);
	});
	it('maps url → gdstudio url with br passthrough', () => {
		const url = gdneteaseProxy.buildUrl('url', params({ id: '5257138', br: '320' }), undefined);
		expect(url).toBe('https://music-api.gdstudio.xyz/api.php?source=netease&types=url&id=5257138&br=320');
	});
	it('omits br upstream when the caller omits it (lossless path → FLAC)', () => {
		const url = gdneteaseProxy.buildUrl('url', params({ id: '5257138' }), undefined);
		expect(url).not.toContain('br=');
		expect(url).toContain('types=url');
	});
	it('maps lrc → gdstudio lyric', () => {
		const url = gdneteaseProxy.buildUrl('lrc', params({ id: '5257138' }), undefined);
		expect(url).toBe('https://music-api.gdstudio.xyz/api.php?source=netease&types=lyric&id=5257138');
	});
	it('throws on an unsupported path', () => {
		expect(() => gdneteaseProxy.buildUrl('pic', params({}), undefined)).toThrow('unsupported path');
	});
	it('defaults an empty path to search', () => {
		const url = gdneteaseProxy.buildUrl('', params({ id: 'x' }), undefined);
		expect(url).toContain('types=search');
	});
});

// openmusic-gdnetease-cf-edge-429 (2026-12-14): gdstudio's Cloudflare zone answers 429 / error 1015
// to Cloudflare Worker egress (shared IPs, always hot) while the SAME request from a home IP is 200
// (probed 6/6 vs 1/6). Proven upstream-side: the live 429 carried OUR CORS headers, so the worker ran
// and mirrored the upstream status. These tests pin the three edge-side defences at the route seam.
import { afterEach, beforeEach, vi } from 'vitest';
import { GET } from '../../routes/api/[source]/[...path]/+server';
import { THROTTLE_HEADER, upstreamThrottle } from './upstream-throttle';

type GetEvent = Parameters<typeof GET>[0];
function event(path: string, query: string): GetEvent {
	const url = new URL(`https://openmusic.lol/api/gdnetease/${path}?${query}`);
	return {
		params: { source: 'gdnetease', path },
		url,
		platform: undefined,
		request: new Request(url, { headers: { origin: 'https://openmusic.lol' } })
	} as unknown as GetEvent;
}

describe('gdnetease catch-all — upstream 429 (CF error 1015) handling', () => {
	beforeEach(() => upstreamThrottle.reset());
	afterEach(() => {
		vi.unstubAllGlobals();
		upstreamThrottle.reset();
	});

	it('does NOT retry a 429 (retrying a rate limit only digs the hole deeper)', async () => {
		const f = vi.fn(async () => new Response('error code: 1015', { status: 429 }));
		vi.stubGlobal('fetch', f);
		const res = await GET(event('url', 'id=347230&br=320'));
		expect(res.status).toBe(429);
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('marks the 429 as an upstream throttle (header + Retry-After) so the client can skip, not trip', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response('error code: 1015', { status: 429 })));
		const res = await GET(event('url', 'id=347230&br=320'));
		expect(res.headers.get(THROTTLE_HEADER)).toBe('1');
		expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
		// Native WebView reads it cross-origin — the header must be exposed.
		expect(res.headers.get('access-control-expose-headers') ?? '').toMatch(new RegExp(THROTTLE_HEADER, 'i'));
	});

	it('backs off: while throttled, later requests are answered at the edge without hitting upstream', async () => {
		const f = vi.fn(async () => new Response('error code: 1015', { status: 429 }));
		vi.stubGlobal('fetch', f);
		await GET(event('url', 'id=347230&br=320'));
		const second = await GET(event('url', 'id=5257138&br=320'));
		expect(second.status).toBe(429);
		expect(second.headers.get(THROTTLE_HEADER)).toBe('1');
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('edge-caches a 200 url answer per id, so a replay never re-hits the throttled upstream', async () => {
		const store = new Map<string, Response>();
		vi.stubGlobal('caches', {
			default: {
				match: async (r: Request) => store.get(r.url)?.clone(),
				put: async (r: Request, resp: Response) => void store.set(r.url, resp.clone()),
				delete: async (r: Request) => store.delete(r.url)
			}
		});
		const body = '{"url":"https://m701.music.126.net/x.mp3","br":320,"size":1}';
		const f = vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
		vi.stubGlobal('fetch', f);
		const a = await GET(event('url', 'id=347230&br=320'));
		const b = await GET(event('url', 'id=347230&br=320'));
		expect(await a.text()).toBe(body);
		expect(await b.text()).toBe(body);
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('url cache TTL stays well under the signed CDN URL lifetime (~25 min)', () => {
		const ttl = gdneteaseProxy.cacheTtl?.('url') ?? 0;
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(600);
	});
});
