import { describe, it, expect, vi, afterEach } from 'vitest';
import { GET } from './+server';

// coverage-burn 2026-12-08: /api/archive/search had no route test (only the pure helpers in
// $lib/proxy/archive are tested). Pins the two-call flatten (advancedsearch → metadata/<id>), the
// page clamp, creator joining, the per-item isolation (one dead item never sinks the page), and
// the malformed-body → empty posture. edgeCache() is null under node. Global fetch is stubbed —
// NO live network.

function event(qs: string): any {
	return {
		url: new URL(`http://localhost/api/archive/search?${qs}`),
		request: { headers: { get: () => null } }
	};
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const MP3 = (name: string, title?: string) => ({
	name,
	format: 'VBR MP3',
	source: 'derivative',
	title,
	length: '180.5',
	size: '1000'
});

type Handler = (u: string) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
	const f = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
	vi.stubGlobal('fetch', f);
	return f;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('GET /api/archive/search', () => {
	it('returns empty rows without any upstream call for a blank keyword', async () => {
		const f = stubFetch(() => json({}));
		const res = await GET(event('keyword=%20%20'));
		expect(await res.json()).toEqual({ rows: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('flattens each item into playable track rows with item metadata', async () => {
		stubFetch((u) => {
			if (u.includes('advancedsearch.php'))
				return json({
					response: {
						docs: [
							{ identifier: 'gd1977', title: 'Live 1977', creator: ['Grateful Dead', ''], year: 1977 }
						]
					}
				});
			if (u.includes('/metadata/gd1977'))
				return json({
					metadata: { title: 'Cornell 77' },
					files: [MP3('d1t01.mp3', 'New Minglewood Blues'), { name: 'cover.jpg', format: 'JPEG' }]
				});
			throw new Error('unexpected ' + u);
		});
		const body = (await (await GET(event('keyword=grateful%20dead'))).json()) as { rows: any[] };
		expect(body.rows).toHaveLength(1);
		expect(body.rows[0]).toMatchObject({
			identifier: 'gd1977',
			file: 'd1t01.mp3',
			itemTitle: 'Cornell 77', // metadata title wins over the search doc title
			creator: 'Grateful Dead', // array creator joined, blanks dropped
			year: 1977
		});
	});

	it('builds an encoded mediatype:audio query and clamps page into 1..50', async () => {
		const f = stubFetch(() => json({ response: { docs: [] } }));
		await GET(event('keyword=a%26b&page=999'));
		const u = String((f.mock.calls[0] as unknown[])[0]);
		expect(u).toContain('q=mediatype%3Aaudio');
		expect(u).not.toContain('a&b'); // the raw & never splits the query string
		expect(u).toContain('page=50');
		expect(u).toContain('rows=10');

		f.mockClear();
		await GET(event('keyword=x&page=-4'));
		expect(String((f.mock.calls[0] as unknown[])[0])).toContain('page=1');
	});

	it('skips a doc with no identifier and isolates a failing item', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		stubFetch((u) => {
			if (u.includes('advancedsearch.php'))
				return json({
					response: { docs: [{ title: 'no id' }, { identifier: 'dead' }, { identifier: 'ok', creator: 'Solo' }] }
				});
			if (u.includes('/metadata/dead')) throw new Error('boom');
			if (u.includes('/metadata/ok')) return json({ files: [MP3('a.mp3')] });
			throw new Error('unexpected ' + u);
		});
		const p = GET(event('keyword=x'));
		await vi.runAllTimersAsync(); // skip the dead item's retry backoff
		const body = (await (await p).json()) as { rows: any[] };
		expect(body.rows.map((r: { identifier: string }) => r.identifier)).toEqual(['ok']);
		expect(body.rows[0].creator).toBe('Solo');
		expect(body.rows[0].year).toBeNull();
	});

	it('caps rows per item at 40 (a box set must not flood the page)', async () => {
		const files = Array.from({ length: 60 }, (_, i) => MP3(`t${String(i).padStart(2, '0')}.mp3`));
		stubFetch((u) =>
			u.includes('advancedsearch.php')
				? json({ response: { docs: [{ identifier: 'box' }] } })
				: json({ files })
		);
		const body = (await (await GET(event('keyword=box'))).json()) as { rows: any[] };
		expect(body.rows).toHaveLength(40);
	});

	it('returns empty rows when the search body has no docs array', async () => {
		stubFetch(() => json({ error: 'bad query' }));
		const res = await GET(event('keyword=x'));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ rows: [] });
	});

	it('yields no rows for an item whose metadata has no files array', async () => {
		stubFetch((u) =>
			u.includes('advancedsearch.php')
				? json({ response: { docs: [{ identifier: 'empty' }] } })
				: json({ metadata: { title: 'x' } })
		);
		const body = (await (await GET(event('keyword=x'))).json()) as { rows: any[] };
		expect(body.rows).toEqual([]);
	});
});
