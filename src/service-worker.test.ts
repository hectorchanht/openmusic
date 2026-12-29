// The service worker itself (coverage-261228b, T4). sw-cache.test.ts covers the pure rules; nothing
// ran the worker that applies them, so a wrong wiring here (a stale shell, a reload that kills the
// music, an offline page that never opens) would only show on a real phone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_CACHE, RUNTIME_CACHE_CAP, SHELL_PATH } from '$lib/services/sw-cache';

const ORIGIN = 'https://openmusic.lol';
const CURRENT = 'cache-v2';
const APP = '/_app/immutable/entry/app.abc.js';

vi.mock('$service-worker', () => ({
	version: 'v2',
	build: [
		'/_app/immutable/entry/app.abc.js',
		'/_app/immutable/chunks/locale-fr.abc.js',
		'/_app/immutable/chunks/locale-shared.abc.js',
		'/_app/immutable/chunks/dict.abc.js',
		'/_app/immutable/assets/taglib.abc.wasm'
	],
	files: ['/favicon.svg', '/show/shot-home.webp', '/og.jpg', '/og-boost.jpg', '/icons/icon-512.png', '/icons/icon-192.png']
}));

// A glob, not import(): SvelteKit's tsconfig leaves the worker out (it needs the WebWorker types), and a
// plain import would pull it into `pnpm check` with 15 errors.
const loadWorker = import.meta.glob('./service-worker.ts')['./service-worker.ts'];

type Req = { url: string; method: string; headers: Headers; mode?: string; destination?: string };
const keyOf = (r: Req | string) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;

/** Insertion-ordered like the real Cache, so the cap evicts the oldest entry. */
class FakeCache {
	entries = new Map<string, Response>();
	match = async (r: Req | string) => this.entries.get(keyOf(r))?.clone();
	put = async (r: Req | string, res: Response) => void this.entries.set(keyOf(r), res);
	delete = async (r: Req | string) => this.entries.delete(keyOf(r));
	keys = async () => [...this.entries.keys()];
	addAll = async (paths: string[]) => void paths.forEach((p) => this.entries.set(keyOf(p), new Response(`asset ${p}`)));
	add = async (p: string) => this.addAll([p]);
}

let stores: Map<string, FakeCache>;
let listeners: Map<string, (event: unknown) => void>;
let skipWaiting: ReturnType<typeof vi.fn>;
let claim: ReturnType<typeof vi.fn>;
let tabs: unknown[];
let network: ReturnType<typeof vi.fn>;
const store = (name: string) => {
	if (!stores.has(name)) stores.set(name, new FakeCache());
	return stores.get(name)!;
};

const req = (path: string, over: Partial<Req> & { range?: string } = {}): Req => {
	const { range, ...rest } = over;
	return { url: new URL(path, ORIGIN).href, method: 'GET', headers: new Headers(range ? { range } : {}), ...rest };
};
/** Node builds `type: 'default'`; a browser reports 'basic' for a same-origin answer. */
const basic = (body: string, over: { status?: number; redirected?: boolean } = {}) => {
	const res = new Response(body, { status: over.status ?? 200 });
	Object.defineProperty(res, 'type', { value: 'basic' });
	Object.defineProperty(res, 'redirected', { value: over.redirected ?? false });
	return res;
};

async function lifecycle(type: string, data?: unknown) {
	const waits: Promise<unknown>[] = [];
	listeners.get(type)!({ data, waitUntil: (p: Promise<unknown>) => waits.push(p) });
	await Promise.all(waits);
}
/** Runs one fetch event to the end, background refresh included. `null` = left to the browser. */
async function send(request: Req): Promise<Response | null> {
	let answer: Promise<Response> | null = null;
	const waits: Promise<unknown>[] = [];
	listeners.get('fetch')!({
		request,
		respondWith: (p: Promise<Response>) => (answer = p),
		waitUntil: (p: Promise<unknown>) => waits.push(p)
	});
	const res = await (answer as Promise<Response> | null);
	await Promise.all(waits);
	return res;
}
const bodyOf = async (request: Req) => (await send(request))?.text();

