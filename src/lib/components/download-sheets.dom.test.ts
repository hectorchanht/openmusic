// DOWNLOAD-SHEETS-GATE: the ✓ of a downloaded song is a way to delete it, never without a confirm, and a
// hold on the control picks the source. Real control, real sheet, real library; no bytes, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import DownloadControl from './DownloadControl.svelte';
import RemoveDownloadSheet from './RemoveDownloadSheet.svelte';
import { t } from '$lib/i18n';
import { blobStore } from '$lib/services/blob-store';
import type { Track } from '$lib/sources/types';
import { downloadSheets } from '$lib/stores/download-sheets.svelte';
import { downloads } from '$lib/stores/downloads.svelte';
import { library } from '$lib/stores/library.svelte';

const song = (uid: string, title = 'Hello') =>
	({ uid, source: uid.split(':')[0], songid: uid.split(':')[1], title, artist: 'Adele', album: '', cover: null, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 }) as unknown as Track;
const kuwo = song('kuwo:1');
const live = song('qq:2', 'Hello (Live)');

let host: HTMLElement;
let apps: ReturnType<typeof mount>[];
let deleted: string[];
const control = (track: Track) => {
	apps.push(mount(DownloadControl, { target: host, props: { track } }));
	flushSync();
	return host.querySelector<HTMLElement>('.dc')!;
};
const click = (el: Element | null | undefined) => {
	if (!el) throw new Error('nothing to click');
	(el as HTMLElement).click();
	flushSync();
};
const sheet = () => host.querySelector('[role="dialog"]');
const button = (label: string) => [...host.querySelectorAll('[role="dialog"] button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label);

beforeEach(() => {
	apps = [];
	deleted = [];
	vi.spyOn(blobStore, 'del').mockImplementation(async (uid) => void deleted.push(uid));
	vi.spyOn(blobStore, 'stat').mockResolvedValue(null);
	vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, currentTime: 0, set onfinish(f: () => void) { f?.(); } }) as unknown as Animation);
	host = document.body.appendChild(document.createElement('div'));
	library.downloads = [kuwo, song('netease:3', 'Someone Like You')];
	apps.push(mount(RemoveDownloadSheet, { target: host }));
	flushSync();
});
afterEach(async () => {
	downloadSheets.removing = downloadSheets.picking = null;
	flushSync();
	for (const a of apps) await unmount(a);
	host.remove();
	library.downloads = [];
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('DOWNLOAD-SHEETS-GATE', () => {
	it('the ✓ asks first: cancel keeps the song, Remove takes the record and the file', () => {
		const tick = control(kuwo);
		click(tick);
		expect(sheet()).not.toBeNull();
		click(button(t('tags.cancel')));
		expect(library.isDownloaded(kuwo.uid)).toBe(true);
		expect(deleted).toEqual([]);

		click(tick);
		click(button(t('menu.removeDownloadAction')));
		expect(library.downloads.map((d) => d.uid)).toEqual(['netease:3']);
		expect(deleted).toEqual([kuwo.uid]);
		expect(downloadSheets.removing).toBeNull();
		expect(host.querySelector('.dc')!.classList.contains('downloaded')).toBe(false);
	});

	it('a song saved in two versions lists both by name, and removes one or all', () => {
		library.downloads = [live, ...library.downloads];
		const done = vi.fn();
		downloadSheets.openRemove(kuwo, done);
		flushSync();
		expect([...host.querySelectorAll('[role="dialog"] li')].map((li) => li.textContent?.includes('Live'))).toEqual([false, true]);
		click(host.querySelector('[role="dialog"] li button')); // its own copy is listed first
		expect(deleted).toEqual([kuwo.uid]);
		expect(done).not.toHaveBeenCalled();
		expect(host.querySelectorAll('[role="dialog"] li')).toHaveLength(1);

		library.downloads = [kuwo, ...library.downloads];
		flushSync();
		click(button(t('menu.removeDownloadAll')));
		expect(library.downloads.map((d) => d.uid)).toEqual(['netease:3']);
		expect(done).toHaveBeenCalledOnce();
	});

	it("an imported file is the user's own: its ✓ is not a button, and it is never listed as a copy", () => {
		const mine = song('device:9');
		library.downloads = [mine, kuwo];
		expect(library.downloadedCopiesOf(kuwo).map((d) => d.uid)).toEqual([kuwo.uid]);
		expect(control(mine).tagName).toBe('SPAN');
	});

	it.each([['not downloaded', song('kuwo:7', 'Skyfall')], ['downloaded', kuwo]])('a hold on a song %s picks the source, and does nothing else', async (_, track) => {
		vi.useFakeTimers();
		const enqueue = vi.spyOn(downloads, 'enqueue').mockResolvedValue('saved');
		const el = control(track);
		el.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { clientX: 0, clientY: 0 }));
		await vi.advanceTimersByTimeAsync(500);
		el.dispatchEvent(new Event('pointerup', { bubbles: true }));
		click(el); // the click a finger leaves behind
		expect(downloadSheets.picking?.track.uid).toBe(track.uid);
		expect(downloadSheets.removing).toBeNull();
		expect(enqueue).not.toHaveBeenCalled();
	});
});
