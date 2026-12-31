import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, type ArtistAbout } from './+server';

const entity = {
	labels: { en: { value: 'Adele' }, zh: { value: '愛黛兒' } },
	aliases: { en: [{ value: 'Adele Adkins' }] },
	sitelinks: { enwiki: { title: 'Adele' }, zhwiki: { title: '愛黛兒' } },
	claims: { P136: [{ mainsnak: { datavalue: { value: { id: 'Q131272' } } } }] }
};
let calls: string[] = [];
function upstream(over: Record<string, unknown> = {}, extract = 'Adele ( ; born 1988) is a singer. ' + 'She sang. '.repeat(60)) {
	calls = [];
	vi.stubGlobal('fetch', vi.fn(async (u: string) => {
		calls.push(u);
		const url = new URL(u);
		const kind = url.hostname.endsWith('wikipedia.org') ? 'wiki' : url.searchParams.get('list') ? 'search'
			: url.searchParams.get('props') === 'labels' ? 'labels' : 'entity';
		const body = kind in over ? over[kind] : {
			search: { query: { search: [{ title: 'Q23215' }] } },
			entity: { entities: { Q23215: entity } },
			labels: { entities: { Q131272: { labels: { en: { value: 'soul music' } } } } },
			wiki: { query: { pages: [{ extract }] } }
		}[kind];
		return new Response(JSON.stringify(body), { status: body ? 200 : 404 });
	}));
}
const get = async (qs: string) => {
	const url = new URL(`https://openmusic.lol/api/artist-about?${qs}`);
	const res = await GET({ url, request: new Request(url) } as unknown as Parameters<typeof GET>[0]);
	return { body: (await res.json()) as ArtistAbout, cache: res.headers.get('cache-control') };
};
afterEach(() => vi.unstubAllGlobals());

describe('/api/artist-about', () => {
	it('finds the artist by id and gives name, genres and a short intro with its source', async () => {
		upstream();
		const { body, cache } = await get('deezer=75798&lang=en');
		expect(decodeURIComponent(calls[0])).toContain('haswbstatement:P2722=75798');
		expect(body).toMatchObject({ name: 'Adele', names: ['Adele', '愛黛兒', 'Adele Adkins'], tags: ['soul music'], bioUrl: 'https://en.wikipedia.org/wiki/Adele' });
		expect(body.bio).toMatch(/^Adele \(born 1988\) is a singer\. .*\.$/);
		expect(body.bio!.length).toBeLessThanOrEqual(420);
		expect(cache).toContain('max-age');
	});
	it('reads the Chinese article in the reader\'s script, and English when there is none', async () => {
		upstream();
		expect((await get('deezer=1&lang=zh-Hant')).body.bioUrl).toBe('https://zh.wikipedia.org/wiki/' + encodeURIComponent('愛黛兒'));
		expect(calls.some((u) => u.includes('variant=zh-hk'))).toBe(true);
		expect((await get('deezer=1&lang=fr')).body.bioUrl).toBe('https://en.wikipedia.org/wiki/Adele');
	});
	it('a failed upstream is empty and not cached', async () => {
		upstream({ wiki: undefined });
		expect(await get('deezer=1')).toEqual({ body: { name: null, names: [], tags: [], bio: null, bioUrl: null }, cache: null });
	});
	it('refuses ids and languages that could change the upstream address', async () => {
		upstream();
		await get('deezer=1%7CP31%3DQ5');
		await get('mbid=..%2F..');
		expect(calls).toEqual([]);
		await get('deezer=1&lang=evil.com%2F');
		expect(calls.every((u) => /^https:\/\/(www\.wikidata|en\.wikipedia)\.org\//.test(u))).toBe(true);
	});
});