beforeEach(async () => {
	stores = new Map();
	listeners = new Map();
	tabs = [{}];
	skipWaiting = vi.fn(async () => {});
	claim = vi.fn(async () => {});
	network = vi.fn(async () => {
		throw new TypeError('offline');
	});
	vi.stubGlobal('self', {
		location: { origin: ORIGIN },
		addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
		skipWaiting,
		clients: { claim, matchAll: async () => tabs }
	});
	vi.stubGlobal('caches', {
		open: async (name: string) => store(name),
		keys: async () => [...stores.keys()],
		delete: async (name: string) => stores.delete(name)
	});
	vi.stubGlobal('fetch', network);
	vi.resetModules();
	await loadWorker();
});
afterEach(() => vi.unstubAllGlobals());

describe('install and activate', () => {
	it('precaches the shell and skips everything that is only loaded on demand', async () => {
		await lifecycle('install');
		const paths = [...store(CURRENT).entries.keys()].map((k) => new URL(k).pathname);
		expect(paths.sort()).toEqual([SHELL_PATH, APP, '/favicon.svg', '/icons/icon-192.png'].sort());
	});

	it('installs even when the shell page itself cannot be fetched', async () => {
		store(CURRENT).add = async () => {
			throw new TypeError('offline');
		};
		await expect(lifecycle('install')).resolves.toBeUndefined();
	});

	it('never takes over by itself: a reload would stop the music', async () => {
		await lifecycle('install');
		expect(skipWaiting).not.toHaveBeenCalled();
	});

	it('drops older shells, keeps the runtime cache, then controls the open page', async () => {
		['cache-v1', CURRENT, RUNTIME_CACHE].forEach(store);
		await lifecycle('activate');
		expect([...stores.keys()].sort()).toEqual([CURRENT, RUNTIME_CACHE].sort());
		expect(claim).toHaveBeenCalledOnce();
	});
});

describe('update messages', () => {
	it('the Reload tap activates at once, however many tabs are open', async () => {
		tabs = [{}, {}];
		await lifecycle('message', { type: 'SKIP_WAITING' });
		expect(skipWaiting).toHaveBeenCalledOnce();
	});

	it.each([
		[1, 1],
		[2, 0]
	])('the idle update with %i open tab(s) activates %i time(s)', async (open, times) => {
		tabs = Array.from({ length: open }, () => ({}));
		await lifecycle('message', { type: 'SKIP_WAITING_IF_ALONE' });
		expect(skipWaiting).toHaveBeenCalledTimes(times);
	});

	it.each([null, 'SKIP_WAITING', { type: 'other' }])('ignores %j', async (data) => {
		await lifecycle('message', data);
		expect(skipWaiting).not.toHaveBeenCalled();
	});
});

describe('app shell requests', () => {
	it('serves a precached asset without touching the network', async () => {
		await lifecycle('install');
		expect(await bodyOf(req(APP))).toBe(`asset ${APP}`);
		expect(network).not.toHaveBeenCalled();
	});

	it('keeps a lazy chunk after its first use, so it works offline later', async () => {
		const chunk = '/_app/immutable/chunks/locale-fr.abc.js';
		network.mockResolvedValueOnce(basic('bonjour'));
		expect(await bodyOf(req(chunk))).toBe('bonjour');
		expect(await bodyOf(req(chunk))).toBe('bonjour'); // the network is down for this one
	});

	it.each([
		['a redirected answer', { redirected: true }],
		['an error page', { status: 500 }]
	])('returns %s but never stores it', async (_name, over) => {
		network.mockResolvedValueOnce(basic('x', over));
		expect(await bodyOf(req('/library'))).toBe('x');
		expect(store(CURRENT).entries.size).toBe(0);
	});

	it('a failed cache write still returns the page', async () => {
		store(CURRENT).put = async () => {
			throw new Error('QuotaExceededError');
		};
		network.mockResolvedValueOnce(basic('page'));
		expect(await bodyOf(req('/library'))).toBe('page');
	});

	it('an offline deep link opens the cached shell', async () => {
		await lifecycle('install');
		expect(await bodyOf(req('/library', { mode: 'navigate' }))).toBe(`asset ${SHELL_PATH}`);
	});

	it('an offline script that was never cached fails instead of receiving the HTML shell', async () => {
		await lifecycle('install');
		await expect(send(req('/_app/immutable/chunks/x.js', { destination: 'script' }))).rejects.toThrow('offline');
	});
});

