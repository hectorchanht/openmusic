// RECONCILE-GATE (canon H2): a tick never stands for a download whose file is gone, on any surface.
import { mount, unmount } from 'svelte';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', async (orig) => ({ ...(await orig<object>()), browser: true }));
const has = vi.hoisted(() => vi.fn<(uid: string) => Promise<boolean>>());
vi.mock('$lib/services/blob-store', () => ({ blobStore: { has, del: vi.fn(async () => {}), get: vi.fn(async () => null) } }));
import { library } from './library.svelte';
import DownloadControl from '$lib/components/DownloadControl.svelte';

const mk = (n: number): Track =>
	({ uid: `kuwo:${n}`, source: 'kuwo', songid: String(n), title: `Song ${n}`, artist: 'A', album: '', cover: null, audioUrl: null, detailsLoaded: false }) as Track;

const { mem, storage } = memStorage();
vi.stubGlobal('localStorage', storage);

beforeEach(() => {
	library.downloads = [mk(1), mk(2)];
	library.unavailable = new Set();
	library.missing = new Set();
	has.mockReset().mockImplementation(async (uid) => uid !== 'kuwo:2');
});
afterEach(() => (document.body.innerHTML = ''));

describe('RECONCILE-GATE library.reconcileDownloads', () => {
	it('a row loses its tick when its file is gone, keeps its place in the list, and the present one keeps its tick', async () => {
		const rows = [1, 2].map((n) => {
			const target = document.body.appendChild(document.createElement('div'));
			return { target, app: mount(DownloadControl, { target, props: { track: mk(n) } }) };
		});
		await vi.waitFor(() => expect(rows[1].target.innerHTML).toBeTruthy());
		const ticked = rows[1].target.innerHTML;
		await library.reconcileDownloads();
		await vi.waitFor(() => expect(rows[1].target.innerHTML).not.toBe(ticked));
		expect(library.isUnavailable('kuwo:1')).toBe(false);
		expect(library.isUnavailable('kuwo:2')).toBe(true);
		expect(library.downloads).toHaveLength(2);
		for (const r of rows) unmount(r.app);
	});

	it('the answer is never stored, and a file that is back clears it', async () => {
		await library.reconcileDownloads();
		library.markUnavailable('kuwo:1'); // a stored mark, so the whole library is written
		expect(mem.get('openmusic:library:v1')).toContain('"unavailable":["kuwo:1"]');
		has.mockResolvedValue(true);
		await library.reconcileDownloads();
		expect(library.isUnavailable('kuwo:2')).toBe(false);
	});

	it('a file saved while the pass runs is not called missing', async () => {
		let answer = (_: boolean) => {};
		has.mockImplementation((uid) => (uid === 'kuwo:2' ? new Promise((r) => (answer = r)) : Promise.resolve(true)));
		const pass = library.reconcileDownloads();
		expect(library.reconcileDownloads()).toBe(pass);
		library.clearUnavailable('kuwo:2'); // what a saved download calls
		answer(false);
		await pass;
		expect(library.isUnavailable('kuwo:2')).toBe(false);
	});

	it('the app shell asks at launch and the Downloads tab asks again', () => {
		for (const p of ['src/routes/(app)/+layout.svelte', 'src/routes/(app)/library/+page.svelte'])
			expect(readFileSync(p, 'utf8'), p).toContain('library.reconcileDownloads()');
	});
});
