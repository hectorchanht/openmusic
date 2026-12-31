import { beforeEach, describe, expect, it } from 'vitest';
import { resetRates, takeRate } from './rate-limit';

const W = [{ seconds: 60, max: 10 }, { seconds: 3600, max: 15 }];
const T0 = Date.UTC(2027, 0, 1);
function edge() {
	const m = new Map<string, string>();
	return { match: async (r: Request) => (m.has(r.url) ? new Response(m.get(r.url)) : undefined), put: async (r: Request, a: Response) => void m.set(r.url, await a.text()) };
}
beforeEach(resetRates);

describe('takeRate', () => {
	it('allows up to the limit, then names the wait, per client', async () => {
		expect(await takeRate('t', 'a', 10, W, null, T0)).toBe(0);
		expect(await takeRate('t', 'a', 1, W, null, T0 + 20_000)).toBe(40);
		expect(await takeRate('t', 'b', 1, W, null, T0)).toBe(0);
	});

	it('a new window starts clean, and the longer window still holds', async () => {
		await takeRate('t', 'a', 10, W, null, T0);
		expect(await takeRate('t', 'a', 5, W, null, T0 + 60_000)).toBe(0);
		expect(await takeRate('t', 'a', 1, W, null, T0 + 120_000)).toBe(3480);
	});

	it('a burst in one isolate cannot pass the limit together', async () => {
		const all = await Promise.all(Array.from({ length: 30 }, () => takeRate('t', 'a', 1, W, edge(), T0)));
		expect(all.filter((s) => s === 0)).toHaveLength(10);
	});

	it('another isolate sees the count through the edge cache', async () => {
		const shared = edge();
		await takeRate('t', 'a', 10, W, shared, T0);
		resetRates();
		expect(await takeRate('t', 'a', 1, W, shared, T0)).toBeGreaterThan(0);
	});

	it('no client id or a broken cache never blocks', async () => {
		const broken = { match: async () => Promise.reject(new Error('x')), put: async () => Promise.reject(new Error('x')) };
		expect(await takeRate('t', null, 99, W, null)).toBe(0);
		expect(await takeRate('t', 'a', 1, W, broken)).toBe(0);
	});
});
