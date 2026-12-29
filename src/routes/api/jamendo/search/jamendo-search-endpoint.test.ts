import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/jamendo/search — coverage burn 2026-12-21b.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const EMPTY = { headers: { status: 'success', code: 0 }, results: [] };
function call(params: Record<string, string>, env: Record<string, string> = { JAMENDO_CLIENT_ID: 'cid' }) {
	const url = new URL('https://openmusic.lol/api/jamendo/search');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url), platform: { env } } as any) as Promise<Response>;
}
function stub(answer: () => Response) {
	const f = vi.fn(async (_input: RequestInfo | URL) => answer());
	const put = vi.fn(async (_req: Request, _res: Response) => {});
	vi.stubGlobal('fetch', f);
	vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined), put } });
	return { f, put };
}

describe('GET /api/jamendo/search', () => {
	it('blank search or absent client id → empty results, no upstream call', async () => {
		const { f } = stub(() => Response.json({}));
		expect(await (await call({ search: ' ' })).json()).toEqual(EMPTY);
		expect(await (await call({ search: 'jazz' }, {})).json()).toEqual(EMPTY);
		expect(f).not.toHaveBeenCalled();
	});

	it('clamps pagination, and keeps the client id out of the cache key', async () => {
		const body = { headers: { status: 'success', code: 0 }, results: [{ id: '1' }] };
		const { f, put } = stub(() => Response.json(body));
		expect(await (await call({ search: 'a&b', limit: '999', offset: '-5' })).json()).toEqual(body);
		const upstream = new URL(String(f.mock.calls[0][0]));
		expect(Object.fromEntries(upstream.searchParams)).toEqual({
			client_id: 'cid',
			search: 'a&b',
			audioformat: 'mp32',
			limit: '50',
			offset: '0'
		});
		expect(put.mock.calls[0][0].url).not.toContain('client_id');
	});

	it('a non-JSON failure → empty results, never cached', async () => {
		const { put } = stub(() => new Response('<html>', { status: 500 }));
		expect(await (await call({ search: 'jazz' })).json()).toEqual(EMPTY);
		expect(put).not.toHaveBeenCalled();
	});

	// PRODUCT BUG (reported, not fixed): the route never checks res.ok, so a failure that carries a
	// JSON body is cached and served as a normal answer for 1 h. Drop `.fails` when fixed.
	it.fails('a failure with a JSON body must not be cached', async () => {
		const { put } = stub(() =>
			Response.json({ headers: { status: 'failed', code: 6 }, results: [] }, { status: 429 })
		);
		await call({ search: 'jazz' });
		expect(put).not.toHaveBeenCalled();
	});
});
