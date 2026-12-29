import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GET } from './+server';
import { resolveViaJbsou } from '$lib/proxy/jbsou';

// /api/jbsou/resolve (quick-261101-jbs) — coverage burn 2026-12-21. The client health gate reads
// the status: a dead pipe (503) and a live pipe with no match (200 null) must stay distinct.

vi.mock('$lib/proxy/jbsou', () => ({ resolveViaJbsou: vi.fn() }));
const resolve = vi.mocked(resolveViaJbsou);
beforeEach(() => resolve.mockReset());

function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/jbsou/resolve');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url) } as any) as Promise<Response>;
}

describe('GET /api/jbsou/resolve', () => {
	it.each([{ title: 'x' }, { type: 'kuwo', title: 'x' }, { type: 'qq' }, { type: 'qq', title: '  ' }])(
		'bad params %j → 400, resolver untouched',
		async (p) => {
			expect((await call(p as unknown as Record<string, string>)).status).toBe(400);
			expect(resolve).not.toHaveBeenCalled();
		}
	);

	it('ok → 200 { url }, no-store, trimmed inputs', async () => {
		resolve.mockResolvedValue({ kind: 'ok', url: 'https://cdn.example/a.mp3' });
		const res = await call({ type: 'netease', title: ' 晴天 ', artist: ' 周杰倫 ', id: ' 9 ' });
		expect(resolve).toHaveBeenCalledWith('netease', { id: '9', title: '晴天', artist: '周杰倫' });
		expect(await res.json()).toEqual({ url: 'https://cdn.example/a.mp3' });
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it('no match → 200 { url: null }; upstream failure → 503', async () => {
		resolve.mockResolvedValueOnce({ kind: 'nomatch' });
		const none = await call({ type: 'qq', title: 'x' });
		expect(none.status).toBe(200);
		expect(await none.json()).toEqual({ url: null });
		resolve.mockResolvedValueOnce({ kind: 'fail' });
		expect((await call({ type: 'qq', title: 'x' })).status).toBe(503);
	});
});