describe('metadata and covers', () => {
	const META = '/api/lastfm/info?artist=a';

	it('answers from the cache and refreshes it for the next open', async () => {
		network.mockResolvedValueOnce(basic('old'));
		expect(await bodyOf(req(META))).toBe('old');
		network.mockResolvedValueOnce(basic('new'));
		expect(await bodyOf(req(META))).toBe('old');
		expect(await bodyOf(req(META))).toBe('new'); // offline by now
	});

	it('an upstream error is passed on but does not replace the good copy', async () => {
		network.mockResolvedValueOnce(basic('good'));
		await send(req(META));
		network.mockResolvedValueOnce(basic('broken', { status: 503 }));
		await send(req(META));
		expect(await bodyOf(req(META))).toBe('good');
	});

	it('keeps a cover from another host although its answer is opaque', async () => {
		const cover = req('https://cdn.example/c.jpg', { destination: 'image' });
		const opaque = new Response('img');
		Object.defineProperty(opaque, 'type', { value: 'opaque' });
		Object.defineProperty(opaque, 'status', { value: 0 });
		opaque.clone = () => new Response('img');
		network.mockResolvedValueOnce(opaque);
		await send(cover);
		expect(await bodyOf(cover)).toBe('img');
	});

	it('evicts the oldest entry at the cap', async () => {
		const cache = store(RUNTIME_CACHE);
		for (let i = 0; i < RUNTIME_CACHE_CAP; i++) await cache.put(`/api/lastfm/info?n=${i}`, new Response('x'));
		network.mockResolvedValueOnce(basic('new'));
		await send(req(META));
		expect(cache.entries.size).toBe(RUNTIME_CACHE_CAP);
		expect(await cache.match('/api/lastfm/info?n=0')).toBeUndefined();
		expect(await cache.match(META)).toBeDefined();
	});

	it('fails when offline with nothing cached', async () => {
		await expect(send(req(META))).rejects.toThrow('offline');
	});
});

describe('left to the browser', () => {
	it.each([
		['a signed-in call', req('/api/me/sync')],
		['the edge resolver', req('/api/resolve?uid=x')],
		['a POST', req('/api/lastfm/info', { method: 'POST' })],
		['audio from a CDN', req('https://cdn.example/a.mp3', { range: 'bytes=0-' })]
	])('%s', async (_name, request) => {
		expect(await send(request)).toBeNull();
		expect(network).not.toHaveBeenCalled();
	});
});

// BUG, not fixed here: API_NEVER_CACHE (sw-cache.ts) lists /api/resolve and /api/stream-url, but the
// per-source routes that also answer with a signed, expiring url are missing. The client asks for
// each with `noCache: 'signed audio url, expires'` and the routes send `no-store`; the Cache API
// honours neither, and this cache has no expiry. The second play days later gets the dead url.
// `it.fails` turns red once fixed: change it to a plain `it` then.
describe('signed audio urls', () => {
	it.fails.each([
		'/api/kuwo/detail?id=1',
		'/api/migu/url?contentId=600000000001',
		'/api/kugou/url?hash=a',
		'/api/fivesing/url?id=1',
		'/api/gdnetease/url?id=1',
		'/api/qq/detail?mid=a',
		'/api/joox/detail?id=1',
		'/api/bilibili/resolve?id=BV1',
		'/api/bandcamp/resolve?id=1-2',
		'/api/jbsou/resolve?type=qq&title=a'
	])('%s is never answered from the cache', async (path) => {
		network.mockResolvedValueOnce(basic('{"url":"signed-1"}'));
		await send(req(path));
		network.mockResolvedValueOnce(basic('{"url":"signed-2"}'));
		const second = await send(req(path));
		// null = left to the browser, which is the other correct answer.
		expect(second === null ? 'network' : await second.text()).not.toContain('signed-1');
	});
});
