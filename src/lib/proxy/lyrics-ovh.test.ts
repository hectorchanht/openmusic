import { describe, it, expect, vi } from 'vitest';
import { fetchLyricsOvh, normalizeLyricsOvh, lyricsOvhUrl, LYRICS_OVH_MAX_CHARS } from './lyrics-ovh';

// quick-261206-lovh — the edge helper's three outcomes. These FAIL if a 404 stops being a
// cacheable miss, or a 5xx/timeout starts being cached as one. NO live network.

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchLyricsOvh', () => {
	it('hit: 200 with lyrics → hit, normalized', async () => {
		const f = vi.fn(async () => json(200, { lyrics: 'Look at the stars\r\nLook how they shine\r\n' }));
		const r = await fetchLyricsOvh('Coldplay', 'Yellow', f as unknown as typeof fetch);
		expect(r).toEqual({ kind: 'hit', lyrics: 'Look at the stars\nLook how they shine' });
		expect(String((f.mock.calls[0] as unknown[])[0])).toBe('https://api.lyrics.ovh/v1/Coldplay/Yellow');
	});

	it('no result: 404 → miss (cacheable)', async () => {
		const f = vi.fn(async () => json(404, { error: 'No lyrics found' }));
		expect(await fetchLyricsOvh('zz', 'nope', f as unknown as typeof fetch)).toEqual({ kind: 'miss' });
	});

	it('empty lyrics string → miss', async () => {
		const f = vi.fn(async () => json(200, { lyrics: '   \n ' }));
		expect(await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'miss' });
	});

	it('error response: 5xx / 429 → error (never cached as a miss)', async () => {
		for (const status of [500, 503, 429]) {
			const f = vi.fn(async () => json(status, {}));
			expect(await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'error' });
		}
	});

	it('non-JSON body → error', async () => {
		const f = vi.fn(async () => new Response('<html>', { status: 200 }));
		expect(await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'error' });
	});

	it('timeout: aborts at the deadline → error, never throws', async () => {
		const f = vi.fn(
			(_u: string, init?: RequestInit) =>
				new Promise<Response>((_res, rej) => {
					init?.signal?.addEventListener('abort', () => rej(new DOMException('timeout', 'TimeoutError')));
				})
		);
		const r = await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch, 20);
		expect(r).toEqual({ kind: 'error' });
	});

	it('network throw → error', async () => {
		const f = vi.fn(async () => {
			throw new TypeError('fetch failed');
		});
		expect(await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'error' });
	});

	it('blank artist or title → miss without calling upstream', async () => {
		const f = vi.fn();
		expect(await fetchLyricsOvh('', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'miss' });
		expect(await fetchLyricsOvh('a', '  ', f as unknown as typeof fetch)).toEqual({ kind: 'miss' });
		expect(f).not.toHaveBeenCalled();
	});

	it('oversized body → miss (junk guard)', async () => {
		const f = vi.fn(async () => json(200, { lyrics: 'x'.repeat(LYRICS_OVH_MAX_CHARS + 1) }));
		expect(await fetchLyricsOvh('a', 'b', f as unknown as typeof fetch)).toEqual({ kind: 'miss' });
	});
});

describe('lyricsOvhUrl / normalizeLyricsOvh', () => {
	it('encodes artist/title as path segments only (no path traversal)', () => {
		expect(lyricsOvhUrl('AC/DC', '../x?y')).toBe('https://api.lyrics.ovh/v1/AC%2FDC/..%2Fx%3Fy');
	});

	it('drops the French header line and collapses blank runs', () => {
		const raw = 'Paroles de la chanson Yellow par Coldplay\r\nLine one  \r\n\r\n\r\n\r\nLine two\n';
		expect(normalizeLyricsOvh(raw)).toBe('Line one\n\nLine two');
	});
});
