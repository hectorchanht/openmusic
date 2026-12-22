// openmusic-download-centre addendum 3 seam: ONE ledger for playback AND downloads.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { trafficLedger, withProviderSlot } from './shared';

describe('the shared provider ledger (playback + downloads, one capacity picture)', () => {
	beforeEach(() => trafficLedger.__reset());

	it('an in-flight play holds a slot the download lane can see: downloads yield (playback reserve)', async () => {
		let release!: () => void;
		const play = withProviderSlot('kuwo', 'playback', () => new Promise<string>((r) => (release = () => r('ok'))));
		expect(trafficLedger.activeOn('kuwo')).toBe(1);
		// cap 2, one play in flight, reserve 1 → the download lane has no slot on kuwo now
		expect(trafficLedger.canAdmit('kuwo', 'download')).toBe(false);
		release();
		await play;
		expect(trafficLedger.activeOn('kuwo')).toBe(0);
		expect(trafficLedger.canAdmit('kuwo', 'download')).toBe(true);
	});

	it('a play is never blocked by downloads (it acquires even at cap)', async () => {
		trafficLedger.acquire('qq', 'download');
		trafficLedger.acquire('qq', 'playback');
		const v = await withProviderSlot('qq', 'playback', async () => 'played');
		expect(v).toBe('played');
	});

	it('play failures feed the same health memory the conductor ranks by; a no-audio answer does not', async () => {
		for (let i = 0; i < 3; i++) {
			await withProviderSlot('netease', 'playback', async () => {
				throw new Error('526');
			}).catch(() => {});
		}
		expect(trafficLedger.isOpen('netease')).toBe(true);
		for (let i = 0; i < 3; i++) {
			await withProviderSlot('joox', 'playback', async () => null, () => ({ ok: false, notFound: true }));
		}
		expect(trafficLedger.isOpen('joox')).toBe(false);
	});

	it('the player resolves through the playback lane and the conductor store through the same instance', () => {
		const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
		const player = read('../../stores/player.svelte.ts');
		expect(player.match(/withProviderSlot\(\s*\w+\.source,\s*'playback'/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
		expect(read('../../stores/downloads.svelte.ts')).toContain('ledger: trafficLedger');
		// no second ledger anywhere in app code
		expect(read('./shared.ts').match(/createLedger\(/g)?.length).toBe(1);
	});
});
