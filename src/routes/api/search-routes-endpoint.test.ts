// coverage-261221 — ten per-source search proxies had 0 coverage. One contract holds for all: a blank
// query never reaches upstream; paging is clamped; a good answer is edge-cached under the OWN-ORIGIN
// key (never a url carrying a client id); an upstream failure degrades to that route's EMPTY shape
// with HTTP 200 and is NOT cached, so the next search can succeed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://openmusic.lol';
type Handler = (event: never) => Response | Promise<Response>;
const env = { JAMENDO_CLIENT_ID: 'jm-client-id' };

let urls: string[] = [];
let puts: { key: string; body: string }[] = [];
function stub(upstream: (url: string) => Response) {
	vi.stubGlobal('fetch', vi.fn(async (u: unknown) => (urls.push(String(u)), upstream(String(u)))));
}
beforeEach(() => {
	urls = [];
	puts = [];
	const store = new Map<string, string>();
	vi.stubGlobal('caches', {
		default: {
			match: async (r: Request) => (store.has(r.url) ? new Response(store.get(r.url)) : undefined),
			put: async (r: Request, res: Response) => {
				const body = await res.text();
				store.set(r.url, body);
				puts.push({ key: r.url, body });
			}
		}
	});
});
afterEach(() => vi.unstubAllGlobals());

interface Route {
	name: string;
	load: () => Promise<{ GET: unknown }>;
	param: string;
	empty: unknown;
	/** Upstream success body. */
	ok: () => Response;
	/** true = an upstream HTTP error WITH a parseable body is wrongly cached (reported, not fixed). */
	cachesErrors?: boolean;
	clamp?: [query: string, upstream: string];
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

const routes: Route[] = [
	{ name: 'audius', load: () => import('./audius/search/+server'), param: 'query', empty: { data: [] }, ok: () => json({ data: [{ id: 'a' }] }), cachesErrors: true },
	{ name: 'jamendo', load: () => import('./jamendo/search/+server'), param: 'search', empty: { headers: { status: 'success', code: 0 }, results: [] }, ok: () => json({ results: [{ id: '1' }] }), cachesErrors: true, clamp: ['limit=999&offset=-5', 'limit=50&offset=0'] },
	{ name: 'fivesing', load: () => import('./fivesing/search/+server'), param: 'keyword', empty: { list: [] }, ok: () => json({ list: [{ songId: 1 }] }), cachesErrors: true, clamp: ['page=999&pagesize=999', 'page=50&pagesize=50'] },
	{ name: 'kugou', load: () => import('./kugou/search/+server'), param: 'keyword', empty: { status: 1, data: { lists: [] } }, ok: () => json({ status: 1, data: { lists: [{ FileHash: 'x' }] } }), cachesErrors: true, clamp: ['page=-3&pagesize=junk', 'page=1&pagesize=20'] },
	{ name: 'migu', load: () => import('./migu/search/+server'), param: 'keyword', empty: { songResultData: { result: [] } }, ok: () => json({ songResultData: { result: [{ id: '1' }] } }), cachesErrors: true, clamp: ['page=999&pagesize=999', 'pageNo=50&pageSize=50'] },
	{ name: 'ccmixter', load: () => import('./ccmixter/search/+server'), param: 'search', empty: { rows: [] }, ok: () => new Response('<playlist></playlist>'), cachesErrors: true, clamp: ['limit=999&offset=99999', 'limit=50&offset=10000'] },
	{ name: 'bandcamp', load: () => import('./bandcamp/search/+server'), param: 'q', empty: { rows: [] }, ok: () => json({ auto: { results: [] } }) },
	{ name: 'archive', load: () => import('./archive/search/+server'), param: 'keyword', empty: { rows: [] }, ok: () => json({ response: { docs: [] } }), clamp: ['page=999', 'rows=10&page=50'] },
	{ name: 'bilibili', load: () => import('./bilibili/search/+server'), param: 'keyword', empty: { code: 0, data: { result: [] } }, ok: () => json({ code: 0, data: { result: [{ result_type: 'video', data: [{ bvid: 'x' }] }] } }) },
	{ name: 'kuwo', load: () => import('./kuwo/search/+server'), param: 'name', empty: { code: 200, data: [] }, ok: () => json({ abslist: [] }) }
];

async function call(r: Route, term: string, extra = '') {
	const url = new URL(`${ORIGIN}/api/${r.name}/search?${r.param}=${encodeURIComponent(term)}${extra && `&${extra}`}`);
	const { GET } = await r.load();
	return (GET as Handler)({ url, request: new Request(url, { headers: { origin: ORIGIN } }), platform: { env } } as never);
}

describe.each(routes)('/api/$name/search', (r) => {
	it('a blank query answers the empty shape without touching upstream', async () => {
		stub(r.ok);
		const res = await call(r, '   ');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(r.empty);
		expect(urls).toHaveLength(0);
	});

	it('a good answer is cached under the own-origin key and served from it', async () => {
		stub(r.ok);
		const first = await (await call(r, '海闊 & 天空')).text();
		expect(puts).toHaveLength(1);
		expect(new URL(puts[0].key).origin).toBe(ORIGIN);
		expect(puts[0].key).not.toContain(env.JAMENDO_CLIENT_ID);
		const n = urls.length;
		const again = await call(r, '海闊 & 天空');
		expect(await again.text()).toBe(first);
		expect(again.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(urls).toHaveLength(n);
	});

	// KNOWN BUG for the `cachesErrors` rows (coverage-261221, reported not fixed): these routes never
	// read res.ok, so an upstream 4xx/5xx whose body parses is cached as a real answer — one blocked
	// request empties that query for the whole TTL (audius 10 min, the rest 1 h). bandcamp and archive
	// show the fix. `it.fails` turns red once fixed: drop the row's flag then.
	(r.cachesErrors ? it.fails : it)('an upstream error with a parseable body is NOT cached', async () => {
		stub(() => json({ error: 'blocked' }, 403));
		await call(r, 'x');
		expect(puts).toEqual([]);
	});

	if (r.name !== 'kuwo') {
		it('a garbled upstream body degrades to the empty shape', async () => {
			stub(() => new Response('<html>blocked', { status: 200 }));
			const res = await call(r, 'x');
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(r.empty);
		});
	}

	if (r.clamp) {
		const [query, upstream] = r.clamp;
		it(`clamps paging: ${query}`, async () => {
			stub(r.ok);
			await call(r, 'x', query);
			expect(urls[0]).toContain(upstream);
		});
	}
});

it('jamendo without a client id is empty and silent, never a broken upstream call', async () => {
	stub(() => json({}));
	const { GET } = await import('./jamendo/search/+server');
	const url = new URL(`${ORIGIN}/api/jamendo/search?search=x`);
	const res = await (GET as unknown as Handler)({ url, request: new Request(url), platform: { env: {} } } as never);
	expect(await res.json()).toMatchObject({ results: [] });
	expect(urls).toHaveLength(0);
});
