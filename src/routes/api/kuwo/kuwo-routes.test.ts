import { describe, it, expect, vi, beforeEach } from 'vitest';

// /api/kuwo/search + /api/kuwo/detail route layer — coverage burn 2026-12-21b. The upstream
// logic has its own suite; here: input gate, cache policy and status passthrough.

const { search, detail } = vi.hoisted(() => ({ search: vi.fn(), detail: vi.fn() }));
vi.mock('$lib/proxy/kuwo', () => ({ fetchKuwoSearch: search, fetchKuwoDetail: detail }));

import { GET as searchGET } from './search/+server';
import { GET as detailGET } from './detail/+server';

const store = new Map<string, Response>();
const cache = {
	match: vi.fn(async (r: Request) => store.get(r.url)?.clone()),
	put: vi.fn(async (r: Request, res: Response) => void store.set(r.url, res))
};
beforeEach(() => {
	vi.clearAllMocks();
	store.clear();
	vi.stubGlobal('caches', { default: cache });
});

function call(get: unknown, path: string, qs: string) {
	const url = new URL(`https://openmusic.lol/api/kuwo/${path}?${qs}`);
	return (get as (e: unknown) => Promise<Response>)({ url, request: new Request(url) });
}

describe('GET /api/kuwo/search', () => {
	it('caches a 200 and serves the repeat without upstream', async () => {
		const body = { code: 200, data: [{ rid: 1 }] };
		search.mockResolvedValue({ status: 200, body });
		const first = await call(searchGET, 'search', 'name=x&limit=5&page=2');
		expect(first.headers.get('cache-control')).toBe('public, max-age=300');
		expect(await (await call(searchGET, 'search', 'name=x&limit=5&page=2')).json()).toEqual(body);
		expect(search.mock.calls).toEqual([['x', 5, 2]]);
	});

	it('forwards an upstream fault and never caches it', async () => {
		search.mockResolvedValue({ status: 502, body: { code: 502 } });
		const res = await call(searchGET, 'search', 'name=x');
		expect(res.status).toBe(502);
		expect(res.headers.get('cache-control')).toBeNull();
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('blank name → empty list, no upstream', async () => {
		expect(await (await call(searchGET, 'search', 'name=%20')).json()).toEqual({ code: 200, data: [] });
		expect(search).not.toHaveBeenCalled();
	});
});

describe('GET /api/kuwo/detail', () => {
	it.each(['', 'abc', '1234567890123', '1/../2'])('id %j → 400, no upstream', async (id) => {
		const res = await call(detailGET, 'detail', new URLSearchParams({ id }).toString());
		expect(res.status).toBe(400);
		expect(detail).not.toHaveBeenCalled();
	});

	it('a signed url is no-store and never touches the edge cache', async () => {
		detail.mockResolvedValue({ status: 200, body: { code: 200, data: { url: 'https://a.kuwo.cn/x' } } });
		const res = await call(detailGET, 'detail', 'id=42&level=flac');
		expect(detail).toHaveBeenCalledWith('42', 'flac');
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(cache.match).not.toHaveBeenCalled();
		expect(cache.put).not.toHaveBeenCalled();
	});
});
