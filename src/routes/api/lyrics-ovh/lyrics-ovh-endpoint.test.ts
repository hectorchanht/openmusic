import { describe, it, expect, vi, afterEach } from 'vitest';
import { GET } from './+server';

// quick-261206-lovh — route contract: hit → 200 + 24h, miss → 200 {lyrics:null} + 6h, transient
// error → 502 with NO Cache-Control (so neither edge nor client pins it). fetchLyricsOvh mocked;
// edgeCache() is null under node, so the uncached path runs. NO live network.

vi.mock('$lib/proxy/lyrics-ovh', async (importOriginal) => {
	const orig = await importOriginal<typeof import('$lib/proxy/lyrics-ovh')>();
	return { ...orig, fetchLyricsOvh: vi.fn() };
});
import { fetchLyricsOvh } from '$lib/proxy/lyrics-ovh';
const mockFetch = vi.mocked(fetchLyricsOvh);

afterEach(() => mockFetch.mockReset());

function event(qs: string): any {
	return { url: new URL(`http://localhost/api/lyrics-ovh?${qs}`), request: { headers: { get: () => null } } };
}

describe('GET /api/lyrics-ovh', () => {
	it('hit → 200 {lyrics} cached 24h', async () => {
		mockFetch.mockResolvedValue({ kind: 'hit', lyrics: 'a\nb' });
		const res = await GET(event('artist=Coldplay&title=Yellow'));
		expect(res.status).toBe(200);
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400');
		expect(await res.json()).toEqual({ lyrics: 'a\nb' });
		expect(mockFetch).toHaveBeenCalledWith('Coldplay', 'Yellow');
	});

	it('miss → 200 {lyrics:null} cached 6h', async () => {
		mockFetch.mockResolvedValue({ kind: 'miss' });
		const res = await GET(event('artist=x&title=y'));
		expect(res.status).toBe(200);
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=21600');
		expect(await res.json()).toEqual({ lyrics: null });
	});

	it('transient error → 502, no Cache-Control', async () => {
		mockFetch.mockResolvedValue({ kind: 'error' });
		const res = await GET(event('artist=x&title=y'));
		expect(res.status).toBe(502);
		expect(res.headers.get('Cache-Control')).toBeNull();
		expect(await res.json()).toEqual({ lyrics: null });
	});

	it('missing artist or title → {lyrics:null} without an upstream call', async () => {
		const res = await GET(event('artist=x'));
		expect(await res.json()).toEqual({ lyrics: null });
		expect(mockFetch).not.toHaveBeenCalled();
	});
});
