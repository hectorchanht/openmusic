// RELAY-GATE (canon H5): the byte relay streams while it stores, stores only whole files, and never takes an
// upstream url from the request.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { relayAudio, type RelayDeps } from './audio-relay';
import { GET } from '../../routes/api/kuwo/stream/[songid]/+server';

const FILE = 'x'.repeat(1000);
const KEY = 'https://openmusic.lol/api/kuwo/stream/1?level=320k';
const mp3 = (body: BodyInit, status = 200, extra: Record<string, string> = {}) =>
	new Response(body, { status, headers: { 'content-type': 'audio/mpeg', 'content-length': String(String(body).length), ...extra } });

/** Cloudflare's rules: a 206 cannot be stored; a stored file answers a range itself. */
function fakeCache() {
	const files = new Map<string, { body: string; headers: Headers }>();
	return {
		files,
		async match(req: Request) {
			const f = files.get(req.url);
			const m = /^bytes=(\d+)-$/.exec(req.headers.get('range') ?? '');
			if (!f) return undefined;
			if (!m) return new Response(f.body, { headers: f.headers });
			const headers = new Headers(f.headers);
			headers.set('content-range', `bytes ${m[1]}-${f.body.length - 1}/${f.body.length}`);
			return new Response(f.body.slice(+m[1]), { status: 206, headers });
		},
		async put(req: Request, res: Response) {
			if (res.status === 206) throw new TypeError('206');
			files.set(req.url, { body: await res.text(), headers: res.headers });
		},
		delete: async () => false
	};
}
async function relay(over: Partial<RelayDeps> = {}, range?: string) {
	const jobs: Promise<unknown>[] = [];
	const cache = fakeCache();
	const deps: RelayDeps = {
		cacheKey: KEY,
		resolveUrl: async () => 'https://cdn.kuwo.cn/a.mp3',
		cache,
		fetchImpl: vi.fn(async () => mp3(FILE)) as unknown as typeof fetch,
		waitUntil: (p) => void jobs.push(p),
		...over
	};
	const go = (r = range) => relayAudio(new Request(KEY, { headers: r ? { range: r } : {} }), deps);
	return { go, cache, deps, settle: () => Promise.all(jobs) };
}
afterEach(() => vi.unstubAllGlobals());

describe('RELAY-GATE relayAudio', () => {
	it('a whole file reaches the listener and the cache; the next listener and a seek need no upstream', async () => {
		const { go, deps, settle, cache } = await relay({}, 'bytes=0-');
		const first = await go();
		expect([first.status, first.headers.get('x-om-relay'), await first.text()]).toEqual([200, 'MISS', FILE]);
		await settle();
		expect(cache.files.get(KEY)?.headers.get('cache-control')).toBe('public, max-age=2592000');
		expect(await (await go()).text()).toBe(FILE);
		const seek = await go('bytes=900-');
		expect([seek.status, seek.headers.get('x-om-relay'), seek.headers.get('content-range')]).toEqual([206, 'HIT', 'bytes 900-999/1000']);
		expect(deps.fetchImpl).toHaveBeenCalledOnce();
	});

	it('the first bytes do not wait for the last', async () => {
		let end = () => {};
		const slow = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('head')); end = () => c.close(); } });
		const { go, settle } = await relay({ fetchImpl: (async () => new Response(slow, { headers: { 'content-length': '4' } })) as unknown as typeof fetch });
		const reader = (await go()).body!.getReader();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe('head');
		end();
		await settle();
	});

	it('a seek on a cold cache goes upstream as asked, and the part is not stored as the song', async () => {
		const fetchImpl = vi.fn(async () => mp3('tail', 206, { 'content-range': 'bytes 996-999/1000' }));
		const { go, cache, settle } = await relay({ fetchImpl: fetchImpl as unknown as typeof fetch }, 'bytes=996-');
		const res = await go();
		expect(fetchImpl).toHaveBeenCalledWith('https://cdn.kuwo.cn/a.mp3', { headers: { range: 'bytes=996-' } });
		expect([res.status, res.headers.get('content-range'), await res.text()]).toEqual([206, 'bytes 996-999/1000', 'tail']);
		await settle();
		expect(cache.files.size).toBe(0);
	});

	it.each([
		['no file', { resolveUrl: async () => null }],
		['a resolver that throws', { resolveUrl: async () => { throw new Error('down'); } }],
		['a CDN that refuses', { fetchImpl: (async () => mp3('no', 403)) as unknown as typeof fetch }]
	])('%s is a 503 nobody may cache', async (_, over) => {
		const { go, cache } = await relay(over);
		const res = await go();
		expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store']);
		expect(cache.files.size).toBe(0);
	});
});

describe('RELAY-GATE /api/kuwo/stream', () => {
	const call = (songid: string, query: string) => {
		const url = new URL(`https://openmusic.lol/api/kuwo/stream/${songid}${query}`);
		return GET({ params: { songid }, url, request: new Request(url), platform: undefined } as unknown as Parameters<typeof GET>[0]);
	};
	it('refuses anything but a kuwo id and a known tier, before any request goes out', async () => {
		const out = vi.fn();
		vi.stubGlobal('fetch', out);
		for (const [id, q] of [['abc', '?level=320k'], ['1', ''], ['1', '?level=x'], ['1', '?url=https://evil.example/a.mp3']])
			expect((await call(id, q)).status).toBe(400);
		expect(out).not.toHaveBeenCalled();
	});

	it("kuwo's \"not licensed\" clip is never relayed", async () => {
		vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 200, data: { url: 'https://x.kuwo.cn/a/939056485.mp3' }, url: 'https://x.kuwo.cn/a/939056485.mp3' })));
		expect((await call('1', '?level=320k')).status).toBe(503);
	});
});
