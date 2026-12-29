import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/kugou/lyric (quick-261020-kugo) — coverage burn 2026-12-21. base64 → UTF-8 decode (a
// latin1 slip would garble every Chinese lyric), and a miss must not be cached for 24 h.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const HASH = 'a'.repeat(32);
const LRC = '[00:01.00]故事的小黃花';
function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/kugou/lyric');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url) } as any) as Promise<Response>;
}
function stubCache() {
	const put = vi.fn(async () => {});
	vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
	return put;
}
function stub(search: unknown, download: unknown = {}) {
	const f = vi.fn(async (u: RequestInfo | URL) =>
		Response.json(String(u).startsWith('https://krcs.kugou.com/') ? search : download)
	);
	vi.stubGlobal('fetch', f);
	return f;
}
const CAND = { candidates: [{ id: '5', accesskey: 'K' }] };

describe('GET /api/kugou/lyric', () => {
	it.each([[{ keyword: '', hash: HASH }], [{ keyword: 'x', hash: 'zz' }]])('refuses %j, no fetch', async (p) => {
		const f = stub(CAND);
		expect(await (await call(p)).json()).toEqual({ lrc: null });
		expect(f).not.toHaveBeenCalled();
	});

	it('search → download → decoded UTF-8 LRC, cached 24 h', async () => {
		const put = stubCache();
		const f = stub(CAND, { content: Buffer.from(LRC, 'utf8').toString('base64') });
		const res = await call({ keyword: '周杰倫 - 晴天', hash: HASH, duration: 'junk' });
		expect(await res.json()).toEqual({ lrc: LRC });
		expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
		expect(new URL(String(f.mock.calls[0][0])).searchParams.get('duration')).toBe('0');
		const dl = new URL(String(f.mock.calls[1][0]));
		expect([dl.searchParams.get('id'), dl.searchParams.get('accesskey')]).toEqual(['5', 'K']);
		expect(put).toHaveBeenCalledTimes(1);
	});

	it.each([
		['no candidates', { candidates: [] }, {}],
		['candidate without accesskey', { candidates: [{ id: '5' }] }, {}],
		['empty content', CAND, { content: '' }],
		['content that is not base64', CAND, { content: '%%%' }]
	])('%s → { lrc: null }, never cached', async (_n, s, d) => {
		const put = stubCache();
		stub(s, d);
		expect(await (await call({ keyword: 'x', hash: HASH })).json()).toEqual({ lrc: null });
		expect(put).not.toHaveBeenCalled();
	});
});
