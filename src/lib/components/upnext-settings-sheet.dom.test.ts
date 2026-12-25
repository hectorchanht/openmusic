import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import UpNextSettingsSheet from './UpNextSettingsSheet.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { PACK_CONTEXTS } from '$lib/config/defaults';

// quick-261224-pou35 (B6/B7) — the moved controls WORK from their new home: a real tap writes the
// same store field the queue logic reads.
describe('POU-GATE UpNextSettingsSheet taps reach the settings store', () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount>;
	let closed = 0;
	beforeEach(() => {
		settings.resetPlayback();
		closed = 0;
		host = document.createElement('div');
		document.body.appendChild(host);
		app = mount(UpNextSettingsSheet, { target: host, props: { open: true, onclose: () => closed++ } });
		flushSync();
	});
	afterEach(async () => {
		await unmount(app);
		host.remove();
		settings.resetPlayback();
	});
	const tapUnpressed = (root: Element) => {
		const btn = root.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
		if (!btn) throw new Error('no unselected option');
		btn.click();
		flushSync();
	};

	it('the tap choice flips', () => {
		const before = settings.tapUpnext;
		tapUnpressed(host.querySelector('.seg')!);
		expect(settings.tapUpnext).not.toBe(before);
	});

	it('every context row flips its own effective mode', () => {
		const rows = [...host.querySelectorAll<HTMLElement>('[data-upnext-ctx]')];
		expect(rows).toHaveLength(10);
		for (const row of rows) {
			const ctx = row.dataset.upnextCtx as Parameters<typeof settings.upnextModeForKey>[0];
			const before = settings.upnextModeForKey(ctx);
			tapUnpressed(row);
			expect(settings.upnextModeForKey(ctx), ctx).not.toBe(before);
		}
	});

	it('the pack row clears per-pack leftovers', () => {
		settings.upnextPerContext = { ...settings.upnextPerContext, [PACK_CONTEXTS[1]]: 'generated' };
		tapUnpressed(host.querySelector('[data-upnext-ctx="pack"]')!);
		for (const p of PACK_CONTEXTS) expect(settings.upnextPerContext[p]).toBeUndefined();
	});

	it('the close button closes', () => {
		host.querySelector<HTMLButtonElement>('.x')!.click();
		expect(closed).toBe(1);
	});
});
