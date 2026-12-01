// media-store — characterisation pins (Coverage Inventory gap G4, 2026-11-30).
//
// VERIFY result that justified this file: every consumer test (blob-store.test.ts,
// stores/device-import.svelte.test.ts, stores/retag-queue.svelte.test.ts) vi.mock's
// '$lib/services/media-store' wholesale, so the module's own logic never ran under test. The
// only logic this TS wrapper owns is `requestDeviceWriteConsent` (quick-261020-rtg) plus the
// plugin registration name; everything else is the Kotlin side's contract. These pin both.
//
// @capacitor/core is mocked: registerPlugin hands back a controllable stub and
// Capacitor.isNativePlatform is a switch, so the native branch is reachable in node.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	native: true,
	registeredName: '' as string,
	requestBatchWriteConsent: vi.fn(
		async (_o: { uris: string[]; count: number }): Promise<{ granted: boolean; count: number } | null> => ({
			granted: true,
			count: _o.count
		})
	)
}));

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => h.native },
	registerPlugin: (name: string) => {
		h.registeredName = name;
		return { requestBatchWriteConsent: h.requestBatchWriteConsent };
	}
}));

import { requestDeviceWriteConsent } from './media-store';

beforeEach(() => {
	h.native = true;
	h.requestBatchWriteConsent.mockReset();
	h.requestBatchWriteConsent.mockImplementation(async (o) => ({ granted: true, count: o.count }));
});

describe('media-store — plugin registration', () => {
	it("registers the hand-written Kotlin plugin under the exact name 'MediaStoreSaver'", () => {
		// The Kotlin class is @CapacitorPlugin(name = "MediaStoreSaver"); a rename on either side
		// silently turns every public-Music write into a not-implemented reject.
		expect(h.registeredName).toBe('MediaStoreSaver');
	});
});

describe('requestDeviceWriteConsent — nothing-to-ask short-circuits (true, no dialog)', () => {
	it('web build (not native) → true without touching the bridge', async () => {
		h.native = false;
		await expect(requestDeviceWriteConsent(['device:1'])).resolves.toBe(true);
		expect(h.requestBatchWriteConsent).not.toHaveBeenCalled();
	});

	it('empty uid list → true without a dialog', async () => {
		await expect(requestDeviceWriteConsent([])).resolves.toBe(true);
		expect(h.requestBatchWriteConsent).not.toHaveBeenCalled();
	});

	it('only unresolvable uids (non-device / non-numeric id) → true without a dialog', async () => {
		await expect(requestDeviceWriteConsent(['kuwo:123', 'device:abc'])).resolves.toBe(true);
		expect(h.requestBatchWriteConsent).not.toHaveBeenCalled();
	});
});

describe('requestDeviceWriteConsent — the batch dialog', () => {
	it('maps device uids to MediaStore content URIs, drops unresolvable ones, and sends its own count', async () => {
		await requestDeviceWriteConsent(['device:1', 'kuwo:9', 'device:42']);
		expect(h.requestBatchWriteConsent).toHaveBeenCalledTimes(1);
		expect(h.requestBatchWriteConsent).toHaveBeenCalledWith({
			uris: ['content://media/external/audio/media/1', 'content://media/external/audio/media/42'],
			count: 2
		});
	});

	it('granted with a matching echoed count → true', async () => {
		await expect(requestDeviceWriteConsent(['device:1', 'device:2'])).resolves.toBe(true);
	});

	it('granted:false (deny / dismiss / API < 30) → false', async () => {
		h.requestBatchWriteConsent.mockResolvedValue({ granted: false, count: 2 });
		await expect(requestDeviceWriteConsent(['device:1', 'device:2'])).resolves.toBe(false);
	});

	it('granted but the echoed count disagrees (bridge dropped the array) → false — never read as consent', async () => {
		h.requestBatchWriteConsent.mockResolvedValue({ granted: true, count: 1 });
		await expect(requestDeviceWriteConsent(['device:1', 'device:2'])).resolves.toBe(false);
	});

	it('granted with NO echoed count (old APK bridge) → false', async () => {
		h.requestBatchWriteConsent.mockResolvedValue({ granted: true } as unknown as { granted: boolean; count: number });
		await expect(requestDeviceWriteConsent(['device:1'])).resolves.toBe(false);
	});

	it('a null / empty resolve → false', async () => {
		h.requestBatchWriteConsent.mockResolvedValue(null);
		await expect(requestDeviceWriteConsent(['device:1'])).resolves.toBe(false);
	});

	it('a bridge reject (precheck:* or internal) → false, never throws', async () => {
		h.requestBatchWriteConsent.mockRejectedValue(new Error('precheck:count-mismatch'));
		await expect(requestDeviceWriteConsent(['device:1'])).resolves.toBe(false);
	});
});
