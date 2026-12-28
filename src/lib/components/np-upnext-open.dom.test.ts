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
// rows in the tap's frame — test 1 goes red ("expected 200 to be less than or equal to 24"; its
// one timed mount took 477 ms). The zero-network assert (test 2) is a PIN,
// not a red-on-old check: the old cover fill already reached fetch only after a task hop, and the
// fix moved it explicitly behind the first paint — the pin keeps any future open-path fetch out.

const N = 200;
const CUR = 100;
const MOUNT_BUDGET_MS = 350; // Screenshot-QA perf-budget default: first visible response
// The mount is synchronous, so its cost is this thread's CPU time. Wall clock also counted the time the
// host gave the CPU to others: a ~50 ms mount read 351 ms five times in a row at load 30. Contention
// still adds a little CPU time (cold caches, slow cores), so the fastest of a few mounts counts.
const cpuMs = () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };
const MOUNT_TRIES = 5;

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

// The timeout only stops a hang: these tests mount the pane up to five times, 4.8 s of wall clock at
// load 35. The speed limit is MOUNT_BUDGET_MS, in CPU time.
describe('UPNEXT-OPEN-GATE: Up Next opens from the in-memory queue, network held', { timeout: 20_000 }, () => {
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

	/** Mounts the open pane; returns its CPU ms. `stallMs` burns that much CPU inside the mount. */
	function open(stallMs = 0) {
		let stalled = false;
		const t0 = cpuMs();
		app = mount(NpUpNext, {
			target: host,
			props: {
				get rows() {
					if (!stalled) {
						stalled = true;
						const until = cpuMs() + stallMs;
						while (cpuMs() < until);
					}
					return rows;
				},
				startIndex: 0,
				resolvedCovers: {},
				open: true,
				onMenu: () => {},
				onVersions: () => {}
			}
		});
		flushSync();
		return cpuMs() - t0;
	}

	/** Fastest mount, stopping at the first one within budget. `stall(i)` = ms to block on try i. */
	async function fastestOpen(stall: (i: number) => number = () => 0, budget = MOUNT_BUDGET_MS) {
		let best = Infinity;
		for (let i = 0; i < MOUNT_TRIES && best >= budget; i++) {
			if (app) unmount(app);
			app = null;
			if (i > 0) await settle(0);
			best = Math.min(best, open(stall(i)));
		}
		return best;
	}

	it('the tap frame renders the playing row + the rows after it, bounded, with zero network', () => {
		open();
		// Same synchronous turn as the tap: no microtask has run, so no fetch can have resolved.
		const rendered = host.querySelectorAll('.q-row');
		expect(rendered.length).toBeGreaterThan(0);
		expect(rendered.length).toBeLessThanOrEqual(UPNEXT_FIRST_PAINT_ROWS);
		const playing = host.querySelector('.q-row.playing');
		expect(playing?.textContent).toContain(`Song ${CUR}`);
		expect(rendered[rendered.length - 1].textContent).toContain(`Song ${CUR + UPNEXT_FIRST_PAINT_ROWS - 1}`);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('the mount fits the budget', async () => {
		expect(await fastestOpen()).toBeLessThan(MOUNT_BUDGET_MS);
	});

	it('a one-off slow mount does not fail the budget', async () => {
		expect(await fastestOpen((i) => (i === 0 ? MOUNT_BUDGET_MS + 50 : 0))).toBeLessThan(MOUNT_BUDGET_MS);
	});

	it('a mount that is slow every time still fails the budget', async () => {
		// Small budget: five stalls of the real one would hog a CPU the other gate files need.
		expect(await fastestOpen(() => 60, 50)).toBeGreaterThanOrEqual(50);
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
