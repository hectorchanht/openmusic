import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/migu/lyric (quick-261020-migu) — coverage burn 2026-12-21. The lrcUrl comes from an
// upstream body, so the host pin is the SSRF guard; error pages must not be served as lyrics.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const IDS = { contentId: '600907000009041441', copyrightId: '60084600554' };
const LRC_URL = 'https://d.musicapp.migu.cn/a.lrc';
function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/migu/lyric');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request: new Request(url) } as any) as Promise<Response>;
}
function stub(data: unknown, file: () => Response = () => new Response('[00:01.00]詞')) {
	const put = vi.fn(async () => {});
	vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
	const f = vi.fn(async (u: RequestInfo | URL) =>
		String(u).startsWith('https://app.c.nf.migu.cn/') ? Response.json({ code: '000000', data }) : file()
	);
	vi.stubGlobal('fetch', f);
	return { f, put };
}

describe('GET /api/migu/lyric', () => {
	it('malformed ids → { lrc: null }, no fetch', async () => {
		const { f } = stub({});
		expect(await (await call({ ...IDS, contentId: 'x' })).json()).toEqual({ lrc: null });
		expect(f).not.toHaveBeenCalled();
	});

	it.each([{ lrcUrl: LRC_URL }, { lyricUrl: LRC_URL }])('%j → lyric text, cached 24 h', async (data) => {
		const { put } = stub(data);
		const res = await call(IDS);
		expect(await res.json()).toEqual({ lrc: '[00:01.00]詞' });
		expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
		expect(put).toHaveBeenCalledTimes(1);
	});

	it.each([
		'https://evil.example/a.lrc',
		'http://d.musicapp.migu.cn/a.lrc',
		'https://d.musicapp.migu.cn.evil.example/a.lrc',
		'https://d.musicapp.migu.cn@evil.example/a.lrc'
	])('off-host lrcUrl %s is never fetched', async (lrcUrl) => {
		const { f, put } = stub({ lrcUrl });
		expect(await (await call(IDS)).json()).toEqual({ lrc: null });
		expect(f).toHaveBeenCalledTimes(1);
		expect(put).not.toHaveBeenCalled();
	});

	it.each([
		['a 404 file', () => new Response('[x]', { status: 404 })],
		['a non-LRC body', () => new Response('<html>blocked</html>')],
		['an empty body', () => new Response('')]
	])('%s → { lrc: null }, never cached', async (_n, file) => {
		const { put } = stub({ lrcUrl: LRC_URL }, file);
		expect(await (await call(IDS)).json()).toEqual({ lrc: null });
		expect(put).not.toHaveBeenCalled();
	});
});
