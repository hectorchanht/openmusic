import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from './+server';

// GENIUS-MEANINGS edge seam. FAILS if: an absent token stops being a supported state, the token
// leaks to the client body, the route ever asks Genius for anything but /search + /referents
// (no lyrics scraping), or an upstream failure turns into a non-200 / missing deep link.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;
const fetchMock = vi.fn();
const TOKEN = 'secret-genius-token-xyz';

function call(params: Record<string, string>, env: Record<string, unknown> = { GENIUS_ACCESS_TOKEN: TOKEN }) {
	const url = new URL('https://openmusic.lol/api/genius');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	const request = new Request(url);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request, platform: { env } } as any) as Promise<Response>;
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('GENIUS-MEANINGS: /api/genius', () => {
	it('no token → 200 unconfigured + deep link, and never calls upstream', async () => {
		const res = await call({ artist: 'Drake', title: "God's Plan" }, {});
		expect(res.status).toBe(200);
		const body = (await res.json()) as Body;
		expect(body.status).toBe('unconfigured');
		expect(body.searchUrl).toMatch(/^https:\/\/genius\.com\/search\?q=/);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('happy path: search → referents, token only in the Authorization header, never in the body', async () => {
		fetchMock.mockImplementation(async (u: string) => {
			if (u.startsWith('https://api.genius.com/search')) {
				return ok({ response: { hits: [{ type: 'song', result: { id: 3315890, title: "God's Plan", url: 'https://genius.com/Drake-gods-plan-lyrics', primary_artist: { name: 'Drake' } } }] } });
			}
			if (u.startsWith('https://api.genius.com/referents')) {
				return ok({ response: { referents: [{ id: 7, fragment: 'I hold back, sometimes I won’t', url: 'https://genius.com/7', annotations: [{ body: { plain: 'Drake on restraint.' }, verified: true, votes_total: 9 }] }] } });
			}
			throw new Error('unexpected upstream ' + u);
		});
		const res = await call({ artist: 'Drake', title: "God's Plan" });
		const text = await res.text();
		expect(text).not.toContain(TOKEN);
		const body = JSON.parse(text);
		expect(body.status).toBe('ok');
		expect(body.song.url).toBe('https://genius.com/Drake-gods-plan-lyrics');
		expect(body.referents[0].annotations[0]).toEqual({ body: 'Drake on restraint.', verified: true, votes: 9 });
		const urls = fetchMock.mock.calls.map((c) => String(c[0]));
		expect(urls.every((u) => /^https:\/\/api\.genius\.com\/(search|referents)\?/.test(u))).toBe(true);
		expect(urls.some((u) => u.includes('text_format=plain'))).toBe(true);
		expect(urls.every((u) => !u.includes(TOKEN))).toBe(true);
		const init = fetchMock.mock.calls[0][1] as RequestInit;
		expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
	});

	it('no confident hit → not-found with the deep link', async () => {
		fetchMock.mockResolvedValue(ok({ response: { hits: [{ type: 'song', result: { id: 1, title: 'Other', url: 'https://genius.com/o', primary_artist: { name: 'Else' } } }] } }));
		const body = (await (await call({ artist: 'Pink Guy', title: 'Hang Yourself' })).json()) as Body;
		expect(body.status).toBe('not-found');
		expect(body.searchUrl).toContain('Pink%20Guy');
	});

	it('upstream failure → 200 error + deep link (never a broken pane)', async () => {
		fetchMock.mockRejectedValue(new Error('network'));
		const res = await call({ artist: 'Drake', title: "God's Plan" });
		expect(res.status).toBe(200);
		const body = (await res.json()) as Body;
		expect(body.status).toBe('error');
		expect(body.searchUrl).toBeTruthy();
	});
	it('pages through ALL referents (quick-261213-geniusshow): a full page 1 fetches page 2', async () => {
		const pageOf = (from: number, n: number) => ({
			response: {
				referents: Array.from({ length: n }, (_, i) => ({
					id: from + i,
					fragment: 'line ' + (from + i),
					url: 'https://genius.com/' + (from + i),
					annotations: [{ body: { plain: 'note ' + (from + i) }, verified: false, votes_total: 1 }]
				}))
			}
		});
		fetchMock.mockImplementation(async (u: string) => {
			if (u.startsWith('https://api.genius.com/search')) {
				return ok({ response: { hits: [{ type: 'song', result: { id: 42, title: 'Big Song', url: 'https://genius.com/big', primary_artist: { name: 'Drake' } } }] } });
			}
			if (u.includes('page=1')) return ok(pageOf(1, 50));
			if (u.includes('page=2')) return ok(pageOf(51, 3));
			throw new Error('unexpected upstream ' + u);
		});
		const body = (await (await call({ artist: 'Drake', title: 'Big Song' })).json()) as Body;
		expect(body.status).toBe('ok');
		expect(body.referents).toHaveLength(53);
		expect(body.referents[52].id).toBe(53);
	});
});
