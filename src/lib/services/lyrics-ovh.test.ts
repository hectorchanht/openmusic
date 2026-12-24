import { describe, it, expect, vi, beforeEach } from 'vitest';

// quick-261206-lovh — client service: never-throw, cache/TTL (hits and misses cached, transient
// failures NOT cached), and the plain → estimated-LRC shaping the display parser can render.

vi.mock('$lib/services/api-base', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '$lib/services/api-base';
import { lyricsOvhPlain, lyricsOvhLrc, plainToEstimatedLrc } from './lyrics-ovh';
import { __clearSearchCache } from './ttl-cache';
import { parseLRC } from './lrc';

const mockApi = vi.mocked(apiFetch);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
	mockApi.mockReset();
	__clearSearchCache();
});

describe('lyricsOvhPlain', () => {
	it('hit → text, and the second call is served from cache', async () => {
		mockApi.mockResolvedValue(json(200, { lyrics: 'one\ntwo' }));
		expect(await lyricsOvhPlain('Coldplay', 'Yellow')).toBe('one\ntwo');
		expect(await lyricsOvhPlain('coldplay', 'YELLOW')).toBe('one\ntwo');
		expect(mockApi).toHaveBeenCalledTimes(1);
		expect(String(mockApi.mock.calls[0][0])).toBe('/api/lyrics-ovh?artist=Coldplay&title=Yellow');
	});

	it('queries primary artist + bare title; Clean/Explicit cache separately', async () => {
		mockApi.mockResolvedValue(json(200, { lyrics: 'la' }));
		await lyricsOvhPlain('Kendrick Lamar · Rihanna', 'LOYALTY. (Clean)');
		expect(String(mockApi.mock.calls[0][0])).toBe(
			'/api/lyrics-ovh?artist=Kendrick+Lamar&title=LOYALTY.'
		);
		await lyricsOvhPlain('Kendrick Lamar', 'LOYALTY. (Explicit)');
		expect(mockApi).toHaveBeenCalledTimes(2); // different version → no shared cache entry
	});

	it('miss → null, also cached (no re-ask within the TTL)', async () => {
		mockApi.mockResolvedValue(json(200, { lyrics: null }));
		expect(await lyricsOvhPlain('a', 'b')).toBeNull();
		expect(await lyricsOvhPlain('a', 'b')).toBeNull();
		expect(mockApi).toHaveBeenCalledTimes(1);
	});

	it('502 → null and NOT cached (next call retries)', async () => {
		mockApi.mockResolvedValueOnce(json(502, { lyrics: null }));
		mockApi.mockResolvedValueOnce(json(200, { lyrics: 'back' }));
		expect(await lyricsOvhPlain('a', 'b')).toBeNull();
		expect(await lyricsOvhPlain('a', 'b')).toBe('back');
		expect(mockApi).toHaveBeenCalledTimes(2);
	});

	it('fetch rejection (timeout/abort) → null, never throws, not cached', async () => {
		mockApi.mockRejectedValueOnce(new DOMException('t', 'TimeoutError'));
		mockApi.mockResolvedValueOnce(json(200, { lyrics: 'ok' }));
		expect(await lyricsOvhPlain('a', 'b')).toBeNull();
		expect(await lyricsOvhPlain('a', 'b')).toBe('ok');
	});

	it('aborted signal or blank names → null without a fetch', async () => {
		const ac = new AbortController();
		ac.abort();
		expect(await lyricsOvhPlain('a', 'b', ac.signal)).toBeNull();
		expect(await lyricsOvhPlain('', 'b')).toBeNull();
		expect(mockApi).not.toHaveBeenCalled();
	});
});

describe('plainToEstimatedLrc / lyricsOvhLrc', () => {
	it('spreads lines evenly over the duration and parseLRC renders every line', () => {
		const lrc = plainToEstimatedLrc('one\n\ntwo\nthree\nfour', 200);
		const lines = parseLRC(lrc);
		expect(lines.map((l) => l.text)).toEqual(['one', 'two', 'three', 'four']);
		expect(lines.map((l) => l.time)).toEqual([0, 50, 100, 150]);
	});

	it('unknown duration still yields renderable, increasing stamps', () => {
		const lines = parseLRC(plainToEstimatedLrc('a\nb\nc', 0));
		expect(lines).toHaveLength(3);
		expect(lines[1].time).toBeGreaterThan(lines[0].time);
	});

	it('blank text → empty string', () => {
		expect(plainToEstimatedLrc(' \n\n ', 100)).toBe('');
	});

	it('lyricsOvhLrc: hit → LRC, miss → null', async () => {
		mockApi.mockResolvedValueOnce(json(200, { lyrics: 'x\ny' }));
		expect(parseLRC((await lyricsOvhLrc('a', 'b', 10)) ?? '')).toHaveLength(2);
		mockApi.mockResolvedValueOnce(json(200, { lyrics: null }));
		expect(await lyricsOvhLrc('c', 'd', 10)).toBeNull();
	});
});
