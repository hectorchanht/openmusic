import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TrackMenu from './TrackMenu.svelte';
import DownloadPickerSheet from './DownloadPickerSheet.svelte';
import { t } from '$lib/i18n';
import { __resetGovernor } from '$lib/services/api-base';
import { clearFetchMemo, MENU_TTL_MS } from '$lib/services/fetch-cache';
import { __clearSearchCache, searchAll } from '$lib/services/catalog';
import { __resetDownloadProbe } from '$lib/services/download-probe';
import type { Track } from '$lib/sources/types';

// MENU-REOPEN-GATE — conv-671 ("the data is not frequently updated, no need for a real fetch every
// time"): the real TrackMenu, the real services, only `fetch` is a stub. Open an action, close it,
// open it again: the second open paints its rows in the tap's own turn and issues ZERO requests.
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const LRC = '[00:01.00]first line\n[00:05.00]second line\n[00:09.00]third line\n[00:12.00]fourth line';

const KUWO_PIC = 'https://img.example/kuwo.jpg';
let kuwoPic = KUWO_PIC;
/** Every lyric answer is gone: the walk ends dry. */
let dryLyrics = false;

function answer(url: string): Response {
	if (url.includes('/api/kuwo/search'))
		return json({ code: 200, data: [{ rid: '11', name: 'Hello', artist: 'Adele', album: '25', pic: kuwoPic, lrc: dryLyrics ? '' : LRC }] });
	if (url.includes('/api/kuwo/detail'))
		return json({ code: 200, data: { name: 'Hello', artist: 'Adele', url: 'https://cdn.example/kuwo.mp3', lyric: dryLyrics ? '' : LRC } });
	// Kugou lists the song but has no playable file: the usual dead row of "Download from…".
	if (url.includes('/api/kugou/search'))
		return json({ status: 1, data: { lists: [{ FileHash: 'ABC', SongName: 'Hello', SingerName: 'Adele', AlbumName: '25' }] } });
	if (url.includes('server=netease'))
		return json([{ name: 'Hello', artist: 'Adele', url: 'https://x.example/?id=22', pic: 'https://img.example/netease.jpg', lrc: 'https://x.example/?id=22' }]);
	if (url.includes('/api/netease/lrc')) return new Response(dryLyrics ? '' : LRC, { headers: { 'content-type': 'text/plain' } });
	if (url.includes('/api/deezer/search'))
		return json({ results: [{ title: 'Hello', artist: 'Adele', cover: 'https://img.example/dz/1000x1000.jpg' }] });
	if (url.includes('/api/')) return json({});
	return new Response('', { headers: { 'content-type': 'audio/mpeg', 'content-length': '4000000' } }); // a CDN HEAD probe
}

const song = { uid: 'netease:22', source: 'netease', songid: '22', title: 'Hello', artist: 'Adele', album: '25', cover: null, audioUrl: 'https://cdn.example/a.mp3', detailsLoaded: true, resolvedAt: Date.now(), lrc: null, lrcUrl: null, quality: '320k', qualityLabel: '320K', keyword: 'Adele Hello', displayIndex: 1 } as unknown as Track;

const anySignal = AbortSignal.any.bind(AbortSignal);
let calls: string[] = [];
let pending = 0;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Until nothing has been in flight for longer than searchAll's whole (shortened) stagger. A reopen can
 *  be answered from the memo alone: no request goes out, yet the walk ends only after the last source's
 *  turn (at most 2400 ms / 20 = 120 ms). 60 ms here turned the Cloudflare build of a97fceb3 red. */
const QUIET_TICKS = 5;
/** No deadline of its own: a wall-clock one ran out on a loaded host with nothing in flight. The test's
 *  timeout is the limit. Few, longer ticks, because a busy event loop charges for each turn. */
async function idle() {
	for (let quiet = 0; quiet < QUIET_TICKS; ) {
		await wait(30);
		quiet = pending ? 0 : quiet + 1;
	}
	flushSync();
}
/** The app's own waits (200 ms between two sources, 400 ms of eaten clicks after a close) run 20x
 *  faster here. The long deadlines (seconds) keep their length. */
