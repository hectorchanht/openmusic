import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NpUpNext from './NpUpNext.svelte';
import { player } from '$lib/stores/player.svelte';
import { UPNEXT_FIRST_PAINT_ROWS } from '$lib/services/upnext-render-window';
import type { Track } from '$lib/sources/types';

// UPNEXT-OPEN-GATE — openmusic-upnext-open-lag-2026-11-23 (Hector, real Android 2026-11-23:
// "Click into up next list take like 2 second to load, which should not be").
//
// Screenshot-QA class `perf-budget`, gate `open`: tap Up Next → the queue pane is visible within
// its budget WITH THE NETWORK HELD. The queue is already in memory, so the pane must render from it
// in the tap's own frame — no await, no fetch, no whole-list mount before the first paint.
//
// The gate opens the pane with a 200-track queue and a fetch that NEVER resolves, then, in the
// same synchronous turn as the mount (= before any fetch could resolve and before the first
// paint), asserts: the playing row and the rows after it are in the DOM, the first-paint slice is
// bounded, and nothing touched the network. Then it lets the after-paint batches run and asserts
// the whole list arrives — while the fetch is still stalled.
//
// Failing-if-broken (checked against the pre-fix commit e0dc8bb5): the old pane mounted all 200
// rows in the tap's frame — test 1 goes red ("expected 200 to be less than or equal to 24"; the
// mount took 477 ms here, over MOUNT_BUDGET_MS too). The zero-network assert (test 2) is a PIN,
// not a red-on-old check: the old cover fill already reached fetch only after a task hop, and the
// fix moved it explicitly behind the first paint — the pin keeps any future open-path fetch out.

const N = 200;
const CUR = 100;
const MOUNT_BUDGET_MS = 350; // Screenshot-QA perf-budget default: first visible response

function track(i: number): Track {
	return {
		uid: `kuwo:${100000 + i}`,
		source: 'kuwo',
		songid: String(100000 + i),
		title: `Song ${i}`,
		artist: `Artist ${i % 17}`,
		album: `Album ${i % 9}`,
		cover: null,
		quality: 'lossless'
	} as unknown as Track;
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('UPNEXT-OPEN-GATE: Up Next opens from the in-memory queue, network held', () => {
	let host: HTMLElement;
	let fetchSpy: ReturnType<typeof vi.fn>;
	let app: ReturnType<typeof mount> | null = null;
	const rows = Array.from({ length: N }, (_, i) => track(i));

	beforeEach(() => {
		fetchSpy = vi.fn(() => new Promise<Response>(() => {})); // stalled forever
		vi.stubGlobal('fetch', fetchSpy);
		player.queue = rows;
		player.current = rows[CUR];
		player.upNextAnchorUid = rows[0].uid;
		host = document.createElement('div');
		host.className = 'panel';
		host.style.cssText = 'height:900px;overflow:auto';
		document.body.appendChild(host);
	});

	afterEach(() => {
		if (app) unmount(app);
		app = null;
		host.remove();
		vi.unstubAllGlobals();
	});

	function open() {
		const t0 = performance.now();
		app = mount(NpUpNext, {
			target: host,
			props: { rows, startIndex: 0, resolvedCovers: {}, open: true, onMenu: () => {}, onVersions: () => {} }
		});
		flushSync();
		return performance.now() - t0;
	}

	it('the tap frame renders the playing row + the rows after it, bounded, with zero network', () => {
		const ms = open();
		// Same synchronous turn as the tap: no microtask has run, so no fetch can have resolved.
		const rendered = host.querySelectorAll('.q-row');
		expect(rendered.length).toBeGreaterThan(0);
		expect(rendered.length).toBeLessThanOrEqual(UPNEXT_FIRST_PAINT_ROWS);
		const playing = host.querySelector('.q-row.playing');
		expect(playing?.textContent).toContain(`Song ${CUR}`);
		expect(rendered[rendered.length - 1].textContent).toContain(`Song ${CUR + UPNEXT_FIRST_PAINT_ROWS - 1}`);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(ms).toBeLessThan(MOUNT_BUDGET_MS);
	});

	it('nothing reaches the network before the first paint (microtasks drained, no task yet)', async () => {
		open();
		// Microtasks run before the browser paints, so they belong to the tap's frame too.
		for (let i = 0; i < 200; i++) await Promise.resolve();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('the rest of the queue arrives after paint while the network is still held', async () => {
		open();
		for (let i = 0; i < 100 && host.querySelectorAll('.q-row').length < N; i++) await settle(20);
		const all = [...host.querySelectorAll('.q-row')].map((r) => r.querySelector('.r-title')?.textContent);
		expect(all).toHaveLength(N);
		// In queue order — the played history (above the playing row) was prepended, not appended.
		expect(all[0]).toBe('Song 0');
		expect(all[N - 1]).toBe(`Song ${N - 1}`);
		expect(all[CUR]).toBe(`Song ${CUR}`);
		// No fetch ever resolved (the spy's promises never settle) — the rows did not wait on one.
		for (const r of fetchSpy.mock.results) expect(r.type).toBe('return');
	});
});
