// Who recorded this song first? Lyric search asks this route when the result pool is split, and
// resolveLyricOriginal turns the answer into a winner. Both sides had no test that ran them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/services/api-base', () => ({ apiFetch: m.apiFetch }));

import { GET } from './+server';
import { __resetLyricOriginalMemo, resolveLyricOriginal } from '$lib/services/lyric-original';

const ORIGIN = 'https://openmusic.lol';
const rec = (name: string, date: string, title = '我是一隻小小鳥') => ({ title, score: 100, 'first-release-date': date, 'artist-credit': [{ name }] });
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

let upstream: string[] = [];
let store: Map<string, Response>;
function stub(answer: () => Response) {
	vi.stubGlobal('fetch', vi.fn(async (u: unknown) => (upstream.push(String(u)), answer())));
}
async function get(qs: Record<string, string>) {
	const url = new URL(`${ORIGIN}/api/musicbrainz/original?${new URLSearchParams(qs)}`);
	return GET({ url, request: new Request(url, { headers: { origin: ORIGIN } }) } as never) as Promise<Response>;
}

beforeEach(() => {
	upstream = [];
	store = new Map();
	vi.stubGlobal('caches', {
		default: {
			match: async (r: Request) => store.get(r.url)?.clone(),
			put: async (r: Request, v: Response) => void store.set(r.url, v)
		}
	});
	m.apiFetch.mockReset();
	__resetLyricOriginalMemo();
});
afterEach(() => vi.unstubAllGlobals());

describe('GET /api/musicbrainz/original', () => {
	it('returns the dated recordings and answers the second call from the cache', async () => {
		stub(() => json({ recordings: [rec('趙傳', '1990-08'), rec('張杰', '')] }));
		const q = { title: '我是一隻小小鳥', artists: '趙傳|張杰' };
		const want = { recordings: [{ a: '趙傳', t: '我是一隻小小鳥', d: '1990-08' }] };
		expect(await (await get(q)).json()).toEqual(want);
		expect(await (await get(q)).json()).toEqual(want);
		expect(upstream).toHaveLength(1);
	});

	it('asks for at most six artists and drops quotes', async () => {
		stub(() => json({ recordings: [] }));
		await get({ title: 'a"b', artists: 'a1|a2|a3|a4|a5|a6|a7' });
		const u = decodeURIComponent(upstream[0]);
		expect(u).toContain('recording:"ab"');
		expect(u).toContain('artist:"a6"');
		expect(u).not.toContain('a7');
	});

	it.each([
		['no title', { artists: 'x' }],
		['no artist', { title: 'x', artists: ' | ' }]
	])('%s answers empty without asking MusicBrainz', async (_n, q) => {
		stub(() => json({}));
		expect(await (await get(q as unknown as Record<string, string>)).json()).toEqual({ recordings: [] });
		expect(upstream).toEqual([]);
	});

	it.each([
		['an HTTP error', () => json({}, 400)],
		['an error envelope with status 200', () => json({ error: 'busy' })]
	])('%s answers empty and is not cached', async (_n, answer) => {
		stub(answer);
		const res = await get({ title: 't', artists: 'x' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ recordings: [] });
		expect(store.size).toBe(0);
	});
});

describe('resolveLyricOriginal', () => {
	const ask = { title: '我是一隻小小鳥', contenders: [{ key: '張杰', artist: '張杰' }, { key: '趙傳', artist: '趙傳' }] };
	const rows = { recordings: [{ a: '張杰', t: ask.title, d: '2010' }, { a: '趙傳', t: ask.title, d: '1990-08' }] };

	it('names the earliest contender and remembers it', async () => {
		m.apiFetch.mockImplementation(async () => json(rows));
		expect(await resolveLyricOriginal(ask)).toBe('趙傳');
		expect(await resolveLyricOriginal(ask)).toBe('趙傳');
		expect(m.apiFetch).toHaveBeenCalledTimes(1);
		expect(new URL(m.apiFetch.mock.calls[0][0], ORIGIN).searchParams.get('artists')).toBe('張杰|趙傳');
	});

	it.each([
		['an HTTP error', async () => json({}, 500)],
		['a lost connection', async () => Promise.reject(new TypeError('offline'))]
	])('%s answers null and is asked again next time', async (_n, fail) => {
		m.apiFetch.mockImplementationOnce(fail).mockImplementation(async () => json(rows));
		expect(await resolveLyricOriginal(ask)).toBeNull();
		expect(await resolveLyricOriginal(ask)).toBe('趙傳');
	});

	it('does not hold the search up: a slow answer is null now and used next time', async () => {
		let answer!: (r: Response) => void;
		m.apiFetch.mockReturnValue(new Promise((r) => (answer = r)));
		expect(await resolveLyricOriginal(ask, 5)).toBeNull();
		answer(json(rows));
		expect(await resolveLyricOriginal(ask)).toBe('趙傳');
		expect(m.apiFetch).toHaveBeenCalledTimes(1);
	});

	it('an undisputed pool asks nothing', async () => {
		expect(await resolveLyricOriginal(null)).toBeNull();
		expect(await resolveLyricOriginal({ ...ask, contenders: ask.contenders.slice(0, 1) })).toBeNull();
		expect(m.apiFetch).not.toHaveBeenCalled();
	});
});
