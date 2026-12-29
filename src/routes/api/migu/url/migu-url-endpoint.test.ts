import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/migu/url (quick-261020-migu) — coverage burn 2026-12-14. Three-leg resolve chain
// (v2.1 → PC strategy → legacy 302 capture). Each refusal must fall to the next leg; all legs
// refusing must answer { url: null } so cross-source fallback takes the song. `tone` must report
// what was actually delivered, never overclaim. Upstream is stubbed; no live network.

useAutoAdvancingTimers();

const CID = '600907000009041441';
const CPID = '60084600554';

beforeEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/migu/url');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	const request = new Request(url, { headers: { origin: 'https://openmusic.lol' } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request } as any) as Promise<Response>;
}

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const REGION_DIALOG = { code: '000000', data: { cannotCode: '440001' } };

interface Legs {
	v21?: () => Response;
	pc?: () => Response;
	legacy?: () => Response;
}
function stubLegs(legs: Legs) {
	const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const u = String(input);
		if (u.startsWith('https://c.musicapp.migu.cn/MIGUM2.0/v2.1/')) return (legs.v21 ?? (() => json(REGION_DIALOG)))();
		if (u.startsWith('https://app.c.nf.migu.cn/')) return (legs.pc ?? (() => json(REGION_DIALOG)))();
		if (u.startsWith('https://c.musicapp.migu.cn/MIGUM2.0/v1.0/')) {
			expect(init?.redirect).toBe('manual');
			return (legs.legacy ?? (() => json({ code: '299996' })))();
		}
		throw new Error('unexpected ' + u);
	});
	vi.stubGlobal('fetch', fn);
	return fn;
}

describe('GET /api/migu/url — edge validation', () => {
	it.each([
		[{ contentId: 'abc', copyrightId: CPID }],
		[{ contentId: CID, copyrightId: '12' }],
		[{ contentId: CID, copyrightId: CPID, tone: 'ULTRA' }]
	])('malformed params %j → { url: null } with no upstream call', async (p) => {
		const f = stubLegs({});
		expect(await (await call(p)).json()).toEqual({ url: null });
		expect(f).not.toHaveBeenCalled();
	});

	it('tone is case-normalized (hq → HQ) before validation', async () => {
		stubLegs({ v21: () => json({ code: '000000', data: { url: 'https://freetyst.nf.migu.cn/a.mp3' } }) });
		const body = await (await call({ contentId: CID, copyrightId: CPID, tone: 'hq' })).json();
		expect(body).toEqual({ url: 'https://freetyst.nf.migu.cn/a.mp3', tone: 'HQ' });
	});
});

describe('GET /api/migu/url — leg chain', () => {
	it('leg 1 success answers alone', async () => {
		const f = stubLegs({ v21: () => json({ code: '000000', data: { url: 'https://freetyst.nf.migu.cn/v21.mp3' } }) });
		const body = await (await call({ contentId: CID, copyrightId: CPID })).json();
		expect(body).toEqual({ url: 'https://freetyst.nf.migu.cn/v21.mp3', tone: 'PQ' });
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('leg 1 region dialog → leg 2; HQ request rewrites the 128 path and reports HQ', async () => {
		stubLegs({
			pc: () => json({ code: '000000', data: { url: 'https://freetyst.nf.migu.cn/public/MP3_128_16_Stero/x.mp3' } })
		});
		const body = await (await call({ contentId: CID, copyrightId: CPID, tone: 'HQ' })).json();
		expect(body).toEqual({ url: 'https://freetyst.nf.migu.cn/public/MP3_320_16_Stero/x.mp3', tone: 'HQ' });
	});

	it('leg 2 never overclaims: an SQ request is reported as the PQ it actually delivered', async () => {
		stubLegs({
			pc: () => json({ code: '000000', data: { url: 'https://freetyst.nf.migu.cn/public/MP3_128_16_Stero/x.mp3' } })
		});
		const body = await (await call({ contentId: CID, copyrightId: CPID, tone: 'SQ' })).json();
		expect(body).toEqual({ url: 'https://freetyst.nf.migu.cn/public/MP3_128_16_Stero/x.mp3', tone: 'PQ' });
	});

	it('legs 1+2 refuse → leg 3 302 Location is captured (not followed)', async () => {
		stubLegs({
			legacy: () =>
				new Response(null, { status: 302, headers: { location: 'https://freetyst.nf.migu.cn/legacy.mp3' } })
		});
		const body = await (await call({ contentId: CID, copyrightId: CPID })).json();
		expect(body).toEqual({ url: 'https://freetyst.nf.migu.cn/legacy.mp3', tone: 'PQ' });
	});

	it('a leg that throws does not poison the rest of the chain', async () => {
		stubLegs({
			v21: () => {
				throw new TypeError('reset');
			},
			pc: () => json({ code: '000000', data: { url: 'https://freetyst.nf.migu.cn/pc.mp3' } })
		});
		const body = (await (await call({ contentId: CID, copyrightId: CPID })).json()) as { url: string };
		expect(body.url).toBe('https://freetyst.nf.migu.cn/pc.mp3');
	});

	it('every leg refusing → { url: null }, status 200', async () => {
		stubLegs({});
		const res = await call({ contentId: CID, copyrightId: CPID });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ url: null });
	});

	it('a non-http URL from upstream is refused (no javascript:/relative URLs reach the player)', async () => {
		stubLegs({
			v21: () => json({ code: '000000', data: { url: 'javascript:alert(1)' } }),
			pc: () => json({ code: '000000', data: { url: '/relative.mp3' } }),
			legacy: () => new Response(null, { status: 302, headers: { location: 'ftp://x/y.mp3' } })
		});
		expect(await (await call({ contentId: CID, copyrightId: CPID })).json()).toEqual({ url: null });
	});
});
