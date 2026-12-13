import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('./api-base', () => ({ apiFetch: vi.fn() }));
import { loadMeanings, __resetMeaningsMemo } from './genius-client';

// GENIUS-MEANINGS client seam: FAILS if a failure can reach the pane as a throw / blank instead
// of { status: 'error', searchUrl }, or if a good result is re-fetched every open.
const res = (ok: boolean, body: unknown) => ({ ok, json: async () => body }) as unknown as Response;

beforeEach(() => __resetMeaningsMemo());

describe('GENIUS-MEANINGS: loadMeanings', () => {
	it('passes the edge result through and memoises it', async () => {
		const f = vi.fn().mockResolvedValue(res(true, { status: 'not-found', searchUrl: 'u' }));
		expect((await loadMeanings('A', 'B', f)).status).toBe('not-found');
		await loadMeanings('a', 'b', f);
		expect(f).toHaveBeenCalledTimes(1);
		expect(String(f.mock.calls[0][0])).toBe('/api/genius?artist=A&title=B');
	});
	it('network throw / non-2xx / junk body → error with the deep link, and is retried next time', async () => {
		const f = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(res(false, {})).mockResolvedValueOnce(res(true, null));
		for (let i = 0; i < 3; i++) {
			const r = await loadMeanings('Pink Guy', 'Hang Yourself', f);
			expect(r.status).toBe('error');
			expect(r.searchUrl).toContain('genius.com/search');
			await Promise.resolve();
		}
		expect(f).toHaveBeenCalledTimes(3);
	});
});

describe('GENIUS-MEANINGS: unconfigured is never memoised (quick-261213-geniusshow)', () => {
	it('re-asks next open, so a token provisioned mid-session shows without reload', async () => {
		const f = vi.fn()
			.mockResolvedValueOnce(res(true, { status: 'unconfigured', searchUrl: 'u' }))
			.mockResolvedValueOnce(res(true, { status: 'ok', song: { id: 1, title: 'B', artist: 'A', url: 'u' }, referents: [], searchUrl: 'u' }));
		expect((await loadMeanings('A', 'B', f)).status).toBe('unconfigured');
		await Promise.resolve();
		expect((await loadMeanings('A', 'B', f)).status).toBe('ok');
		expect(f).toHaveBeenCalledTimes(2);
	});
});
