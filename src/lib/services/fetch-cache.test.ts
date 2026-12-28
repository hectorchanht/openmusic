import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, __resetGovernor } from './api-base';
import { DEFAULT_TTL_MS, MAX_TTL_MS, memoFetch } from './fetch-cache';
import { warmModuleGraph } from '$lib/testing/warm-imports';

// The lyric walk below imports the whole catalog graph; cold on a loaded host that alone passed 5 s.
warmModuleGraph(() => import('./catalog'));

// The contract of the default-on GET memo (conv-673/674), driven through the real apiFetch.
const json = (body: unknown, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });

let net: ReturnType<typeof vi.fn>;
beforeEach(() => {
	__resetGovernor();
	net = vi.fn(async () => json({ n: 1 }));
	vi.stubGlobal('fetch', net);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('FETCH-CACHE-GATE default-on GET memo', () => {
	it('the second identical GET is answered without a request', async () => {
		expect(await (await apiFetch('/api/x?q=1')).json()).toEqual({ n: 1 });
		expect(await (await apiFetch('/api/x?q=1')).json()).toEqual({ n: 1 });
		expect(net).toHaveBeenCalledTimes(1);
		await apiFetch('/api/x?q=2');
		expect(net).toHaveBeenCalledTimes(2);
	});

	it('a repeat that lands before the first body was read still costs no request', async () => {
		await apiFetch('/api/x');
		await apiFetch('/api/x');
		expect(net).toHaveBeenCalledTimes(1);
	});

	it('noCache opts one call site out, and the reason never reaches fetch', async () => {
		await apiFetch('/api/x', { noCache: 'signed' });
		await apiFetch('/api/x', { noCache: 'signed' });
		expect(net).toHaveBeenCalledTimes(2);
		expect(net.mock.calls[0][1]).not.toHaveProperty('noCache');
	});

	it('expires: the default TTL, and the server max-age when it gives one (capped)', async () => {
		vi.useFakeTimers();
		await apiFetch('/api/silent');
		vi.advanceTimersByTime(DEFAULT_TTL_MS + 1);
		await apiFetch('/api/silent');
		expect(net).toHaveBeenCalledTimes(2);

		net.mockImplementation(async () => json({ n: 1 }, { 'cache-control': 'public, max-age=20' }));
		await apiFetch('/api/short');
		vi.advanceTimersByTime(19_000);
		await apiFetch('/api/short');
		expect(net).toHaveBeenCalledTimes(3);
		vi.advanceTimersByTime(2_000);
		await apiFetch('/api/short');
		expect(net).toHaveBeenCalledTimes(4);

		net.mockImplementation(async () => json({ n: 1 }, { 'cache-control': 'public, max-age=9999999' }));
		await apiFetch('/api/long');
		vi.advanceTimersByTime(MAX_TTL_MS + 1);
		await apiFetch('/api/long');
		expect(net).toHaveBeenCalledTimes(6);
	});

	it.each([
		['no-store', () => json({ n: 1 }, { 'cache-control': 'no-store' })],
		['an error status', () => new Response('{"n":1}', { status: 502, headers: { 'content-type': 'application/json' } })],
		['an empty answer the server did not vouch for', () => json({ artists: [], ok: false })],
		['an empty list beside a status code', () => json({ status: 1, data: { lists: [] } })],
		['media', () => new Response('x', { headers: { 'content-type': 'audio/mpeg' } })]
	])('never keeps %s', async (_name, make) => {
		net.mockImplementation(async () => make());
		await (await apiFetch('/api/x')).text();
		await (await apiFetch('/api/x')).text();
		expect(net).toHaveBeenCalledTimes(2);
	});

	it('keeps an empty answer the server did vouch for', async () => {
		net.mockImplementation(async () => json({ rows: [] }, { 'cache-control': 'public, max-age=300' }));
		await (await apiFetch('/api/x')).json();
		await (await apiFetch('/api/x')).json();
		expect(net).toHaveBeenCalledTimes(1);
	});

	it('per-user requests are never kept', async () => {
		await apiFetch('/api/me', { credentials: 'include' });
		await apiFetch('/api/me', { credentials: 'include' });
		await apiFetch('/api/me', { headers: { authorization: 'Bearer a' } });
		await apiFetch('/api/me', { headers: { authorization: 'Bearer b' } });
		expect(net).toHaveBeenCalledTimes(4);
	});

	it('a write drops the kept answers of its path: you see your own comment', async () => {
		await apiFetch('/api/comments?k=1');
		await apiFetch('/api/other');
		await apiFetch('/api/comments', { method: 'POST', body: '{}' });
		await apiFetch('/api/comments?k=1');
		await apiFetch('/api/other');
		expect(net).toHaveBeenCalledTimes(4);
	});

	it('an aborted caller still rejects on a hit', async () => {
		await apiFetch('/api/x');
		const ac = new AbortController();
		const p = apiFetch('/api/x', { signal: ac.signal });
		ac.abort();
		await expect(p).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('memoFetch gives a raw GET the same memo', async () => {
		await (await memoFetch('https://itunes.apple.com/search?term=a')).json();
		await (await memoFetch('https://itunes.apple.com/search?term=a')).json();
		expect(net).toHaveBeenCalledTimes(1);
	});
});

describe('FETCH-CACHE-GATE a lyric walk stopped by its time ceiling is still an answer', () => {
	it('is kept, while one the user closed is not', async () => {
		const { collectLyricCandidates, peekLyricCandidates } = await import('./catalog');
		const hang = (_u: string, init?: RequestInit) =>
			new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
		vi.stubGlobal('fetch', vi.fn(hang));
		await collectLyricCandidates('A', 'Timed out', AbortSignal.timeout(20));
		expect(peekLyricCandidates('A', 'Timed out')).toEqual([]);
		const ac = new AbortController();
		const p = collectLyricCandidates('A', 'Closed', ac.signal);
		ac.abort();
		await p;
		expect(peekLyricCandidates('A', 'Closed')).toBeUndefined();
	});
});
