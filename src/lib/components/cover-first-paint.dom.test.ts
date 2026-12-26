import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import type { Track } from '$lib/sources/types';

// COVER-FIRST-PAINT-GATE (conv-670, failing-if-broken): the cover self-heal runs BEFORE the first
// cover render of a track. A list row and the mini-player are cold-rendered with a healable cover,
// Now Playing never mounted. Every url an <img> is ever given is recorded with its time: the first
// one must already be the healed cover, the heal must have been called before it, and no other cover
// may follow (no wrong-cover flash).
const h = vi.hoisted(() => ({ healAt: [] as number[], answer: null as string | null, release: [] as Array<() => void> }));
const HEALED = 'https://is1-ssl.mzstatic.com/image/thumb/Music/healed.jpg/200x200bb.jpg';
const WRONG = 'https://api.qijieya.cn/meting/?server=netease&type=pic&id=109951163038292176';
const DEAD = 'https://img.example.com/dead.jpg';

vi.mock('$lib/services/itunes-cover', async (orig) => ({
	...(await orig<typeof import('$lib/services/itunes-cover')>()),
	itunesSongCover: vi.fn(() => {
		h.healAt.push(performance.now());
		return new Promise<string | null>((r) => h.release.push(() => r(h.answer)));
	})
}));

const mem = new Map<string, string>();
const storage = {
	get length() { return mem.size; },
	clear: () => mem.clear(),
	getItem: (k: string) => mem.get(k) ?? null,
	key: (i: number) => [...mem.keys()][i] ?? null,
	removeItem: (k: string) => void mem.delete(k),
	setItem: (k: string, v: string) => void mem.set(k, String(v))
} satisfies Storage;

import SongRow from './SongRow.svelte';
import Nowbar from './Nowbar.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { player } from '$lib/stores/player.svelte';
import { clearCoverCache } from '$lib/services/cover-cache';
import { __resetDeadCoverUrls } from '$lib/services/dead-cover-urls';
import { __resetCoverHeal } from '$lib/services/cover-heal';
import { __resetCoverMissCache } from '$lib/services/cover-backfill';

let n = 0;
function song(cover: string | null): Track {
	n++;
	return {
		uid: `netease:${n}`, source: 'netease', songid: String(n), title: `Song ${n}`, artist: `Artist ${n}`,
		album: '', cover, audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null
	} as unknown as Track;
}

class FakeImage {
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	set src(v: string) {
		queueMicrotask(() => (v === DEAD ? this.onerror?.() : this.onload?.()));
	}
}
class FakeIO {
	constructor(private cb: (e: Array<{ isIntersecting: boolean }>) => void) {}
	observe() { queueMicrotask(() => this.cb([{ isIntersecting: true }])); }
	unobserve() {}
	disconnect() {}
}

const tick = async (ms = 30) => { await new Promise((r) => setTimeout(r, ms)); flushSync(); };

describe('COVER-FIRST-PAINT-GATE: the first painted cover is the healed one', () => {
	let host: HTMLElement;
	let app: ReturnType<typeof mount> | null = null;
	let paints: Array<{ url: string; at: number }>;
	let mo: MutationObserver;
	const scan = () => {
		for (const img of host.querySelectorAll<HTMLImageElement>('img.ca-fit')) {
			const url = img.getAttribute('src') ?? '';
			if (url && paints.at(-1)?.url !== url) paints.push({ url, at: performance.now() });
		}
	};

	beforeEach(() => {
		mem.clear();
		vi.stubGlobal('localStorage', storage);
		clearCoverCache();
		__resetDeadCoverUrls();
		__resetCoverHeal();
		__resetCoverMissCache();
		h.healAt.length = 0;
		h.release.length = 0;
		h.answer = HEALED;
		paints = [];
		vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
		vi.stubGlobal('Image', FakeImage);
		vi.stubGlobal('IntersectionObserver', FakeIO);
		settings.reduceMotion = true; // no fades: happy-dom rejects a cancelled animation
		player.current = null;
		player.resolvedCover = null;
		host = document.createElement('div');
		document.body.appendChild(host);
		mo = new MutationObserver(scan);
		mo.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
	});
	afterEach(() => {
		mo?.disconnect();
		if (app) unmount(app);
		app = null;
		host.remove();
		vi.unstubAllGlobals();
	});

	const surfaces: Array<[string, (t: Track) => void]> = [
		['list row', (t) => { app = mount(SongRow, { target: host, props: { track: t, onplay: () => {} } as never }); }],
		['mini-player', (t) => { player.current = t; player.resolvedCover = t.cover; app = mount(Nowbar, { target: host }); }]
	];

	for (const [name, open] of surfaces) {
		it(`${name}: a wrong cover is healed before anything paints`, async () => {
			open(song(WRONG));
			flushSync();
			scan();
			await tick();
			scan();
			expect(paints).toEqual([]); // heal still in flight: gradient, never the wrong cover
			expect(h.healAt.length).toBe(1); // one shared pass
			h.release.forEach((r) => r());
			await tick(80);
			scan();
			expect(paints.map((p) => p.url)).toEqual([HEALED]);
			expect(h.healAt[0]).toBeLessThan(paints[0].at);
		});

		it(`${name}: with nothing better, the original cover paints once and stays`, async () => {
			h.answer = null;
			open(song(WRONG));
			flushSync();
			await tick();
			h.release.forEach((r) => r());
			await vi.waitFor(async () => { h.release.forEach((r) => r()); await tick(); scan(); expect(paints.length).toBe(1); }, { timeout: 4000 });
			await tick(80);
			scan();
			expect(paints.map((p) => p.url)).toEqual([WRONG]);
		});
	}

	it('mini-player: a reopened app paints the healed cover first, and at once the time after', async () => {
		const t = song('https://img.example.com/wrong-but-loads.jpg');
		const saved = JSON.stringify({ v: 1, current: t, queue: [], currentTime: 0, shuffle: false, repeatMode: 'off' });
		mem.set('openmusic:player:v1', saved);
		app = mount(Nowbar, { target: host });
		void player.restore();
		flushSync();
		scan();
		await tick();
		scan();
		expect(player.current?.uid).toBe(t.uid);
		expect(paints).toEqual([]);
		await vi.waitFor(async () => { h.release.forEach((r) => r()); await tick(); scan(); expect(paints.length).toBeGreaterThan(0); }, { timeout: 4000 });
		await tick(80);
		scan();
		expect(paints.map((p) => p.url)).toEqual([HEALED]);
		expect(h.healAt[0]).toBeLessThan(paints[0].at);

		// Second reopen: settled, so no hold and no search.
		const searches = h.healAt.length;
		unmount(app);
		paints.length = 0;
		player.current = null;
		player.resolvedCover = null;
		mem.set('openmusic:player:v1', saved);
		app = mount(Nowbar, { target: host });
		void player.restore();
		flushSync();
		scan();
		expect(paints.map((p) => p.url)).toEqual([HEALED]);
		await tick(80);
		scan();
		expect(paints.length).toBe(1);
		expect(h.healAt.length).toBe(searches);
	});

	it('mini-player: a dead cover is healed with Now Playing never opened', async () => {
		const t = song(DEAD);
		player.current = t;
		player.resolvedCover = DEAD;
		app = mount(Nowbar, { target: host });
		flushSync();
		await vi.waitFor(async () => { h.release.forEach((r) => r()); await tick(); expect(player.displayCover).toBe(HEALED); }, { timeout: 4000 });
		await vi.waitFor(() => expect(host.querySelector('img.ca-fit')?.getAttribute('src')).toBe(HEALED), { timeout: 4000 });
	});
});
