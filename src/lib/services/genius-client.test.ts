import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('./api-base', () => ({ apiFetch: vi.fn() }));
import { loadMeanings, __resetMeaningsMemo } from './genius-client';

// GENIUS-MEANINGS client seam: FAILS if a failure can reach the pane as a throw / blank instead
// of { status: 'error', searchUrl }, or if a good result is re-fetched every open.
const res = (ok: boolean, body: unknown) => ({ ok, json: async () => body }) as unknown as Response;

beforeEach(() => __resetMeaningsMemo());

describe('GENIUS-MEANINGS: loadMeanings', () => {
	it('passes the edge result through and memoises it', async () => {
		const f = vi.fn().mockResolvedValue(res(true, { status: 'unconfigured', searchUrl: 'u' }));
		expect((await loadMeanings('A', 'B', f)).status).toBe('unconfigured');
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
