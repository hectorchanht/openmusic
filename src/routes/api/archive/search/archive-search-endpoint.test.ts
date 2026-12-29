import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';
import { GET } from './+server';

// The per-item half of /api/archive/search: search-routes-endpoint.test.ts only answers it with zero
// items, so the metadata fan-out that builds every row had never run under test.

useAutoAdvancingTimers();

const put = vi.fn(async () => {});
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
let asked: string[] = [];

function upstream(docs: unknown[], item: (id: string) => Response) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (u: string) => {
			asked.push(u);
			const id = u.split('/metadata/')[1];
			return id === undefined ? json({ response: { docs } }) : item(decodeURIComponent(id));
		})
	);
}
async function search() {
	const url = new URL('https://openmusic.lol/api/archive/search?keyword=dead');
	const res = (await GET({ url, request: new Request(url) } as never)) as Response;
	expect(res.status).toBe(200);
	return ((await res.json()) as { rows: Record<string, unknown>[] }).rows;
}
const mp3 = (name: string) => ({ name, format: 'VBR MP3', title: name, length: '61.4', size: '900' });

beforeEach(() => {
	asked = [];
	put.mockClear();
	vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
});
afterEach(() => vi.unstubAllGlobals());

describe('/api/archive/search — items to rows', () => {
	it('flattens every item, preferring its own metadata over the search row', async () => {
		upstream(
			[
				{ identifier: 'gd 77/x', title: 'search title', creator: 'search creator', year: 1977 },
				{ identifier: 'two', title: 'Two', creator: ['A', 'B'] }
			],
			(id) =>
				id === 'two'
					? json({ files: [mp3('b.mp3')] })
					: json({ metadata: { title: 'Cornell', creator: 'Dead' }, files: [mp3('a.mp3')] })
		);
		expect(await search()).toEqual([
			{ identifier: 'gd 77/x', file: 'a.mp3', title: 'a.mp3', itemTitle: 'Cornell', creator: 'Dead', year: 1977, lengthSec: 61, format: 'VBR MP3', size: 900 },
			{ identifier: 'two', file: 'b.mp3', title: 'b.mp3', itemTitle: 'Two', creator: 'A, B', year: null, lengthSec: 61, format: 'VBR MP3', size: 900 }
		]);
		expect(asked[1]).toBe('https://archive.org/metadata/gd%2077%2Fx');
	});

	it('one dead item does not sink the page; a row without an id is skipped', async () => {
		upstream([{ identifier: 'dead' }, {}, { identifier: 'ok' }], (id) =>
			id === 'ok' ? json({ files: [mp3('a.mp3')] }) : json({}, 404)
		);
		expect((await search()).map((r) => r.identifier)).toEqual(['ok']);
	});

	it('caps a box set at 40 rows', async () => {
		upstream([{ identifier: 'box' }], () => json({ files: Array.from({ length: 90 }, (_, i) => mp3(`${i}.mp3`)) }));
		expect(await search()).toHaveLength(40);
	});

	// BUG (reported, not fixed): when every metadata call fails (archive.org throttling the fan-out),
	// the empty page is cached as a real "no results" for an hour. `it.fails` turns red once fixed.
	it.fails('a page whose items all failed is not cached', async () => {
		upstream([{ identifier: 'a' }, { identifier: 'b' }], () => json({}, 503));
		await search();
		expect(put).not.toHaveBeenCalled();
	});
});