const realSetTimeout = globalThis.setTimeout;
const fastTimers = () =>
	vi.stubGlobal('setTimeout', (f: () => void, ms = 0, ...a: unknown[]) =>
		(realSetTimeout as (...x: unknown[]) => unknown)(f, ms >= 200 && ms <= 2400 && ms % 200 === 0 ? ms / 20 : ms, ...a)
	);

const ACTIONS = [
	{ name: 'Play from source', label: 'menu.versions', rows: '.ver-row' },
	{ name: 'Change cover', label: 'menu.changeCover', rows: '.cover-grid .cand' },
	{ name: 'Fix lyrics', label: 'menu.fixLyrics', rows: '.lyr-card' },
	{ name: 'Download from…', label: 'menu.downloadFromSource', rows: '.row > .src' }
] as const;

describe('MENU-REOPEN-GATE a menu action reopens from cache', { timeout: 6_000 }, () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount> | null = null;
	let picker: ReturnType<typeof mount> | null = null; // the app layout mounts this one

	// The script converter's dictionary is a lazy import; load it once so no case waits for it.
	beforeAll(async () => {
		AbortSignal.any = anySignal;
		fastTimers();
		vi.stubGlobal('fetch', async (u: string) => answer(String(u)));
		await searchAll('Adele Hello', 1, {});
		vi.unstubAllGlobals();
	}, 20_000);

	beforeEach(async () => {
		calls = [];
		pending = 0;
		kuwoPic = KUWO_PIC;
		dryLyrics = false;
		fastTimers();
		__resetGovernor();
		clearFetchMemo();
		__clearSearchCache();
		__resetDownloadProbe();
		vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			calls.push(url);
			pending++;
			return new Promise<Response>((resolve, reject) => {
				let done = false;
				const settle = (f: () => void) => { if (!done) { done = true; pending--; f(); } };
				setTimeout(() => settle(() => resolve(answer(url))), 15);
				init?.signal?.addEventListener('abort', () => settle(() => reject(new DOMException('Aborted', 'AbortError'))));
			});
		});
		// happy-dom: `any` needs its class as `this` (browsers do not), and a cancelled animation is an
		// unhandled rejection. The slide is not under test; it only has to finish.
		AbortSignal.any = anySignal;
		vi.spyOn(Element.prototype, 'animate').mockImplementation(
			() => ({ cancel() {}, currentTime: 0, set onfinish(f: () => void) { if (f) setTimeout(f, 0); } }) as unknown as Animation
		);
		host = document.createElement('div');
		document.body.appendChild(host);
		app = mount(TrackMenu, { target: host, props: { track: song, open: true, onclose: () => {} } });
		picker = mount(DownloadPickerSheet, { target: host });
		flushSync();
		await idle();
	});
	afterEach(() => {
		if (app) unmount(app);
		if (picker) unmount(picker);
		app = picker = null;
		host.remove();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const tap = (label: string) => {
		const b = [...host.querySelectorAll<HTMLElement>('button.gi')].find((x) => x.getAttribute('aria-label') === label);
		if (!b) throw new Error(`no menu cell "${label}"`);
		b.click();
		flushSync();
	};
	const rowCount = (sel: string) => host.querySelectorAll(sel).length;
	/** Close the top sheet through its scrim, as a tap outside does. */
	const dismiss = async () => {
		const scrim = [...host.querySelectorAll<HTMLElement>('.modal-scrim')].at(-1)!;
		scrim.click();
		flushSync();
		await wait(40); // past the clicks ModalScrim eats after a close
		// The sheet leaves the page when its exit animation ends, which on a loaded host is later than that.
		await vi.waitFor(() => { flushSync(); expect(scrim.isConnected).toBe(false); }, { interval: 10, timeout: 4000 });
	};

	for (const a of ACTIONS) {
		it(`${a.name}: reopen paints at once with no request`, async () => {
			calls = [];
			let t0 = performance.now();
			tap(t(a.label));
			await vi.waitFor(() => { flushSync(); expect(rowCount(a.rows)).toBeGreaterThan(0); }, { interval: 2, timeout: 4000 });
			const firstMs = performance.now() - t0;
			await idle();
			const first = calls.length;
			const rows = rowCount(a.rows);
			await dismiss();
			expect(rowCount(a.rows)).toBe(0);

			calls = [];
			t0 = performance.now();
			tap(t(a.label));
			const now = rowCount(a.rows); // same synchronous turn as the tap
			const againMs = performance.now() - t0;
			await idle();
			console.info(`[menu-reopen] ${a.name}: first ${first} requests ${firstMs.toFixed(0)} ms, reopen ${calls.length} requests ${againMs.toFixed(0)} ms`);
			expect(first).toBeGreaterThan(0);
			expect(now).toBe(rows);
			expect(calls).toEqual([]);
		});
	}

	const covers = () => [...host.querySelectorAll<HTMLImageElement>('.cover-grid img')].map((i) => i.getAttribute('src') ?? '');

	it('closing a sheet mid-load does not leave a half-filled list behind', async () => {
		tap(t('menu.changeCover'));
		await vi.waitFor(() => expect(calls.some((u) => u.includes('/api/deezer/search'))).toBe(true), { interval: 2, timeout: 4000 });
		await wait(20); // Deezer has answered, the sources searched later have not
		await dismiss();
		await idle();
		tap(t('menu.changeCover'));
		await idle();
		expect(covers().some((u) => u.includes('kuwo.jpg'))).toBe(true);
	});

	it('"Refresh cover" shows what the sources say now, not the kept grid', async () => {
		tap(t('menu.changeCover'));
		await idle();
		expect(covers().some((u) => u.includes('kuwo.jpg'))).toBe(true);
		kuwoPic = 'https://img.example/corrected.jpg';
		const refresh = [...host.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent + (b.getAttribute('aria-label') ?? '')).includes(t('menu.refreshCover')));
		refresh!.click();
		await idle();
		expect(covers().some((u) => u.includes('corrected.jpg'))).toBe(true);
	});

	it('Fix lyrics: a dry answer is kept too, and Retry asks again', async () => {
		dryLyrics = true;
		tap(t('menu.fixLyrics'));
		await idle();
		const retry = () => [...host.querySelectorAll<HTMLElement>('button')].find((b) => (b.textContent + (b.getAttribute('aria-label') ?? '')).includes(t('menu.lyricsRetry')));
		expect(retry()).toBeTruthy();
		await dismiss();
		calls = [];
		tap(t('menu.fixLyrics'));
		expect(retry()).toBeTruthy(); // the tap's own turn, no spinner
		await idle();
		expect(calls).toEqual([]);
		dryLyrics = false;
		retry()!.click();
		await idle();
		expect(rowCount('.lyr-card')).toBeGreaterThan(0);
	});

	it('Download from…: a source with nothing to give is not asked again on reopen', async () => {
		tap(t('menu.downloadFromSource'));
		await idle();
		expect(calls.some((u) => u.includes('/api/kugou/url'))).toBe(true);
		await dismiss();
		calls = [];
		tap(t('menu.downloadFromSource'));
		await idle();
		expect(rowCount('.row > .src')).toBeGreaterThan(1);
		expect(calls).toEqual([]);
	});

	it('asks again once the kept list is too old', async () => {
		tap(t('menu.versions'));
		await idle();
		await dismiss();
		const later = Date.now() + MENU_TTL_MS + 60 * 60_000;
		vi.spyOn(Date, 'now').mockImplementation(() => later);
		calls = [];
		tap(t('menu.versions'));
		await idle();
		vi.mocked(Date.now).mockRestore();
		expect(calls.length).toBeGreaterThan(0);
	});
});
