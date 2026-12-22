import { describe, it, expect, vi, beforeEach } from 'vitest';

// The single consent gate in front of bulk rewrites of files the user owns — coverage burn
// 2026-12-21b. A false "granted" means writing to files Android never approved.

const { batch, platform } = vi.hoisted(() => ({ batch: vi.fn(), platform: { native: true } }));
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => platform.native },
	registerPlugin: () => ({ requestBatchWriteConsent: batch })
}));

import { requestDeviceWriteConsent } from './media-store';

beforeEach(() => {
	batch.mockReset();
	platform.native = true;
});

describe('requestDeviceWriteConsent', () => {
	it('asks once, for the device files only, and trusts a matching grant', async () => {
		batch.mockResolvedValue({ granted: true, count: 2 });
		expect(await requestDeviceWriteConsent(['device:1', 'netease:5', 'device:../2', 'device:7'])).toBe(true);
		expect(batch.mock.calls).toEqual([
			[
				{
					uris: ['content://media/external/audio/media/1', 'content://media/external/audio/media/7'],
					count: 2
				}
			]
		]);
	});

	it.each([
		['a denial', { granted: false, count: 1 }],
		['a grant whose count does not match', { granted: true, count: 0 }],
		['a grant with no count', { granted: true }],
		['an empty answer', undefined]
	])('%s is not consent', async (_name, answer) => {
		batch.mockResolvedValue(answer);
		expect(await requestDeviceWriteConsent(['device:1'])).toBe(false);
	});

	it('a bridge failure is not consent', async () => {
		batch.mockRejectedValue(new Error('precheck:count'));
		expect(await requestDeviceWriteConsent(['device:1'])).toBe(false);
	});

	it('nothing to ask (web, or no device files) → true with no dialog', async () => {
		expect(await requestDeviceWriteConsent(['qq:1'])).toBe(true);
		platform.native = false;
		expect(await requestDeviceWriteConsent(['device:1'])).toBe(true);
		expect(batch).not.toHaveBeenCalled();
	});
});
